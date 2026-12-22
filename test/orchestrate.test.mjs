import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startRun, runFactory, cancelRun, lockState, readRunEvents, deriveRun, dispatchKey, newRunId } from '../src/orchestrate.mjs';
import { planOp } from '../src/surface.mjs';
import { startHttp } from '../src/http.mjs';
import { main } from '../src/cli.mjs';
import { ROOT, FIXTURE_DIR, fakeEnv, fakeGateway, fakeRegistry, tmp } from './helpers.mjs';
import { createGateway } from '../src/gateway.mjs';
import { createUlid } from '../src/ulid.mjs';

const SERVICES = join(FIXTURE_DIR, 'services');
const vmod = join(ROOT, 'vendor', 'flx', 'src', 'validate.mjs');
const V = existsSync(vmod) ? await import(vmod) : null;

const st = (id, cap, params, extra = {}) => ({ id, line: 'qa', type: 'gw:capability_call', machine: { service: 'fake', capability: cap }, ...(params ? { params } : {}), ...extra });
const edge = (a, b) => ({ id: `${a}-${b}`, from: `${a}.out`, to: `${b}.in`, type: 'flx:dataflow' });
const fac = (stations, edges = [], id = 'pawfall') => ({ flx: 1, kind: 'flx.factory', id, title: id, lines: [{ id: 'qa', label: 'QA', type: 'flx:Line' }], stations, edges });
const instant = (sleeps = []) => ({ baseMs: 2000, capMs: 60_000, rand: () => 0.5, sleep: async (ms) => { sleeps.push(ms); } });
const go = (gw, doc, o = {}) => runFactory(gw, doc, { timeoutMs: 20_000, backoff: instant(), ...o });
const events = (gw) => readRunEvents(gw.emitter.file);
const states = (evs, id) => evs.filter((e) => e.type === 'flx:station.state' && e.station === id).map((e) => e.state);
const stateEv = (evs, id, state) => evs.find((e) => e.type === 'flx:station.state' && e.station === id && e.state === state);
const data = (r) => (r.envelope.ok ? r.envelope.data : r.envelope.error.details);
const row = (r, id) => data(r).stations.find((s) => s.id === id);
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 15)); } throw new Error('timed out waiting'); };
function assertValid(evs) { // the vendored canonical validator, per-station transition check on (not lenient)
  if (!V) return;
  const r = V.validateEvents(evs);
  assert.deepEqual(r.issues.filter((i) => i.severity === 'error'), [], JSON.stringify(r.issues).slice(0, 1200));
}
function maxRunning(evs) {
  const live = new Set(); let max = 0;
  for (const e of evs.filter((x) => x.type === 'flx:station.state')) { if (e.state === 'running') live.add(e.station); else live.delete(e.station); max = Math.max(max, live.size); }
  return max;
}

test('GW-ORC-001 independent stations of one wave run concurrently up to the limit (and the per-service limit)', async () => {
  const doc = fac(['150', '151', '152', '153'].map((ms, i) => st(`s${i}`, 'sleep', { ms })));
  const { gw } = fakeGateway();
  const r = await go(gw, doc, { concurrency: 2 });
  assert.equal(r.exit, 0); assert.equal(data(r).totals.succeeded, 4);
  assert.equal(maxRunning(events(gw)), 2);
  const reg = fakeRegistry();
  reg.get('fake').defaults = { ...reg.get('fake').defaults, maxConcurrent: 1 };
  const { gw: gw2 } = fakeGateway({ registry: reg });
  const r2 = await go(gw2, doc, { concurrency: 4 });
  assert.equal(r2.exit, 0); assert.equal(maxRunning(events(gw2)), 1, 'defaults.maxConcurrent caps the service below --concurrency');
});

test('GW-ORC-002 a failed station blocks its transitive dependants and not independent branches', async () => {
  const doc = fac([st('a', 'notfound'), st('b', 'echo', { text: 'b' }), st('c', 'echo', { text: 'c' }), st('d', 'echo', { text: 'd' })], [edge('a', 'b'), edge('b', 'c')]);
  const { gw } = fakeGateway();
  const r = await go(gw, doc);
  const evs = events(gw);
  assert.equal(r.exit, 1); assert.equal(r.envelope.error.code, 'RUN_FAILED');
  assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => row(r, id).state), ['failed', 'blocked', 'blocked', 'succeeded']);
  assert.equal(stateEv(evs, 'c', 'blocked').data.blockedBy, 'a', 'blockedBy names the root cause'); assert.equal(stateEv(evs, 'b', 'blocked').data.reason, 'dependency');
  assert.equal(evs.filter((e) => e.type === 'gw:job.dispatched' && ['b', 'c'].includes(e.station)).length, 0, 'blocked stations are never dispatched');
  assertValid(evs);
});

