// `gw plan`: topological order + policy verdicts for an flx.factory graph. Executes nothing.
// Edge semantics (flx/1, lines SPEC/02): every edge type runs `from` before `to`; for flx:dependsOn the target
// needs the source's `done` (control edges run `x.done` -> `y.start`). Ports ("station.port") reduce to stations.
import { ok, fail, result } from './envelope.mjs';
import { validate } from './schema.mjs';
import { inputProblem } from './input-guard.mjs';

const EDGE_TYPES = new Set(['flx:dataflow', 'flx:feeds', 'flx:dependsOn']);
export const stationOf = (ref) => String(ref).split('.')[0];

/** Kahn's algorithm. Returns {order, waves} or {cycle:[ids]}; deterministic (ids sorted within a wave). */
export function topoSort(ids, deps) {
  const indeg = new Map(ids.map((i) => [i, 0])), out = new Map(ids.map((i) => [i, new Set()]));
  for (const [before, after] of deps) { if (!out.get(before).has(after)) { out.get(before).add(after); indeg.set(after, indeg.get(after) + 1); } }
  const waves = []; const order = [];
  let ready = ids.filter((i) => indeg.get(i) === 0).sort();
  while (ready.length) {
    waves.push(ready); order.push(...ready);
    const next = [];
    for (const i of ready) for (const j of out.get(i)) { indeg.set(j, indeg.get(j) - 1); if (indeg.get(j) === 0) next.push(j); }
    ready = next.sort();
  }
  if (order.length !== ids.length) return { cycle: ids.filter((i) => !order.includes(i)).sort() };
  return { order, waves };
}

export function planFactory(doc, { registry, gateway, mode, approvals = [], maxCostUsd, routes = {}, surface = 'cli' } = {}) {
  const bad = (m, d) => result(fail('BAD_INPUT', m, d));
  if (!doc || doc.flx !== 1 || doc.kind !== 'flx.factory') return bad('not an flx.factory document (needs flx:1, kind "flx.factory")');
  if (!Array.isArray(doc.stations) || !doc.stations.length) return bad('factory has no stations');
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const shape = doc.stations.flatMap((s, i) => (!isObj(s) || typeof s.id !== 'string' || !s.id ? [`stations[${i}]: needs an object with a string id`]
    : s.machine != null && !(isObj(s.machine) && typeof s.machine.service === 'string' && typeof s.machine.capability === 'string') ? [`stations[${i}] (${s.id}): machine needs string service and capability`]
      : s.params != null && !isObj(s.params) ? [`stations[${i}] (${s.id}): params must be an object`] : []));
  if (doc.edges !== undefined && !(Array.isArray(doc.edges) && doc.edges.every(isObj))) shape.push('edges must be an array of objects');
  if (shape.length) return bad('malformed factory document', shape);
  const ids = doc.stations.map((s) => s.id);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) return bad(`duplicate station ids: ${[...new Set(dup)].join(', ')}`, { duplicates: [...new Set(dup)] });
  const set = new Set(ids), deps = [], problems = [];
  for (const e of doc.edges ?? []) {
    if (!EDGE_TYPES.has(e.type)) problems.push(`edge ${e.id}: unknown type ${e.type}`);
    const a = stationOf(e.from), b = stationOf(e.to);
    for (const [r, s] of [[e.from, a], [e.to, b]]) if (!set.has(s)) problems.push(`edge ${e.id}: unknown station "${s}" in "${r}"`);
    if (set.has(a) && set.has(b)) deps.push([a, b]);
  }
  if (problems.length) return bad('invalid edges', problems);
  const sorted = topoSort(ids, deps);
  if (sorted.cycle) return result(fail('CYCLE', `factory graph has a cycle among: ${sorted.cycle.join(', ')}`, { cycle: sorted.cycle }));
  const byId = new Map(doc.stations.map((s) => [s.id, s]));
  const stations = sorted.order.map((id) => {
    const s = byId.get(id);
    const row = { id, line: s.line ?? null, type: s.type ?? null, wave: sorted.waves.findIndex((w) => w.includes(id)), machine: s.machine ?? null };
    if (!s.machine) return { ...row, verdict: { allow: true, code: null, note: 'no machine bound (manual/planned station)' }, runnable: false };
    const name = `${s.machine.service}.${s.machine.capability}`;
    const r = registry.resolve(name, { routes });
    if (r.error) return { ...row, runnable: false, verdict: { allow: false, code: r.error.error.code, message: r.error.error.message } };
    const hostile = inputProblem(s.params ?? {});
    const inputErrors = hostile ? [`${hostile.path}: ${hostile.message}`] : validate(r.capability.inputSchema, s.params ?? {});
    const v = gateway.policy.evaluate({ service: r.service, capability: r.capability, input: s.params ?? {}, mode, surface, approvals, maxCostUsd, depth: 0 });
    return { ...row, resolved: `${r.service.id}.${r.capability.name}`, via: r.via, runnable: v.allow && !inputErrors.length, risk: v.effective.risk, mode: v.effective.mode, billable: v.effective.billable, approvalRequired: v.effective.approvalRequired && !v.effective.approved,
      estimatedUsd: r.capability.cost?.model === 'fixed' && v.effective.billable ? r.capability.cost.fixedUsd : null,
      verdict: inputErrors.length ? { allow: false, code: 'BAD_INPUT', message: inputErrors[0], problems: inputErrors } : v.allow ? { allow: true, code: null } : { allow: false, code: v.deny.code, message: v.deny.message } };
  });
  const denied = stations.filter((s) => !s.verdict.allow);
  const data = {
    factory: doc.id, order: sorted.order, waves: sorted.waves, stations,
    totals: { stations: stations.length, runnable: stations.filter((s) => s.runnable).length, denied: denied.length, estimatedUsd: stations.reduce((a, s) => a + (s.estimatedUsd ?? 0), 0), unestimated: stations.filter((s) => s.billable && s.estimatedUsd === null).length },
  };
  const next = denied.length ? denied.map((s) => `fix ${s.id}: ${s.verdict.code}`) : ['gw run <factory.json> executes this plan'];
  return result(ok(data, next), 0);
}
