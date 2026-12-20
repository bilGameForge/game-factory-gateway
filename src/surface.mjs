// Operations shared by every surface (CLI, HTTP, MCP). Each returns a gateway result {envelope, exit}; the surface
// only adapts transport. Calls go through gateway.call(), so the gateway's `surface` drives surfaceRisks.
import { ok, fail, result } from './envelope.mjs';
import { concepts } from './concepts.mjs';
import { planFactory } from './plan.mjs';

export function servicesOp(gw, { gm, warnings = [] } = {}) {
  return result(ok({ services: gw.services({ gm }), ...(warnings.length ? { warnings } : {}) }, ['gw describe <service>']), 0);
}

export function describeOp(registry, target) {
  if (!target || typeof target !== 'string') return result(fail('BAD_INPUT', 'usage: gw describe <service>[.<capability>]'), 2);
  const dot = target.indexOf('.');
  const sid = dot < 0 ? target : target.slice(0, dot);
  const svc = registry.get(sid);
  if (!svc) return result(fail('UNKNOWN_SERVICE', `no service "${sid}"`, { services: registry.list().map((s) => s.id) }, ['gw services']));
  if (dot < 0) return result(ok({ ...svc, capabilities: svc.capabilities.map((c) => ({ name: c.name, summary: c.summary, risk: c.risk, modes: c.modes ?? null, cost: c.cost?.model ?? 'none' })) }, svc.capabilities.slice(0, 2).map((c) => `gw describe ${sid}.${c.name}`)), 0);
  const cap = registry.capability(sid, target.slice(dot + 1));
  if (!cap) return result(fail('UNKNOWN_CAPABILITY', `service "${sid}" has no capability "${target.slice(dot + 1)}"`, { available: svc.capabilities.map((c) => c.name) }));
  return result(ok({ service: sid, ...cap }, [`gw call ${sid}.${cap.name} --input '{}'`]), 0);
}

export function mechanicsOp(registry, concept) {
  const idx = registry.concepts();
  if (!concept) return result(ok({ concepts: [...idx.entries()].map(([c, providers]) => ({ concept: c, providers })) }, ['gw mechanics parry']), 0);
  const r = concepts().resolve(concept);
  if (r.error === 'BAD_INPUT') return result(fail('BAD_INPUT', `"${concept}" is not a concept (expected e.g. parry, deflect, action.defense or gm:action.defense.parry)`), 2);
  if (r.error === 'AMBIGUOUS') return result(fail('AMBIGUOUS_CONCEPT', `"${concept}" matches several concepts; use the full CURIE`, { candidates: r.candidates }, r.candidates.map((c) => `gw mechanics ${c}`)));
  if (r.error === 'UNKNOWN') return result(fail('NOT_FOUND', `"${concept}" is not a concept in the gm vocabulary`, { tagged: [...idx.keys()] }, ['gw mechanics']));
  const providers = registry.byConcept(r.curie, { expand: true });
  if (!providers.length) return result(fail('NOT_FOUND', `no capability implements ${r.curie}`, { concept: r.curie, label: r.label, narrower: r.descendants, tagged: [...idx.keys()] }, ['gw mechanics']));
  const callable = providers.filter((p) => p.availability === 'available');
  return result(ok({ concept: r.curie, label: r.label ?? null, providers }, callable.map((p) => `gw describe ${p.service}.${p.capability}`)), 0);
}

/** Plan verdicts as this gateway's surface would see them; `approvals` adds to the gateway's own grants (CLI only). */
export function planOp(gw, doc, { mode, approvals = [], maxCostUsd } = {}) {
  return planFactory(doc, { registry: gw.registry, gateway: gw, mode, approvals: [...new Set([...gw.approvals, ...approvals])], maxCostUsd, routes: gw.policy.doc.routes, surface: gw.surface });
}

const MODES = new Set(['fake', 'offline', 'real']);
/** Validates the call options a remote surface may set; approvals are deliberately not among them. */
export function callOptions({ mode, maxCostUsd, run, station } = {}) {
  if (mode !== undefined && !MODES.has(mode)) return { error: result(fail('BAD_INPUT', 'mode must be fake, offline or real'), 2) };
  if (maxCostUsd !== undefined && !(typeof maxCostUsd === 'number' && Number.isFinite(maxCostUsd) && maxCostUsd >= 0)) return { error: result(fail('BAD_INPUT', 'maxCostUsd must be a non-negative number'), 2) };
  for (const [k, v] of Object.entries({ run, station })) if (v !== undefined && typeof v !== 'string') return { error: result(fail('BAD_INPUT', `${k} must be a string`), 2) };
  return { opts: { mode, maxCostUsd, run, station } };
}

/** Risks callable on a surface under the gateway's policy (null = unrestricted). */
export const surfaceAllows = (gw, surface, risk) => { const a = gw.policy.doc.surfaceRisks?.[surface]; return !a || a.includes(risk); };