test('GW-ORC-003 retry with backoff only for retryable failures; delays are bounded and jittered', async () => {
  const { gw, dir } = fakeGateway();
  const ctr = (n) => join(dir, `ctr-${n}`);
  const sleeps = [];
  const r = await go(gw, fac([st('f', 'flaky', { counter: ctr(1), failures: '2' })]), { backoff: { baseMs: 2000, capMs: 3000, rand: () => 0.5, sleep: async (ms) => { sleeps.push(ms); } } });
  const evs = events(gw);
  assert.equal(r.exit, 0); assert.equal(row(r, 'f').attempts, 3);
  assert.deepEqual(sleeps, [1000, 1500], 'min(cap, base*2^n) * rand()');
  assert.deepEqual(states(evs, 'f'), ['planned', 'queued', 'running', 'failed', 'queued', 'running', 'failed', 'queued', 'running', 'succeeded']);
  assert.deepEqual(evs.filter((e) => e.type === 'gw:job.dispatched').map((e) => e.data.attempt), [1, 2, 3]);
  assert.deepEqual(evs.filter((e) => e.type === 'gw:job.completed').map((e) => e.data.attempt), [1, 2, 3]);
  assert.deepEqual(evs.filter((e) => e.type === 'flx:station.state' && e.state === 'failed').map((e) => [e.data.willRetry, e.data.retryable]), [[true, true], [true, true]]);
  assertValid(evs);
  // not retryable: one attempt, no sleep; retries exhausted: 1 + 2 attempts, then failed; jitter never exceeds the cap
  const s2 = []; const nf = await go(gw, fac([st('n', 'notfound')], [], 'g2'), { backoff: instant(s2) });
  assert.equal(row(nf, 'n').attempts, 1); assert.equal(s2.length, 0);
  const s3 = []; const ex = await go(gw, fac([st('f', 'flaky', { counter: ctr(2), failures: '9' })], [], 'g3'), { backoff: { baseMs: 2000, capMs: 3000, rand: () => 0.999, sleep: async (ms) => { s3.push(ms); } } });
  assert.equal(ex.exit, 1); assert.equal(row(ex, 'f').attempts, 3); assert.equal(s3.length, 2);
  assert.ok(s3.every((d) => d > 0 && d < 3000), `delays bounded by the cap: ${s3}`);
  assert.match(stateEv(events(gw), 'f', 'failed').data.retryBlocked ?? 'x', /./);
  assert.equal(readFileSync(ctr(2), 'utf8'), '3');
});

test('GW-ORC-004 a failure that may have billed on a non-idempotent capability is never retried', async () => {
  const { gw } = fakeGateway();
  const s1 = [];
  const r = await go(gw, fac([st('x', 'sleep', { ms: '5000' })]), { timeoutMs: 100, backoff: instant(s1) });
  assert.equal(r.exit, 1); assert.equal(row(r, 'x').code, 'TIMEOUT'); assert.equal(row(r, 'x').attempts, 1); assert.equal(s1.length, 0);
  const fe = stateEv(events(gw), 'x', 'failed').data;
  assert.equal(fe.retryable, true); assert.equal(fe.mayBill, true); assert.equal(fe.willRetry, false); assert.match(fe.retryBlocked, /non-idempotent/);
  // control: the same failure on an idempotent capability is retried
  const s2 = [];
  const c = await go(gw, fac([st('y', 'nap', { ms: '5000' })], [], 'g2'), { timeoutMs: 100, retryMax: 1, backoff: instant(s2) });
  assert.equal(row(c, 'y').attempts, 2); assert.equal(s2.length, 1);
});

test('GW-ORC-005 an idempotency key replays the first result and emits no second cost event', async () => {
  const { gw } = fakeGateway({ approvals: ['*'] });
  const same = { est: '0.2' };
  const doc = fac([st('a', 'spend', same), st('b', 'spend', same), st('c', 'spend', { est: '0.3' })]);
  const r = await go(gw, doc, { mode: 'real', maxCostUsd: 1, concurrency: 3 });
  const evs = events(gw);
  assert.equal(r.exit, 0);
  assert.equal(evs.filter((e) => e.type === 'gw:job.dispatched').length, 2, 'a and c ran; b was replayed');
  assert.equal(evs.filter((e) => e.type === 'flx:cost.incurred' && e.station === 'b').length, 0);
  assert.equal(evs.filter((e) => e.type === 'flx:cost.incurred').length, 2);
  assert.equal(stateEv(evs, 'b', 'succeeded').data.replayed, true); assert.equal(row(r, 'b').replayed, true); assert.equal(row(r, 'b').attempts, 0);
  assert.equal(evs.find((e) => e.type === 'gw:job.completed' && e.station === 'b').data.replayed, true);
  assert.equal(dispatchKey({ service: 'fake', capability: 'spend', mode: 'real', input: { b: 1, a: 2 } }), dispatchKey({ service: 'fake', capability: 'spend', mode: 'real', input: { a: 2, b: 1 } }), 'canonical JSON: key order does not matter');
  assert.notEqual(dispatchKey({ service: 'fake', capability: 'spend', mode: 'real', input: {} }), dispatchKey({ service: 'fake', capability: 'spend', mode: 'fake', input: {} }));
  assertValid(evs);
});

