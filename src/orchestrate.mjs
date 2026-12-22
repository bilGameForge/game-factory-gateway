// `gw run` / `gw cancel`: run an flx.factory graph through gateway.call (SPEC/05). State lives in the event log, not in
// memory: resume, status and idempotent replay are all derived from .flx/events/gateway.jsonl.
//   - this module owns every `flx:station.state` of a run (gateway.call is told stationState:false), so the per-station
//     sequence follows the FLX canonical transitions (planned > queued > running > succeeded|failed|cancelled, ...);
//   - a run holds .flx/run-<factory>.lock {run, pid, start-identity}; `gw cancel` signals that pid only after proving
//     the identity (a pid in a file is untrusted data; liveness is not identity).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, unlinkSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ok, fail, result } from './envelope.mjs';
import { stationOf } from './plan.mjs';
import { planOp } from './surface.mjs';
import { ulid } from './ulid.mjs';

const sortDeep = (v) => (Array.isArray(v) ? v.map(sortDeep) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])])) : v);
export const canonicalJson = (v) => JSON.stringify(sortDeep(v));
const sha = (v) => createHash('sha256').update(typeof v === 'string' ? v : canonicalJson(v)).digest('hex');
/** Dispatch key: sha256(service, capability, mode, canonical-JSON(input)). */
export const dispatchKey = ({ service, capability, mode, input }) => sha(canonicalJson([service, capability, mode ?? 'n/a', input ?? {}]));

/** Run ids are `run-` + the lowercase ULID: sortable like a ULID, and a valid FLX entity id (the canonical schema requires ^[a-z][a-z0-9_.-]*$ for `run`). */
export const RUN_RE = /^run-[0-9a-hjkmnp-tv-z]{26}$/;
export const newRunId = () => `run-${ulid().toLowerCase()}`;
const GOOD = new Set(['succeeded', 'cached']);
// verdict codes that mean "policy said no" (the station is blocked, not failed)
const DENIED = new Set(['FORBIDDEN', 'LOOP_DETECTED', 'MODE_UNSUPPORTED', 'PATH_DENIED', 'APPROVAL_REQUIRED', 'BUDGET_REQUIRED', 'COST_UNKNOWN', 'UNSUPPORTED', 'UNSUPPORTED_KIND']);
const bad = (message, details) => ({ error: result(fail('BAD_INPUT', message, details), 2) });

// ---------------------------------------------------------------------------------------------------- process identity + lock
export const validPid = (p) => Number.isInteger(p) && p > 1 && p <= 4194304; // never 0/-1 (group/all), 1 (init), or overflow

