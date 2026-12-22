// The gateway core: route -> validate -> policy -> (preflight cost) -> spawn -> normalise -> redact -> emit FLX events.
// Surfaces (CLI, HTTP in http.mjs, MCP in mcp.mjs) are thin wrappers over createGateway().
import { join } from 'node:path';
import { validate } from './schema.mjs';
import { inputProblem } from './input-guard.mjs';
import { ok, fail, result, exitCodeFor } from './envelope.mjs';
import { GW_ROOT, resolveCommand } from './registry.mjs';
import { createPolicy, spendFromEvents, utcDayStart } from './policy.mjs';
import { renderArgv, ArgvError } from './argv.mjs';
import { runCommand, scrubEnv, argvProblem } from './run.mjs';
import { normalise } from './dialects/index.mjs';
import { createEmitter } from './flx-emit.mjs';
import { ulid } from './ulid.mjs';
import { redactDeep } from './redact.mjs';

const dig = (obj, path) => path.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), obj);
const SAFE_FACTORY = /^[a-z][a-z0-9_.-]{0,127}$/;

export function createGateway({ registry, policyDoc = {}, cwd = process.cwd(), env = process.env, flxDir, events = true, factory, now = Date.now, root = GW_ROOT, surface = 'cli', approvals = [], depth, keepEvents = true, idGen } = {}) {
  const policy = createPolicy(policyDoc, { cwd });
  const fx = flxDir ?? join(cwd, '.flx');
  const factoryId = SAFE_FACTORY.test(factory ?? env.GW_FACTORY ?? '') ? (factory ?? env.GW_FACTORY) : 'adhoc';
  const emitter = createEmitter({ dir: fx, factory: factoryId, enabled: events, now, memory: keepEvents, redactOpts: { env }, ...(idGen ? { ulid: idGen } : {}) });
  const hop = depth ?? (Number.parseInt(env.GW_DEPTH ?? '0', 10) || 0);
  const routes = policy.doc.routes ?? {};

  const spendFor = (o) => {
    const b = policy.doc.budgets;
    if (!Object.values(b).some((x) => typeof x === 'number')) return {};
    return {
      run: o.run ? spendFromEvents(emitter.file, { run: o.run, factory: factoryId }) : 0,
      factory: spendFromEvents(emitter.file, { factory: factoryId }),
      day: spendFromEvents(emitter.file, { sinceIso: utcDayStart(now()) }),
    };
  };

  async function estimate(service, cap, input, mode, o) {
    const est = cap.cost?.estimator;
    if (!est) return undefined;
    const estInput = Object.fromEntries(Object.entries(est.input ?? {}).filter(([, src]) => input[src] !== undefined).map(([dst, src]) => [dst, input[src]]));
    const ecap = service.capabilities.find((c) => c.name === est.capability);
    const em = ecap?.modes?.includes(mode) ? mode : undefined;
    const r = await callResolved(service, ecap, estInput, { ...o, mode: em, internal: true, onStart: undefined });
    const usd = r.envelope.ok ? dig(r.envelope.data?.result, est.usdPath.replace(/^data\./, '')) : undefined;
    return typeof usd === 'number' ? usd : undefined;
  }

  async function callResolved(service, cap, input, o = {}) {
    const corr = o.correlationId ?? ulid();
    const qn = `${service.id}.${cap.name}`;
    // o.stationState === false: the orchestrator (orchestrate.mjs) owns every station state transition; no state is emitted here.
    const own = o.station && o.stationState !== false;
    const ev = (f) => { if (!o.internal) emitter.emit({ run: o.run, line: o.line, station: o.station, refs: [`gw:cap.${qn}`], ...f, ...(o.stationState === false ? { state: undefined } : {}), data: { correlationId: corr, service: service.id, capability: cap.name, ...(o.eventData ?? {}), ...(f.data ?? {}) } }); };
    if (cap.availability === 'proposed') return result(fail('UNSUPPORTED', `${qn} is a proposed capability (not available yet)`, { availability: 'proposed' }, ['gw describe ' + qn]));
    const hostile = inputProblem(input);
    if (hostile) return result(fail('BAD_INPUT', `invalid input for ${qn}: ${hostile.message}`, { path: hostile.path }, [`gw describe ${qn}`]));
    const errs = validate(cap.inputSchema, input);
    if (errs.length) return result(fail('BAD_INPUT', `invalid input for ${qn}`, errs, [`gw describe ${qn}`]));
    const mode = cap.modes ? (o.mode ?? policy.doc.defaultMode) : undefined;
    const base = { service, capability: cap, input, mode: o.mode, surface, approvals: [...approvals, ...(o.approvals ?? [])], maxCostUsd: o.maxCostUsd, spend: spendFor(o), depth: hop };
    let verdict = policy.evaluate(base);
    const costish = new Set(['BUDGET_REQUIRED', 'BUDGET_EXCEEDED', 'COST_UNKNOWN']);
    if (verdict.effective.billable && cap.cost?.estimator && (!verdict.deny || costish.has(verdict.deny.code))) {
      const preOther = verdict.checks.find((c) => !c.ok && !costish.has(c.code));
      if (!preOther) verdict = policy.evaluate({ ...base, estimatedUsd: await estimate(service, cap, input, mode, o) });
    }
    if (!verdict.allow) {
      // event types are the ones defined by lines' gw vocab pack: budget.exceeded / approval.requested / policy.denied
      const denyType = verdict.deny.code === 'BUDGET_EXCEEDED' ? 'gw:budget.exceeded' : verdict.deny.code === 'APPROVAL_REQUIRED' ? 'gw:approval.requested' : 'gw:policy.denied';
      ev({ type: denyType, state: o.station ? 'blocked' : undefined, msg: verdict.deny.message, data: { code: verdict.deny.code, checks: verdict.checks.filter((c) => !c.ok) } });
      const failed = verdict.checks.filter((c) => !c.ok);
      const next = failed.flatMap((c) => (c.code === 'APPROVAL_REQUIRED' ? [`add --approve ${qn}`] : c.code === 'BUDGET_REQUIRED' ? ['add --max-cost <usd>'] : c.code === 'MODE_UNSUPPORTED' && verdict.deny.details?.supported?.length ? [`use --mode ${verdict.deny.details.supported.join('|')}`] : []));
      return result(fail(verdict.deny.code, verdict.deny.message, { ...(verdict.deny.details ?? {}), failedChecks: failed, effective: verdict.effective }, next));
    }
    if (service.kind !== 'cli') return result(fail('UNSUPPORTED_KIND', `service kind "${service.kind}" is not implemented in this build (cli only; see SPEC/11-roadmap.md)`, { kind: service.kind }));
    const eff = verdict.effective;
    if (eff.approvalRequired && eff.approved) ev({ type: 'gw:approval.granted', msg: `${qn} approved`, data: { mode: mode ?? 'n/a' } });
    const effInput = { ...input, ...(eff.inputPatch ?? {}) };
    const cmd = resolveCommand(service, { env, root });
    if (!cmd) return result(fail('SERVICE_NOT_FOUND', `no usable command for service "${service.id}"`, { override: service.command?.env, candidates: service.command?.candidates?.map((c) => c.label ?? c.argv[0]) }, ['gw health']));
    let argv;
    try { argv = [...cmd.argv, ...renderArgv(cap.argv, effInput, { mode })]; } catch (e) {
      if (e instanceof ArgvError) return result(fail('BAD_INPUT', e.message, e.details));
      throw e;
    }
    const tooBig = argvProblem(argv);
    if (tooBig) return result(fail('BAD_INPUT', `input for ${qn} does not fit a command line: ${tooBig}`));
    const sec = service.env?.secretsModes ?? ['real'];
    const childEnv = scrubEnv(env, {
      pass: service.env?.pass ?? [], secrets: service.env?.secrets ?? [], allowSecrets: sec.includes(mode ?? ''),
      extra: { GW_CORRELATION_ID: corr, GW_DEPTH: String(hop + 1), GW_FACTORY: factoryId, ...(o.run ? { GW_RUN: o.run } : {}) },
    });
    const timeoutMs = o.timeoutMs ?? cap.timeoutMs ?? service.defaults?.timeoutMs ?? 600_000;
    o.onStart?.();
    ev({ type: 'gw:job.dispatched', ...(o.station ? { state: 'running' } : {}), msg: `${qn} started`, data: { mode: mode ?? 'n/a', risk: eff.risk, via: o.via } });
    const raw = await runCommand({ argv, cwd, env: childEnv, timeoutMs, maxBytes: service.defaults?.maxOutputBytes, signal: o.signal });
    const n = normalise(service.dialect, raw, { service: service.id, exitCodes: service.exitCodes, redactOpts: { env }, timeoutMs });
    const reported = cap.cost?.reportedUsdPath ? dig(n.envelope.data ?? n.envelope.error?.details?.result, cap.cost.reportedUsdPath.replace(/^data\./, '')) : null;
    const spent = typeof reported === 'number' ? reported : null;
    const call = { service: service.id, capability: cap.name, mode: mode ?? 'n/a', via: o.via, correlationId: corr, durationMs: raw.durationMs, native: n.native, commandSource: cmd.source, ...(spent !== null ? { costUsd: spent } : {}), ...(eff.reserveUsd != null ? { reservedUsd: eff.reserveUsd } : {}), ...(n.warnings?.length ? { warnings: n.warnings } : {}) };
    let envelope = n.envelope;
    if (envelope.ok) envelope = ok({ result: envelope.data, call: redactDeep(call, { env }) }, envelope.next);
    else envelope.error.details = { ...(envelope.error.details ?? {}), call: redactDeep(call, { env }) };
    ev({ type: 'gw:job.completed', state: o.station ? n.state : undefined, msg: envelope.ok ? `${qn} ok` : `${qn} failed: ${envelope.error.code}`, data: { ok: envelope.ok, exit: n.exit, native: n.native, durationMs: raw.durationMs, ...(envelope.ok ? {} : { code: envelope.error.code, retryable: n.retryable }) } });
    if (own) ev({ type: 'flx:station.state', state: n.state, msg: `${qn} ${n.state}`, data: { states: n.states } });
    if (eff.billable && n.state !== 'cached') { // a subsystem cache hit costs nothing
      const usd = spent ?? eff.reserveUsd;
      if (typeof usd === 'number') ev({ type: 'flx:cost.incurred', cost: { usd }, msg: `${qn} ${spent !== null ? 'reported' : 'reserved'} $${usd}`, data: { source: spent !== null ? 'reported' : 'reserved', mode } });
    }
    return { envelope, exit: n.exit, retryable: n.retryable, mayBill: n.mayBill, state: n.state, states: n.states };
  }

  return {
    policy, emitter, registry, cwd, factory: factoryId, surface, approvals: [...approvals], flxDir: fx,
    /** Same gateway (registry, policy, grants, surface) writing events for another factory id; `gw run` uses the factory document's id. */
    fork: (over = {}) => createGateway({ registry, policyDoc, cwd, env, flxDir: fx, events, factory: factoryId, now, root, surface, approvals, depth, keepEvents, idGen: emitter.ulid, ...over }), // one id generator per log: forked emitters stay ordered
    async call(name, input = {}, o = {}) {
      const r = registry.resolve(name, { routes });
      if (r.error) return result(r.error);
      return callResolved(r.service, r.capability, input ?? {}, { ...o, via: r.via });
    },
    services({ gm } = {}) { return registry.list().filter((s) => !gm || registry.byConcept(gm, { expand: true }).some((p) => p.service === s.id)).map((s) => ({ id: s.id, title: s.title, version: s.version, kind: s.kind, dialect: s.dialect, trust: s.source.trust, capabilities: s.capabilities.length })); },
    async health(id, { timeoutMs } = {}) {
      const list = id ? [registry.get(id)].filter(Boolean) : registry.list();
      if (id && !list.length) return result(fail('UNKNOWN_SERVICE', `no service "${id}"`, { services: registry.list().map((s) => s.id) }));
      const rows = [];
      for (const s of list) {
        if (s.kind !== 'cli' || !s.health) { rows.push({ service: s.id, status: 'unsupported', reason: s.health ? `kind ${s.kind}` : 'no health check declared' }); continue; }
        const cmd = resolveCommand(s, { env, root });
        if (!cmd) { rows.push({ service: s.id, status: 'down', reason: 'no usable command', source: null }); continue; }
        const raw = await runCommand({ argv: [...cmd.argv, ...s.health.argv], cwd, env: scrubEnv(env, { pass: s.env?.pass ?? [] }), timeoutMs: timeoutMs ?? s.health.timeoutMs ?? 15000, maxBytes: 1 << 20 });
        const up = !raw.spawnError && !raw.timedOut && raw.exitCode === (s.health.expectExit ?? 0);
        const line = ((raw.stdout || raw.stderr).split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 200);
        rows.push({ service: s.id, status: up ? 'up' : 'down', latencyMs: raw.durationMs, source: cmd.source, ...(up ? { info: redactDeep(line, { env }) } : { reason: raw.spawnError ? `spawn ${raw.spawnError.code}` : raw.timedOut ? 'timeout' : `exit ${raw.exitCode}` }) });
      }
      const down = rows.filter((r) => r.status === 'down');
      if (down.length) return result(fail('SERVICE_DOWN', `${down.length} service(s) down: ${down.map((d) => d.service).join(', ')}`, { services: rows }, down.map((d) => `set the command override for ${d.service}`)), 1);
      return result(ok({ services: rows }), 0);
    },
  };
}
export { exitCodeFor };