test('GW-ORC-006 the same explicit key with different input is IDEMPOTENCY_CONFLICT (exit 4); the same input replays', async () => {
  const { gw } = fakeGateway();
  const a = fac([st('a', 'echo', { text: 'one' })]), b = fac([st('a', 'echo', { text: 'two' })]);
  const r1 = await go(gw, a, { idempotencyKey: 'K1' });
  assert.equal(r1.exit, 0);
  const r2 = await go(gw, b, { idempotencyKey: 'K1' });
  assert.equal(r2.exit, 4); assert.equal(r2.envelope.error.code, 'IDEMPOTENCY_CONFLICT');
  const r3 = await go(gw, a, { idempotencyKey: 'K1' });
  assert.equal(r3.exit, 0); assert.equal(r3.envelope.data.replayed, true); assert.equal(r3.envelope.data.run, r1.envelope.data.run);
  assert.equal(events(gw).filter((e) => e.type === 'flx:run.started').length, 1, 'neither the conflict nor the replay started a run');
  assert.equal((await go(gw, b, { idempotencyKey: 'K2' })).exit, 0, 'a different key is a new decision');
  assert.equal((await go(gw, a, { idempotencyKey: 'bad key' })).exit, 2);
});

test('GW-ORC-007 cancel terminates in-flight children and emits cancelled for running stations; queued stay queued', async () => {
  const { gw } = fakeGateway();
  const h = await startRun(gw, fac([st('slow', 'slow', { ms: '20000' }), st('after', 'echo', { text: 'x' })], [edge('slow', 'after')]), { timeoutMs: 60_000 });
  await waitFor(() => events(gw).some((e) => e.station === 'slow' && e.state === 'running'));
  const t0 = Date.now();
  const c = await cancelRun(gw, h.run);
  assert.equal(c.exit, 0); assert.equal(c.envelope.data.outcome, 'cancelled');
  const r = await h.done;
  assert.ok(Date.now() - t0 < 6000, 'the 20 s child was terminated, not waited for');
  assert.equal(r.exit, 1); assert.equal(r.envelope.error.code, 'CANCELLED'); assert.equal(r.envelope.error.details.mayBill, true);
  assert.deepEqual([row(r, 'slow').state, row(r, 'after').state], ['cancelled', 'queued']);
  const evs = events(gw);
  assert.equal(evs.find((e) => e.type === 'flx:run.finished').state, 'cancelled');
  assert.equal(stateEv(evs, 'slow', 'cancelled').data.mayBill, true);
  assertValid(evs);
});
test('GW-ORC-007 gw cancel signals a run in another process (after proving the lock identity) and the foreground run exits 1 CANCELLED', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'factory.json'), JSON.stringify(fac([st('slow', 'slow', { ms: '20000' })])));
  const child = spawn(process.execPath, [join(ROOT, 'bin', 'gw'), 'run', 'factory.json', '--services-dir', SERVICES, '--json', '--timeout-ms', '60000'], { cwd: dir, env: fakeEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { err += c; });
  const closed = new Promise((res) => child.on('close', (code) => res(code)));
  try {
    await waitFor(() => /run (run-\w{26}) started/.test(err));
    const run = /run (run-\w{26}) started/.exec(err)[1];
    const file = join(dir, '.flx', 'events', 'gateway.jsonl');
    await waitFor(() => readRunEvents(file).some((e) => e.station === 'slow' && e.state === 'running'));
    let o = ''; const code = await main(['cancel', run, '--json'], { env: fakeEnv(), cwd: dir, stdout: (s) => { o += s; }, stderr: () => {} });
    const c = JSON.parse(o);
    assert.equal(code, 0); assert.equal(c.data.outcome, 'signalled'); assert.equal(c.data.stopped, true);
    assert.equal(await closed, 1);
    const env = JSON.parse(out);
    assert.equal(env.error.code, 'CANCELLED'); assert.equal(env.error.details.stations[0].state, 'cancelled');
    assert.equal(existsSync(join(dir, '.flx', 'run-pawfall.lock')), false, 'the lock is released');
    assertValid(readRunEvents(file));
  } finally { child.kill('SIGKILL'); }
});