/** A token that changes when a pid is reused: Linux boot id + start tick, else `ps` start time. null when unknowable. */
export function procIdentity(pid) {
  if (!validPid(pid)) return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    let boot = ''; try { boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { /* optional */ }
    return `linux:${boot}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
  } catch { /* no /proc entry (dead pid or not Linux) */ }
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out ? `ps:${out}` : null;
  } catch { return null; }
}

/** 'held' (the lock's process is alive and is that process), 'stale' (provably gone or a different process), 'unknown'. */
export function lockState(lock, mtimeMs = Date.now()) {
  if (!lock) return Date.now() - mtimeMs > 10_000 ? 'stale' : 'unknown'; // unparsable: a crash between create and write, or a writer still mid-write
  if (!validPid(lock.pid)) return 'stale';
  try { process.kill(lock.pid, 0); } catch (e) { if (e.code === 'ESRCH') return 'stale'; if (e.code !== 'EPERM') return 'unknown'; }
  const now = procIdentity(lock.pid);
  if (!lock.start || !now) return 'unknown';
  return now === lock.start ? 'held' : 'stale';
}

const lockFile = (fx, factory) => join(fx, `run-${factory}.lock`);
function readLock(file) {
  let raw; try { raw = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  let doc = null; try { doc = JSON.parse(raw); } catch { /* corrupt */ }
  let mtimeMs = Date.now(); try { mtimeMs = statSync(file).mtimeMs; } catch { /* raced */ }
  return { raw, doc: doc && typeof doc === 'object' ? doc : null, mtimeMs };
}
/** Creates the lock atomically (O_EXCL). {file} on success, {locked, state} when a live (or unprovable) holder exists. */
export function acquireLock(fx, factory, run) {
  mkdirSync(fx, { recursive: true });
  const file = lockFile(fx, factory);
  const body = JSON.stringify({ run, factory, pid: process.pid, start: procIdentity(process.pid), startedAt: new Date().toISOString() });
  let seen = null;
  for (let i = 0; i < 4; i++) {
    try { writeFileSync(file, body, { flag: 'wx', mode: 0o600 }); return { file }; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    seen = readLock(file);
    if (!seen) continue; // released between our attempts
    const st = lockState(seen.doc, seen.mtimeMs);
    if (st !== 'stale') return { locked: seen.doc ?? {}, state: st };
    // Stale: remove it only while it still holds the same stale content (narrows, does not close, the takeover race).
    try { if (readFileSync(file, 'utf8') === seen.raw) unlinkSync(file); } catch { /* someone else took it over */ }
  }
  return { locked: seen?.doc ?? {}, state: 'unknown' };
}
function releaseLock(file, run) {
  try { if (readLock(file)?.doc?.run === run) unlinkSync(file); } catch { /* already gone */ }
}
function findLock(fx, run) {
  let names = []; try { names = readdirSync(fx).filter((n) => /^run-.+\.lock$/.test(n)); } catch { return null; }
  for (const n of names) { const l = readLock(join(fx, n)); if (l?.doc?.run === run) return { file: join(fx, n), ...l }; }
  return null;
}

// ---------------------------------------------------------------------------------------------------- event log views
export function readRunEvents(file, run) {
  let text = ''; try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (!run || ev.run === run) out.push(ev);
  }
  return out;
}
const round = (n) => Math.round(n * 1e6) / 1e6;
/** Folds one run's events into {state, stations{...}, costUsd, ...}; null when the run has no events. */
export function deriveRun(events) {
  if (!events.length) return null;
  const r = { run: events[0].run, factory: events[0].factory, state: null, mode: null, resumed: 0, idempotencyKey: null, requestHash: null, startedAt: null, finishedAt: null, mayBill: false, costUsd: 0, stations: {} };
  const S = (id, line) => (r.stations[id] ??= { id, line: line ?? null, state: 'planned', attempts: 0, costUsd: 0 });
  for (const e of events) {
    if (e.type === 'flx:run.started') {
      r.state = null; r.finishedAt = null; r.startedAt ??= e.t; r.mode = e.data?.mode ?? r.mode;
      r.idempotencyKey ??= e.data?.idempotencyKey ?? null; r.requestHash ??= e.data?.requestHash ?? null; if (e.data?.resume) r.resumed++;
    } else if (e.type === 'flx:run.finished') { r.state = e.state; r.finishedAt = e.t; }
    else if (e.station) {
      const s = S(e.station, e.line);
      if (e.type === 'flx:station.state') {
        s.state = e.state; s.reason = e.data?.reason; s.code = e.data?.code; s.replayed = e.data?.replayed;
        if (e.state === 'cancelled' && e.data?.mayBill) { s.mayBill = true; r.mayBill = true; }
        for (const k of ['reason', 'code', 'replayed']) if (s[k] === undefined) delete s[k];
      } else if (e.type === 'gw:job.dispatched') s.attempts = Math.max(s.attempts, e.data?.attempt ?? s.attempts + 1);
      else if (e.type === 'flx:cost.incurred' && typeof e.cost?.usd === 'number') { s.costUsd = round(s.costUsd + e.cost.usd); r.costUsd = round(r.costUsd + e.cost.usd); }
    }
  }
  return r;
}
function summaryOf(d, { state } = {}) {
  const list = Object.values(d.stations);
  const totals = { stations: list.length };
  for (const s of list) totals[s.state] = (totals[s.state] ?? 0) + 1;
  const starved = list.find((s) => s.state === 'skipped' && s.reason === 'budget');
  return { run: d.run, factory: d.factory, state: state ?? d.state ?? 'running', mode: d.mode, resumed: d.resumed, stations: list, totals, costUsd: d.costUsd, ...(d.mayBill ? { mayBill: true } : {}), ...(starved ? { budget: { starvedStation: starved.id } } : {}) };
}
/** The envelope a finished run returns (also used to replay a run for an explicit idempotency key). */
function finalResult(d) {
  const sum = summaryOf(d);
  const failed = sum.stations.filter((s) => s.state === 'failed').map((s) => s.id);
  const blocked = sum.stations.filter((s) => s.state === 'blocked').map((s) => s.id);
  const resume = [`gw run <factory.json> --resume ${d.run}`];
  if (d.state === 'succeeded') return result(ok(sum), 0);
  if (d.state === 'cancelled') return result(fail('CANCELLED', `run ${d.run} cancelled${d.mayBill ? ' (a provider call may have completed: mayBill)' : ''}`, sum, resume), 1);
  if (sum.budget && !failed.length) return result(fail('BUDGET_EXCEEDED', `run ${d.run} stopped: the remaining budget cannot cover station "${sum.budget.starvedStation}"`, sum, ['raise the budget or --max-cost', ...resume]), 1);
  return result(fail('RUN_FAILED', `run ${d.run} failed: ${failed.length ? `failed ${failed.join(', ')}` : 'no station failed'}${blocked.length ? `; blocked ${blocked.join(', ')}` : ''}`, sum, resume), 1);
}

/** Status of a run derived from events only (works for a run another process is executing). */
export function runStatus(gw, runId) {
  const d = deriveRun(readRunEvents(gw.emitter.file, runId));
  if (!d) return result(fail('NOT_FOUND', `no events for run "${runId}"`, undefined, ['gw run <factory.json>']), 3);
  const lk = findLock(gw.flxDir, runId);
  const state = d.state ?? (lk && lockState(lk.doc, lk.mtimeMs) === 'held' ? 'running' : 'interrupted');
  return result(ok(summaryOf(d, { state }), state === 'interrupted' ? [`gw run <factory.json> --resume ${runId}`] : []), 0);
}

// ---------------------------------------------------------------------------------------------------- run
const ACTIVE = new Map(); // run id -> handle, for runs executing in this process
const defaultSleep = (ms, signal) => new Promise((res) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });

/**
 * startRun(gw, factoryDoc, opts) -> {error} | {run, factory, cancel(), done: Promise<result>}
 * opts: mode, approvals, maxCostUsd, concurrency (2), keepGoing, dryRun, resume (run id), idempotencyKey, timeoutMs, signal,
 *       retryMax (2), backoff {baseMs 2000, capMs 60000, rand, sleep} (injectable so tests run fast).
 * The run is accepted (lock held, run.started and the initial station states written) before this resolves.
 */
export async function startRun(gw0, doc, o = {}) {
  const { mode, approvals = [], maxCostUsd, concurrency = 2, keepGoing = false, dryRun = false, resume, idempotencyKey, timeoutMs, signal, retryMax = 2 } = o;
  const { baseMs = 2000, capMs = 60_000, rand = Math.random, sleep = defaultSleep } = o.backoff ?? {};
  if (!Number.isInteger(concurrency) || concurrency < 1) return bad('--concurrency must be an integer >= 1');
  if (resume !== undefined && !RUN_RE.test(String(resume))) return bad('--resume needs a run id (run-<ulid>, as printed by gw run)');
  if (idempotencyKey !== undefined && !(typeof idempotencyKey === 'string' && /^[\x21-\x7e]{1,128}$/.test(idempotencyKey))) return bad('--idempotency-key must be 1..128 printable ASCII characters');
  if (resume !== undefined && idempotencyKey !== undefined) return bad('--resume and --idempotency-key cannot be combined');

  const planned = planOp(gw0, doc, { mode, approvals, maxCostUsd });
  if (!planned.envelope.ok) return { error: planned };
  const pd = planned.envelope.data;
  if (dryRun) return { run: null, factory: pd.factory, cancel() {}, done: Promise.resolve(result(ok({ ...pd, dryRun: true }, planned.envelope.next), 0)) };
  if (!gw0.emitter.enabled) return bad('gw run needs the event log (budgets, resume and status read it); drop --no-events / GW_EVENTS=off');
  const denied = pd.stations.filter((s) => s.machine && !s.verdict.allow);
  if (denied.length && !keepGoing) {
    return { error: result(fail(denied[0].verdict.code, `${denied.length} station(s) denied by policy: ${denied.map((s) => `${s.id} (${s.verdict.code})`).join(', ')}`, { denied: denied.map((s) => ({ id: s.id, code: s.verdict.code, message: s.verdict.message })) }, [...denied.map((s) => `fix ${s.id}: ${s.verdict.code}`), 'or add --keep-going to block them and run the rest'])) };
  }

  const gw = gw0.factory === doc.id ? gw0 : gw0.fork({ factory: doc.id });
  const file = gw.emitter.file, fx = gw.flxDir;
  const requestHash = sha({ factory: doc, mode: mode ?? null, maxCostUsd: maxCostUsd ?? null });
  let prior = null;
  if (resume) {
    const priorEvents = readRunEvents(file, resume);
    prior = deriveRun(priorEvents);
    // those events may come from another process or generator: new ids must sort after them even in the same ms
    for (const e of priorEvents) gw.emitter.ulid.advancePast?.(e.id);
    if (!prior) return { error: result(fail('NOT_FOUND', `no events for run "${resume}" in ${file}`, undefined, ['gw run <factory.json>']), 3) };
    if (prior.factory !== gw.factory) return bad(`run ${resume} belongs to factory "${prior.factory}", not "${gw.factory}"`);
  }
  if (idempotencyKey) { // explicit run-level key: recorded in flx:run.started (data.idempotencyKey, data.requestHash)
    const used = readRunEvents(file).filter((e) => e.type === 'flx:run.started' && e.factory === gw.factory && e.data?.idempotencyKey === idempotencyKey);
    if (used.some((e) => e.data.requestHash !== requestHash)) return { error: result(fail('IDEMPOTENCY_CONFLICT', `idempotency key "${idempotencyKey}" was already used with different input (another factory document, mode or cost cap)`, { key: idempotencyKey, run: used[0].run }, ['use a new --idempotency-key'])) };
    if (used.length) {
      const prev = deriveRun(readRunEvents(file, used.at(-1).run));
      if (prev.state) { // finished: return that run's result instead of running again
        const r = finalResult(prev);
        if (r.envelope.ok) r.envelope.data.replayed = true; else r.envelope.error.details.replayed = true;
        return { run: prev.run, factory: gw.factory, cancel() {}, done: Promise.resolve(r) };
      }
      return { error: result(fail('CONFLICT', `run ${prev.run} (same idempotency key) has not finished`, { run: prev.run }, [`gw run <factory.json> --resume ${prev.run}`]), 4) };
    }
  }

  const run = resume ?? newRunId();
  const lk = acquireLock(fx, gw.factory, run);
  if (lk.locked) {
    const l = lk.locked;
    return { error: result(fail('LOCKED', `factory "${gw.factory}" is already being run${l.run ? ` by run ${l.run}` : ''}${lk.state === 'unknown' ? ' (the lock holder cannot be verified; if you are sure no run is active, remove the lock file under .flx/)' : ''}`, { run: l.run, pid: l.pid, since: l.startedAt, state: lk.state }, l.run ? [`gw cancel ${l.run}`] : []), 4) };
  }

  // ---- accepted
  const rows = new Map(pd.stations.map((s) => [s.id, s]));
  const sdoc = new Map(doc.stations.map((s) => [s.id, s]));
  const raw = new Map(pd.stations.map((s) => [s.id, new Set()]));
  for (const e of doc.edges ?? []) { const a = stationOf(e.from), b = stationOf(e.to); if (rows.has(a) && rows.has(b)) raw.get(b).add(a); }
  const isMach = (id) => !!rows.get(id).machine;
  const flat = (id, seen = new Set()) => [...raw.get(id)].flatMap((d) => (isMach(d) ? [d] : seen.has(d) ? [] : (seen.add(d), flat(d, seen)))); // manual stations are scheduled around
  const mach = pd.order.filter(isMach);
  const deps = new Map(mach.map((id) => [id, new Set(flat(id))]));
  const dependants = new Map(mach.map((id) => [id, mach.filter((d) => deps.get(d).has(id))]));
  const res = new Map(mach.map((id) => [id, gw.registry.resolve(`${rows.get(id).machine.service}.${rows.get(id).machine.capability}`, { routes: gw.policy.doc.routes })]));
  const budgetBound = Object.values(gw.policy.doc.budgets ?? {}).some((x) => typeof x === 'number');

  const ac = new AbortController();
  let cancelled = false;
  const cancel = () => { if (cancelled) return; cancelled = true; ac.abort(); };
  if (signal) { if (signal.aborted) cancel(); else signal.addEventListener('abort', cancel, { once: true }); }
  const emit = (f) => gw.emitter.emit({ run, ...f });
  const cur = new Map(), attempts = new Map(), outcome = new Map();
  const setState = (id, state, data = {}, msg) => {
    cur.set(id, state);
    const row = rows.get(id);
    emit({ type: 'flx:station.state', line: row.line ?? undefined, station: id, state, msg: msg ?? `${row.resolved ?? id} ${state}`, refs: row.resolved ? [`gw:cap.${row.resolved}`] : [], data });
  };

  emit({ type: 'flx:run.started', msg: `run ${run} ${resume ? 'resumed' : 'started'}`, data: { mode: mode ?? 'default', concurrency, keepGoing, stations: mach.length, ...(resume ? { resume: true } : {}), ...(idempotencyKey ? { idempotencyKey } : {}), requestHash } });
  const blockDependants = (id, cause) => {
    const stack = [...dependants.get(id)];
    while (stack.length) {
      const d = stack.pop();
      if (cur.get(d) !== 'queued') continue;
      setState(d, 'blocked', { reason: 'dependency', blockedBy: id, cause });
      stack.push(...dependants.get(d));
    }
  };
  for (const id of mach) {
    const was = prior?.stations[id]?.state;
    if (resume && GOOD.has(was)) { cur.set(id, was); continue; }
    attempts.set(id, prior?.stations[id]?.attempts ?? 0);
    if (was === 'running') setState(id, 'failed', { reason: 'orphaned', mayBill: true, attempt: attempts.get(id) }, `${id} orphaned (the previous process died)`);
    if (!resume) setState(id, 'planned');
    if (cur.get(id) !== 'queued') setState(id, 'queued', resume ? { reason: 'resume' } : {});
  }
  for (const id of mach) {
    const v = rows.get(id).verdict;
    if (cur.get(id) === 'queued' && !v.allow) { setState(id, 'blocked', { reason: 'policy', code: v.code }, `${id} blocked: ${v.code}`); blockDependants(id, 'policy'); }
  }

  // ---- one station: dispatch (with retries) through gateway.call; every flx:station.state is emitted here
  const memo = new Map(); // dispatch key -> Promise<outcome> (idempotent replay within this run)
  const starved = [];
  async function execute(id, key) {
    const s = sdoc.get(id), row = rows.get(id), { capability } = res.get(id);
    const name = `${s.machine.service}.${s.machine.capability}`;
    const maxExtra = s.retry?.max ?? doc.retry?.max ?? retryMax;
    let extra = 0;
    for (;;) {
      const attempt = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, attempt);
      let started = false;
      const r = await gw.call(name, s.params ?? {}, {
        mode, maxCostUsd, run, station: id, line: row.line ?? undefined, timeoutMs, signal: ac.signal, stationState: false,
        eventData: { attempt, idempotencyKey: key }, onStart: () => { started = true; setState(id, 'running', { attempt }); },
      });
      const base = { attempt };
      if (r.envelope.ok) {
        const state = r.state === 'cached' ? 'cached' : 'succeeded';
        if (state === 'cached') setState(id, 'queued', { ...base, reason: 'cache-hit' }, `${id}: the subsystem reported a cache hit`); // running -> queued -> cached keeps the canonical transitions
        setState(id, state, base);
        return { state, attempts: attempt };
      }
      const err = r.envelope.error, code = err.code;
      if (!started) {
        attempts.set(id, attempt - 1);
        if (code === 'BUDGET_EXCEEDED') { starved.push(id); setState(id, 'skipped', { reason: 'budget', code, message: err.message }, `${id} skipped: ${err.message}`); return { state: 'skipped', code }; }
        if (DENIED.has(code)) { setState(id, 'blocked', { reason: 'policy', code, message: err.message }, `${id} blocked: ${code}`); return { state: 'blocked', code }; }
        setState(id, 'failed', { reason: 'dispatch', code, message: err.message }, `${id} failed before dispatch: ${code}`);
        return { state: 'failed', code };
      }
      if (r.state === 'cancelled') { setState(id, 'cancelled', { ...base, code: 'CANCELLED', mayBill: true }, `${id} cancelled`); return { state: 'cancelled', code: 'CANCELLED' }; }
      const willRetry = !cancelled && r.retryable && extra < maxExtra && (capability.idempotent === true || !r.mayBill);
      const delayMs = willRetry ? Math.min(capMs, baseMs * 2 ** extra) * rand() : undefined;
      setState(id, 'failed', { ...base, code, retryable: !!r.retryable, ...(r.mayBill ? { mayBill: true } : {}), willRetry, ...(willRetry ? { delayMs } : {}), ...(r.retryable && !willRetry && !cancelled ? { retryBlocked: extra >= maxExtra ? 'retries exhausted' : 'may have billed on a non-idempotent capability' } : {}) }, `${id} attempt ${attempt} failed: ${code}`);
      if (!willRetry) return { state: 'failed', code };
      extra++;
      await sleep(delayMs, ac.signal);
      if (cancelled) { setState(id, 'cancelled', { reason: 'cancelled during backoff', attempt }); return { state: 'cancelled', code: 'CANCELLED' }; }
      setState(id, 'queued', { attempt: attempt + 1, reason: 'retry' }, `${id} requeued (attempt ${attempt + 1})`);
    }
  }
  async function dispatch(id) {
    const row = rows.get(id), { service, capability } = res.get(id);
    const key = dispatchKey({ service: service.id, capability: capability.name, mode: row.mode, input: sdoc.get(id).params ?? {} });
    const first = memo.get(key);
    if (first) {
      const o = await first;
      if (!cancelled && ['succeeded', 'cached', 'failed'].includes(o.state)) { // replay: no second call, no second cost event
        emit({ type: 'gw:job.completed', line: row.line ?? undefined, station: id, refs: [`gw:cap.${row.resolved}`], msg: `${row.resolved} replayed`, data: { service: service.id, capability: capability.name, ok: o.state !== 'failed', replayed: true, idempotencyKey: key, ...(o.code ? { code: o.code } : {}) } });
        setState(id, o.state, { replayed: true, idempotencyKey: key, ...(o.code ? { code: o.code } : {}) }, `${id} ${o.state} (replayed)`);
        return { ...o, replayed: true };
      }
    }
    const p = execute(id, key);
    memo.set(key, p);
    return p;
  }

  // ---- scheduler
  async function schedule() {
    const running = new Map(); // id -> Promise
    const perService = new Map();
    let billable = 0;
    const launch = (id) => {
      const row = rows.get(id), sid = res.get(id).service.id;
      cur.set(id, 'dispatching');
      perService.set(sid, (perService.get(sid) ?? 0) + 1);
      if (row.billable) billable++;
      const p = dispatch(id).then((o) => { outcome.set(id, o); if (!GOOD.has(o.state) && o.state !== 'cancelled') blockDependants(id, o.state); }, (e) => { outcome.set(id, { state: 'failed', error: e }); cur.set(id, 'failed'); throw e; })
        .finally(() => { running.delete(id); perService.set(sid, perService.get(sid) - 1); if (row.billable) billable--; });
      running.set(id, p);
    };
    for (;;) {
      if (!cancelled) {
        for (const id of mach) {
          if (running.size >= concurrency) break;
          if (cur.get(id) !== 'queued' || ![...deps.get(id)].every((d) => GOOD.has(cur.get(d)))) continue;
          const sv = res.get(id).service;
          if ((perService.get(sv.id) ?? 0) >= (sv.defaults?.maxConcurrent ?? Infinity)) continue;
          if (rows.get(id).billable && budgetBound && billable > 0) continue; // concurrent stations must see each other's spend
          launch(id);
        }
      }
      if (!running.size) break;
      await Promise.race(running.values());
    }
    for (const id of mach) if (cur.get(id) === 'queued' && !cancelled) setState(id, 'blocked', { reason: 'unschedulable' });
  }

  const done = (async () => {
    try {
      await schedule();
      const d0 = deriveRun(readRunEvents(file, run));
      const stations = Object.values(d0.stations).filter((s) => mach.includes(s.id));
      const complete = mach.every((id) => GOOD.has(cur.get(id)));
      const state = cancelled ? 'cancelled' : complete ? 'succeeded' : 'failed';
      emit({ type: 'flx:run.finished', state, msg: `run ${run} ${state}`, data: { stations: stations.length, costUsd: d0.costUsd, ...(starved.length ? { starvedStation: starved[0] } : {}), ...(cancelled ? { mayBill: stations.some((s) => s.state === 'cancelled') } : {}) } });
      return finalResult(deriveRun(readRunEvents(file, run)));
    } finally {
      signal?.removeEventListener('abort', cancel);
      ACTIVE.delete(run);
      releaseLock(lk.file, run);
    }
  })();
  const handle = { run, factory: gw.factory, cancel, done };
  ACTIVE.set(run, handle);
  return handle;
}

/** Foreground convenience: start, optionally report the run id, await the result. */
export async function runFactory(gw, doc, o = {}) {
  const h = await startRun(gw, doc, o);
  if (h.error) return h.error;
  if (h.run) o.onStart?.(h);
  return h.done;
}

const within = (ms, p) => new Promise((res) => { const t = setTimeout(() => res(false), ms); t.unref?.(); p.then(() => { clearTimeout(t); res(true); }, () => { clearTimeout(t); res(true); }); });
/**
 * gw cancel <run>. Outcomes (distinct, SPEC/05): cancelled in-process / signalled (SIGTERM to the lock's pid after the
 * identity proof) / not running (no lock; a stale lock is cleaned and nothing is signalled) / refused (identity cannot be proven).
 */
export async function cancelRun(gw, runId, { waitMs = 10_000 } = {}) {
  if (!RUN_RE.test(String(runId ?? ''))) return result(fail('BAD_INPUT', 'usage: gw cancel <run-id> (as printed by gw run: run-<ulid>)'), 2);
  const live = ACTIVE.get(runId);
  if (live) { live.cancel(); const stopped = await within(waitMs, live.done); return result(ok({ run: runId, outcome: 'cancelled', via: 'in-process', stopped }), 0); }
  const lk = findLock(gw.flxDir, runId);
  if (!lk) return result(fail('NOT_FOUND', `run ${runId} is not active (no run lock names it)`, { outcome: 'not-running' }, [`gw run <factory.json> --resume ${runId}`]), 3);
  const st = lockState(lk.doc, lk.mtimeMs);
  if (st === 'stale') { try { unlinkSync(lk.file); } catch { /* raced */ } return result(fail('NOT_FOUND', `run ${runId} is not running (stale lock removed; nothing was signalled)`, { outcome: 'stale-cleaned' }, [`gw run <factory.json> --resume ${runId}`]), 3); }
  if (st !== 'held') return result(fail('CANCEL_REFUSED', `refusing to signal: cannot prove that pid ${lk.doc?.pid} is the process running ${runId}`, { outcome: 'refused', state: st }, ['stop the process yourself, then remove the lock file under .flx/']), 1);
  try { process.kill(lk.doc.pid, 'SIGTERM'); } catch (e) { return result(fail('CANCEL_REFUSED', `could not signal pid ${lk.doc.pid}: ${e.code ?? e.message}`, { outcome: 'refused' }), 1); }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && findLock(gw.flxDir, runId)) await defaultSleep(50);
  const stopped = !findLock(gw.flxDir, runId);
  return result(ok({ run: runId, outcome: 'signalled', signal: 'SIGTERM', pid: lk.doc.pid, stopped }, stopped ? [] : [`still stopping: gw cancel ${runId} again, or inspect the run's events`]), 0);
}