test('GW-ORC-008 resume skips succeeded and cached stations and re-dispatches the rest under the same run id', async () => {
  const { gw, dir } = fakeGateway();
  const ctr = join(dir, 'ctr');
  const doc = fac([st('a', 'echo', { text: 'a' }), st('b', 'flaky', { counter: ctr, failures: '1' }, { retry: { max: 0 } }), st('c', 'echo', { text: 'c' })], [edge('a', 'b'), edge('b', 'c')]);
  const r1 = await go(gw, doc);
  assert.equal(r1.exit, 1); assert.deepEqual(['a', 'b', 'c'].map((id) => row(r1, id).state), ['succeeded', 'failed', 'blocked']);
  const run = data(r1).run;
  const r2 = await go(gw, doc, { resume: run });
  const evs = events(gw);
  assert.equal(r2.exit, 0); assert.equal(data(r2).run, run); assert.equal(data(r2).resumed, 1);
  assert.deepEqual(evs.filter((e) => e.type === 'gw:job.dispatched').map((e) => `${e.station}#${e.data.attempt}`), ['a#1', 'b#1', 'b#2', 'c#1'], 'a is never re-run; b gets the next attempt number');
  assert.ok(evs.every((e) => e.run === run));
  assert.equal(readFileSync(ctr, 'utf8'), '2');
  assert.deepEqual(states(evs, 'b'), ['planned', 'queued', 'running', 'failed', 'queued', 'running', 'succeeded']);
  assert.equal(evs.filter((e) => e.type === 'flx:run.started').at(-1).data.resume, true);
  assertValid(evs);
  assert.equal((await go(gw, doc, { resume: newRunId() })).exit, 3, 'unknown run id');
  assert.equal((await go(gw, fac([st('z', 'echo', { text: 'z' })], [], 'other'), { resume: run })).exit, 2, 'run belongs to another factory');
});

test('GW-ORC-009 an orphaned running station at resume becomes failed with reason orphaned, then re-runs', async () => {
  const { gw } = fakeGateway({ factory: 'pawfall' });
  const R = newRunId();
  const e = (f) => gw.emitter.emit({ run: R, line: 'qa', ...f });
  e({ type: 'flx:run.started', data: { mode: 'default' } });
  for (const id of ['a', 'b', 'c']) for (const s of ['planned', 'queued']) e({ type: 'flx:station.state', station: id, state: s });
  for (const id of ['a', 'b']) { e({ type: 'flx:station.state', station: id, state: 'running', data: { attempt: 1 } }); e({ type: 'gw:job.dispatched', station: id, data: { attempt: 1 } }); }
  e({ type: 'flx:station.state', station: 'a', state: 'succeeded', data: { attempt: 1 } });
  // the process died here: b is still "running"
  const doc = fac([st('a', 'echo', { text: 'a' }), st('b', 'echo', { text: 'b' }), st('c', 'echo', { text: 'c' })], [edge('a', 'b'), edge('b', 'c')]);
  const r = await go(gw, doc, { resume: R });
  const evs = events(gw);
  assert.equal(r.exit, 0);
  assert.deepEqual(states(evs, 'b'), ['planned', 'queued', 'running', 'failed', 'queued', 'running', 'succeeded']);
  const orphan = stateEv(evs, 'b', 'failed');
  assert.equal(orphan.data.reason, 'orphaned'); assert.equal(orphan.data.mayBill, true);
  assert.equal(states(evs, 'a').length, 4, 'a was already succeeded: untouched');
  assert.deepEqual(evs.filter((x) => x.type === 'gw:job.dispatched' && x.station === 'b').map((x) => x.data.attempt), [1, 2]);
  assert.equal(deriveRun(evs).stations.b.attempts, 2);
  assertValid(evs);
});

test('GW-ORC-010 a run budget exhausted mid-run skips remaining billable stations, emits gw:budget.exceeded and exits BUDGET_EXCEEDED', async () => {
  const { gw } = fakeGateway({ approvals: ['*'], policy: { budgets: { perRunUsd: 1 } } });
  const doc = fac(['s1', 's2', 's3'].map((id, i) => st(id, 'spend', { est: '0.5', maxCost: 1 - i / 10 })), [edge('s1', 's2'), edge('s2', 's3')]);
  const r = await go(gw, doc, { mode: 'real', maxCostUsd: 1 });
  const evs = events(gw);
  assert.equal(r.exit, 1); assert.equal(r.envelope.error.code, 'BUDGET_EXCEEDED');
  assert.equal(r.envelope.error.details.budget.starvedStation, 's2');
  assert.deepEqual(['s1', 's2', 's3'].map((id) => row(r, id).state), ['succeeded', 'skipped', 'blocked']);
  assert.equal(stateEv(evs, 's2', 'skipped').data.reason, 'budget');
  const be = evs.find((e) => e.type === 'gw:budget.exceeded');
  assert.equal(be.station, 's2'); assert.equal(be.state, undefined);
  assert.equal(evs.filter((e) => e.type === 'gw:job.dispatched' && e.station !== 's1').length, 0);
  assert.equal(data(r).costUsd, 0.75, 'spent budget is read back from the event log');
  assertValid(evs);
});

test('GW-ORC-011 subsystem cache hits surface as cached without a second call, and cost nothing', async () => {
  const { gw } = fakeGateway();
  const r = await go(gw, fac([st('c', 'cached', {}), st('d', 'echo-mode', {})], [edge('c', 'd')]), { mode: 'real', maxCostUsd: 1 });
  const evs = events(gw);
  assert.equal(r.exit, 0); assert.deepEqual([row(r, 'c').state, row(r, 'd').state], ['cached', 'succeeded'], 'a cached dependency satisfies its dependants');
  assert.equal(evs.filter((e) => e.type === 'gw:job.dispatched' && e.station === 'c').length, 1);
  assert.equal(evs.filter((e) => e.type === 'flx:cost.incurred').length, 0, 'cached work is free even on a billable capability');
  assert.equal(states(evs, 'c').at(-1), 'cached');
  assert.equal(data(r).totals.cached, 1);
  assertValid(evs);
});

test('GW-ORC-012 every emitted event sequence passes the vendored FLX transition validator', async (t) => {
  if (!V) { t.skip('vendor/flx not synced'); return; }
  const { gw, dir } = fakeGateway();
  const doc = fac([
    st('ok', 'echo', { text: 'ok' }), st('fl', 'flaky', { counter: join(dir, 'c'), failures: '1' }), st('after', 'echo', { text: 'after' }),
    st('bad', 'notfound'), st('dep', 'echo', { text: 'dep' }), st('hit', 'cached', {}), st('twin1', 'echo', { text: 't' }), st('twin2', 'echo', { text: 't' }),
    { id: 'manual', line: 'qa', type: 'flx:Station' },
  ], [edge('ok', 'fl'), edge('fl', 'after'), edge('bad', 'dep'), edge('ok', 'manual'), edge('manual', 'twin2')]);
  const r = await go(gw, doc, { concurrency: 3 });
  const evs = events(gw);
  assert.equal(r.exit, 1);
  const res = V.validateEvents(evs);
  assert.deepEqual(res.issues.filter((i) => i.severity === 'error'), [], JSON.stringify(res.issues).slice(0, 1200));
  for (const id of ['ok', 'fl', 'after', 'bad', 'dep', 'hit', 'twin1', 'twin2']) { // and station by station, explicitly
    let prev = null;
    for (const s of states(evs, id)) { assert.ok(V.checkTransition(prev, s), `${id}: ${prev} -> ${s}`); prev = s; }
  }
  assert.equal(states(evs, 'manual').length, 0, 'a manual station (no machine) is scheduled around and never run');
  assert.equal(row(r, 'twin2').state, 'succeeded');
  assert.ok(evs.every((e) => e.run === evs[0].run && e.factory === 'pawfall'));
});

test('GW-ORC-013 two simultaneous runs on one factory: the second is LOCKED (exit 4); stale locks are taken over', async () => {
  const { gw, dir } = fakeGateway();
  const h = await startRun(gw, fac([st('slow', 'slow', { ms: '20000' })]), { timeoutMs: 60_000 });
  const second = await startRun(gw, fac([st('x', 'echo', { text: 'y' })]));
  assert.equal(second.error.exit, 4); assert.equal(second.error.envelope.error.code, 'LOCKED'); assert.equal(second.error.envelope.error.details.run, h.run);
  assert.equal(second.error.envelope.next[0], `gw cancel ${h.run}`);
  const other = await startRun(gw, fac([st('x', 'echo', { text: 'y' })], [], 'othergame'));
  assert.equal((await other.done).exit, 0, 'the lock is per factory');
  await cancelRun(gw, h.run); await h.done;
  assert.equal(existsSync(join(dir, '.flx', 'run-pawfall.lock')), false);
  // a lock left by a dead process is stale: the next run takes it over
  const dead = spawnSync(process.execPath, ['-e', '0']).pid;
  writeFileSync(join(dir, '.flx', 'run-pawfall.lock'), JSON.stringify({ run: newRunId(), factory: 'pawfall', pid: dead, start: 'linux:x:1', startedAt: new Date().toISOString() }));
  const r = await go(gw, fac([st('x', 'echo', { text: 'z' })]));
  assert.equal(r.exit, 0); assert.equal(existsSync(join(dir, '.flx', 'run-pawfall.lock')), false);
});

test('GW-ORC-014 gw cancel never signals a pid it cannot prove: stale or unverifiable locks leave bystanders alone', async (t) => {
  const bystander = spawn('sleep', ['30'], { stdio: 'ignore' });
  t.after(() => bystander.kill('SIGKILL'));
  const { gw, dir } = fakeGateway();
  mkdirSync(join(dir, '.flx'), { recursive: true });
  const lock = join(dir, '.flx', 'run-pawfall.lock');
  const plant = (pid, start) => { const run = newRunId(); writeFileSync(lock, JSON.stringify({ run, factory: 'pawfall', pid, start, startedAt: new Date().toISOString() })); return run; };
  const alive = () => { try { process.kill(bystander.pid, 0); return true; } catch { return false; } };
  const stale = await cancelRun(gw, plant(bystander.pid, 'linux:x:1')); // pid reused by a stranger: identity differs
  assert.equal(stale.exit, 3); assert.equal(stale.envelope.error.details.outcome, 'stale-cleaned'); assert.ok(alive()); assert.equal(existsSync(lock), false);
  const unknown = await cancelRun(gw, plant(bystander.pid, null)); // identity cannot be proven
  assert.equal(unknown.exit, 1); assert.equal(unknown.envelope.error.code, 'CANCEL_REFUSED'); assert.ok(alive()); assert.equal(existsSync(lock), true);
  for (const pid of [0, -1, 1, 2 ** 40, 1.5, '12', null]) assert.equal(lockState({ pid, start: 'x' }), 'stale', `pid ${pid} is never signalled`);
  for (const pid of [0, -1, 1]) { const c = await cancelRun(gw, plant(pid, 'x')); assert.equal(c.envelope.error.details.outcome, 'stale-cleaned'); }
  assert.equal((await cancelRun(gw, newRunId())).exit, 3, 'no lock: not running');
  assert.equal((await cancelRun(gw, 'nope')).exit, 2);
  assert.ok(alive());
});

test('GW-ORC-015 denied stations refuse the run unless --keep-going, which blocks them and their dependants and runs the rest', async () => {
  const { gw } = fakeGateway();
  const doc = fac([st('a', 'echo-mode', {}), st('s', 'spend', { est: '0.1' }), st('z', 'echo-mode', {}), st('i', 'echo-mode', {})], [edge('a', 's'), edge('s', 'z')]);
  const refused = await go(gw, doc, { mode: 'real', maxCostUsd: 1 });
  assert.equal(refused.envelope.error.code, 'APPROVAL_REQUIRED'); assert.equal(refused.envelope.error.details.denied[0].id, 's');
  assert.ok(refused.envelope.next.some((n) => n.startsWith('fix s:') || n.includes('--keep-going')));
  assert.equal(existsSync(gw.emitter.file), false, 'a refused run writes nothing');
  const r = await go(gw, doc, { mode: 'real', maxCostUsd: 1, keepGoing: true });
  const evs = events(gw);
  assert.equal(r.exit, 1);
  assert.deepEqual(['a', 's', 'z', 'i'].map((id) => row(r, id).state), ['succeeded', 'blocked', 'blocked', 'succeeded']);
  assert.equal(stateEv(evs, 's', 'blocked').data.code, 'APPROVAL_REQUIRED'); assert.equal(stateEv(evs, 'z', 'blocked').data.blockedBy, 's');
  assertValid(evs);
});

test('GW-ORC-016 gw run --dry-run returns the same order and verdicts as gw plan and executes nothing', async () => {
  const { gw, dir } = fakeGateway();
  const doc = fac([st('a', 'echo-mode', {}), st('f', 'flaky', { counter: join(dir, 'never') }), st('s', 'spend', { est: '0.1' })], [edge('a', 'f')]);
  const plan = planOp(gw, doc, { mode: 'real', maxCostUsd: 1 });
  const dry = await go(gw, doc, { mode: 'real', maxCostUsd: 1, dryRun: true });
  const strip = ({ dryRun, ...rest }) => rest; // eslint-disable-line no-unused-vars
  assert.deepEqual(strip(dry.envelope.data), plan.envelope.data); assert.equal(dry.envelope.data.dryRun, true); assert.equal(dry.exit, plan.exit);
  assert.equal(existsSync(join(dir, 'never')), false); assert.equal(existsSync(join(dir, '.flx')), false, 'no events, no lock');
});

test('GW-ORC-017 kill -9 in the middle of a run, then --resume: the stale lock is taken over, the orphan fails, the rest completes', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'factory.json'), JSON.stringify(fac([st('plan', 'echo', { text: 'plan' }), st('build', 'sleep', { ms: '700' }), st('verify', 'echo', { text: 'verify' })], [edge('plan', 'build'), edge('build', 'verify')])));
  const args = ['factory.json', '--services-dir', SERVICES, '--json', '--timeout-ms', '60000'];
  const child = spawn(process.execPath, [join(ROOT, 'bin', 'gw'), 'run', ...args], { cwd: dir, env: fakeEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; child.stderr.on('data', (c) => { err += c; }); child.stdout.on('data', () => {});
  const closed = new Promise((res) => child.on('close', res));
  const file = join(dir, '.flx', 'events', 'gateway.jsonl');
  await waitFor(() => readRunEvents(file).some((e) => e.station === 'build' && e.state === 'running'));
  child.kill('SIGKILL'); await closed;
  const run = /run (run-\w{26}) started/.exec(err)[1];
  assert.equal(existsSync(join(dir, '.flx', 'run-pawfall.lock')), true, 'the killed run left its lock behind');
  let out = ''; const code = await main(['run', ...args, '--resume', run], { env: fakeEnv(), cwd: dir, stdout: (s) => { out += s; }, stderr: () => {} });
  const evs = readRunEvents(file);
  assert.equal(code, 0, out); assert.equal(JSON.parse(out).data.state, 'succeeded');
  assert.deepEqual(states(evs, 'build'), ['planned', 'queued', 'running', 'failed', 'queued', 'running', 'succeeded']);
  assert.equal(stateEv(evs, 'build', 'failed').data.reason, 'orphaned');
  assert.deepEqual(evs.filter((e) => e.type === 'gw:job.dispatched').map((e) => `${e.station}#${e.data.attempt}`), ['plan#1', 'build#1', 'build#2', 'verify#1']);
  assert.equal(existsSync(join(dir, '.flx', 'run-pawfall.lock')), false);
  assertValid(evs);
});

// ---- CLI and HTTP surfaces
async function cli(args, { cwd } = {}) {
  let out = '', err = '';
  const dir = cwd ?? tmp();
  const exit = await main(args, { env: fakeEnv(), cwd: dir, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } });
  let json; try { json = JSON.parse(out); } catch { /* human output */ }
  return { exit, out, err, json, dir };
}
test('GW-CLI-016 gw run and gw cancel usage errors: exit 2 for bad usage, 3 for unknown things', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'f.json'), JSON.stringify(fac([st('a', 'echo', { text: 'a' })])));
  const run = (...a) => cli(['--services-dir', SERVICES, '--json', 'run', ...a], { cwd: dir });
  assert.equal((await run()).exit, 2);
  assert.equal((await run('missing.json')).exit, 3);
  assert.equal((await run('f.json', '--concurrency', '0')).exit, 2);
  assert.equal((await run('f.json', '--concurrency', 'x')).exit, 2);
  assert.equal((await run('f.json', '--mode', 'turbo')).exit, 2);
  assert.equal((await run('f.json', '--resume', 'nope')).exit, 2);
  assert.equal((await run('f.json', '--resume', newRunId(), '--idempotency-key', 'k')).exit, 2);
  assert.equal((await run('f.json', '--resume', newRunId())).exit, 3);
  assert.equal((await run('f.json', '--no-events')).exit, 2);
  assert.equal((await cli(['--json', 'cancel'], { cwd: dir })).exit, 2);
  assert.equal((await cli(['--json', 'cancel', 'nope'], { cwd: dir })).exit, 2);
  const c = await cli(['--json', 'cancel', newRunId()], { cwd: dir });
  assert.equal(c.exit, 3); assert.equal(c.json.error.details.outcome, 'not-running');
  assert.match((await cli(['--help'])).out, /run <factory\.json>[\s\S]*cancel <run-id>/);
});
test('GW-CLI-017 gw run executes a three-station factory end to end; the envelope carries run id, states, attempts, totals and cost', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'f.json'), JSON.stringify(fac([st('plan', 'echo', { text: 'plan' }), st('build', 'echo', { text: 'build' }), st('verify', 'echo', { text: 'verify' })], [edge('plan', 'build'), edge('build', 'verify')])));
  const r = await cli(['--services-dir', SERVICES, '--json', 'run', 'f.json', '--concurrency', '3'], { cwd: dir });
  assert.equal(r.exit, 0); assert.match(r.err, /run run-\w{26} started/);
  const d = r.json.data;
  assert.match(d.run, /^run-[0-9a-hjkmnp-tv-z]{26}$/); assert.equal(d.state, 'succeeded'); assert.equal(d.totals.succeeded, 3); assert.equal(d.costUsd, 0);
  assert.deepEqual(d.stations.map((s) => [s.id, s.state, s.attempts]), [['plan', 'succeeded', 1], ['build', 'succeeded', 1], ['verify', 'succeeded', 1]]);
  const evs = readRunEvents(join(dir, '.flx', 'events', 'gateway.jsonl'));
  assert.ok(evs.every((e) => e.run === d.run)); assertValid(evs);
  const human = await cli(['--services-dir', SERVICES, 'run', 'f.json', '--dry-run'], { cwd: dir });
  assert.equal(human.exit, 0); assert.match(human.out, /dryRun/);
});

function req(s, path, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = request({ host: '127.0.0.1', port: s.port, path, method, headers: data ? { 'content-type': 'application/json' } : {} }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
test('GW-HTTP-009 /v1/runs starts a run in the background, reports state from events, cancels, respects surfaceRisks and the lock', async (t) => {
  const { gw } = fakeGateway({ surface: 'http', events: true });
  const s = await startHttp({ gw, port: 0, pollMs: 20 });
  t.after(() => s.close());
  s.port = s.server.address().port;
  const post = (body) => req(s, '/v1/runs', { method: 'POST', body });
  const started = await post({ factory: fac([st('a', 'echo', { text: 'a' }), st('b', 'echo', { text: 'b' })], [edge('a', 'b')]) });
  assert.equal(started.status, 200); assert.equal(started.json.data.state, 'running'); assert.match(started.json.data.run, /^run-[0-9a-hjkmnp-tv-z]{26}$/);
  const run = started.json.data.run;
  let g; for (let i = 0; i < 300; i++) { g = await req(s, `/v1/runs/${run}`); if (g.json.data.state !== 'running') break; await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(g.status, 200); assert.equal(g.json.data.state, 'succeeded'); assert.deepEqual(g.json.data.stations.map((x) => x.state), ['succeeded', 'succeeded']);
  assert.equal((await req(s, `/v1/runs/${newRunId()}`)).status, 404);
  assert.equal((await req(s, `/v1/runs/${newRunId()}`, { method: 'DELETE' })).status, 404);
  assert.equal((await req(s, `/v1/runs/${run}`, { method: 'POST' })).status, 405);
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ factory: fac([st('a', 'echo', { text: 'a' })]), mode: 'turbo' })).status, 400);
  // net/exec stations are refused on the http surface even with approvals in the body (which are never read)
  const denied = await post({ factory: fac([st('s', 'spend', { est: '0.1' })], [], 'spendy'), mode: 'real', maxCostUsd: 1, approvals: ['*'] });
  assert.equal(denied.status, 403); assert.equal(denied.json.error.code, 'FORBIDDEN');
  // cancel a slow run; a second run on the same factory meanwhile is LOCKED (409)
  const slowDoc = fac([st('slow', 'slow', { ms: '20000' })], [], 'slowgame');
  const sl = await post({ factory: slowDoc });
  assert.equal((await post({ factory: slowDoc })).status, 409);
  await waitFor(() => events(gw).some((e) => e.run === sl.json.data.run && e.station === 'slow' && e.state === 'running'));
  const del = await req(s, `/v1/runs/${sl.json.data.run}`, { method: 'DELETE' });
  assert.equal(del.status, 200); assert.equal(del.json.data.outcome, 'cancelled');
  assert.equal((await req(s, `/v1/runs/${sl.json.data.run}`)).json.data.state, 'cancelled');
  const spec = (await req(s, '/openapi.json')).json;
  assert.ok(spec.paths['/v1/runs'].post && spec.paths['/v1/runs/{id}'].get && spec.paths['/v1/runs/{id}'].delete);
});

test('GW-ORC-018 resume events sort after the prior run even in the same millisecond (forked or separate gateway)', async () => {
  const T = 1766400000000; // frozen clock: every event shares one ms, so order rests on the id tiebreak alone
  const chain = (dir) => fac([st('a', 'echo', { text: 'a' }), st('b', 'flaky', { counter: join(dir, 'ctr'), failures: '1' }, { retry: { max: 0 } }), st('c', 'echo', { text: 'c' })], [edge('a', 'b'), edge('b', 'c')]);
  const expectB = ['planned', 'queued', 'running', 'failed', 'queued', 'running', 'succeeded'];
  for (let i = 0; i < 10; i++) {
    // same process: runFactory forks the gateway for the factory id on every call
    const { gw, dir } = fakeGateway({ now: () => T });
    const r1 = await go(gw, chain(dir));
    assert.equal(r1.exit, 1);
    assert.equal((await go(gw, chain(dir), { resume: data(r1).run })).exit, 0);
    assert.deepEqual(states(events(gw), 'b'), expectB, `forked, try ${i}`);
    assertValid(events(gw));
    // separate gateway (as a new `gw run --resume` process would be): its own generator, same log
    const { gw: g1, dir: d1 } = fakeGateway({ now: () => T });
    const s1 = await go(g1, chain(d1));
    const g2 = createGateway({ registry: fakeRegistry(), policyDoc: { gw: 1 }, cwd: d1, env: fakeEnv({}), now: () => T });
    assert.equal((await go(g2, chain(d1), { resume: data(s1).run })).exit, 0);
    assert.deepEqual(states(events(g2), 'b'), expectB, `separate gateway, try ${i}`);
    assertValid(events(g2));
  }
});

test('GW-ORC-019 ulid generator: advancePast moves past a foreign id, overflow moves to the next ms instead of wrapping, forks share it', () => {
  const g = createUlid({ now: () => 5, random: () => 0n });
  const foreign = createUlid({ now: () => 5, random: () => (1n << 79n) })();
  g.advancePast(foreign);
  assert.ok(g() > foreign, 'next id sorts after the foreign id in the same ms');
  g.advancePast('not-a-ulid'); g.advancePast(createUlid({ now: () => 1 })()); // ignored: invalid, or older
  const a = g(); assert.ok(g() > a);
  const max = createUlid({ now: () => 7, random: () => (1n << 80n) - 1n });
  const x = max(), y = max();
  assert.ok(y > x, 'no wrap to 0 in the same ms');
  assert.equal(y.slice(0, 10) > x.slice(0, 10), true, 'time part advanced');
  const { gw } = fakeGateway();
  assert.equal(gw.fork({ factory: 'other' }).emitter.ulid, gw.emitter.ulid, 'a fork shares its parent\'s id generator');
});
