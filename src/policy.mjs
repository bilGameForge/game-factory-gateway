// Policy engine: pure decisions. Never executes anything.
//   evaluate(req) -> {allow, deny?:{code,message,details}, checks[], effective{...}}
// Checks (in order): service -> mode -> risk -> surface -> paths -> approval -> cost/budget.
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { dirname, resolve, sep, join } from 'node:path';
import { validate } from './schema.mjs';
import { GW_ROOT, RISKS, MODES } from './registry.mjs';

export const POLICY_SCHEMA = JSON.parse(readFileSync(join(GW_ROOT, 'schemas/policy.v1.json'), 'utf8'));
export const DEFAULT_POLICY = Object.freeze({
  gw: 1, defaultMode: 'fake', allowModes: [...MODES], allowRisks: [...RISKS],
  surfaceRisks: { http: ['read', 'write'], mcp: ['read', 'write'] },
  approval: { modes: ['real'], risks: ['net'], capabilities: [] },
  roots: null, budgets: { perCallUsd: null, perRunUsd: null, perFactoryUsd: null, perDayUsd: null },
  unknownCost: 'reserve', allowServices: null, denyServices: [], denyCapabilities: [], allowRemoteHttp: false, maxDepth: 3, routes: {},
});

export function loadPolicyFile(file) {
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  const errs = validate(POLICY_SCHEMA, doc);
  if (errs.length) throw Object.assign(new Error(`invalid policy ${file}: ${errs.join('; ')}`), { problems: errs });
  return doc;
}
/**
 * An untrusted policy (gw.policy.json found in the project, not named by --policy / GW_POLICY) may only tighten
 * DEFAULT_POLICY. Returns {doc, ignored:[{field, reason}]}; ignored fields fall back to the default.
 * budgets.perCallUsd is ignored because setting it waives the --max-cost requirement for billable calls.
 */
export function tightenOnly(doc, { cwd = process.cwd() } = {}) {
  const D = DEFAULT_POLICY, out = { gw: doc.gw }, ignored = [];
  const within = (a, b) => a.every((x) => b.includes(x));
  const keep = (field, value, okay, reason, set) => { if (value === undefined) return; if (okay) set(value); else ignored.push({ field, reason }); };
  const put = (k) => (v) => { out[k] = v; };
  const sub = (k) => (sk) => (v) => { (out[k] ??= {})[sk] = v; };
  keep('defaultMode', doc.defaultMode, doc.defaultMode === D.defaultMode, `only "${D.defaultMode}"`, put('defaultMode'));
  keep('allowModes', doc.allowModes, within(doc.allowModes ?? [], D.allowModes), 'subset only', put('allowModes'));
  keep('allowRisks', doc.allowRisks, within(doc.allowRisks ?? [], D.allowRisks), 'subset only', put('allowRisks'));
  for (const [s, v] of Object.entries(doc.surfaceRisks ?? {})) keep(`surfaceRisks.${s}`, v, within(v, D.surfaceRisks[s] ?? []), `subset of ${JSON.stringify(D.surfaceRisks[s] ?? [])} only`, sub('surfaceRisks')(s));
  for (const [a, v] of Object.entries(doc.approval ?? {})) keep(`approval.${a}`, v, within(D.approval[a], v), `must keep ${JSON.stringify(D.approval[a])}`, sub('approval')(a));
  const base = realPath(cwd);
  keep('roots', doc.roots, (doc.roots ?? []).every((r) => inside(realPath(resolve(cwd, r)), [base])), 'roots must stay inside the project', put('roots'));
  for (const [b, v] of Object.entries(doc.budgets ?? {})) keep(`budgets.${b}`, v, b !== 'perCallUsd', 'would waive --max-cost for billable calls', sub('budgets')(b));
  keep('allowRemoteHttp', doc.allowRemoteHttp, doc.allowRemoteHttp === false, 'only false', put('allowRemoteHttp'));
  keep('maxDepth', doc.maxDepth, doc.maxDepth <= D.maxDepth, `at most ${D.maxDepth}`, put('maxDepth'));
  for (const k of ['unknownCost', 'allowServices', 'denyServices', 'denyCapabilities', 'routes']) keep(k, doc[k], true, '', put(k));
  return { doc: out, ignored };
}

export const mergePolicy = (doc = {}) => ({
  ...DEFAULT_POLICY, ...doc,
  surfaceRisks: { ...DEFAULT_POLICY.surfaceRisks, ...(doc.surfaceRisks ?? {}) },
  approval: { ...DEFAULT_POLICY.approval, ...(doc.approval ?? {}) },
  budgets: { ...DEFAULT_POLICY.budgets, ...(doc.budgets ?? {}) },
});

/** Real location of p, following symlinks through the nearest existing ancestor (so a link cannot escape). */
export function realPath(p) {
  let cur = resolve(p); const rest = [];
  while (!existsSync(cur) && dirname(cur) !== cur) { rest.unshift(cur.slice(dirname(cur).length + 1)); cur = dirname(cur); }
  try { cur = realpathSync(cur); } catch { /* keep */ }
  return resolve(cur, ...rest);
}
const inside = (p, roots) => roots.some((r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep));

const pathFields = (schema) => Object.entries(schema?.properties ?? {}).flatMap(([k, s]) => (s['x-path'] ? [[k, s['x-path'], false]] : s.type === 'array' && s.items?.['x-path'] ? [[k, s.items['x-path'], true]] : []));

/** Matches "*", "svc.*", "svc.cap". */
export const approvalMatches = (grants, svc, cap) => grants.some((g) => g === '*' || g === `${svc}.*` || g === `${svc}.${cap}`);

export function createPolicy(doc = {}, { cwd = process.cwd() } = {}) {
  const p = mergePolicy(doc);
  const roots = (p.roots?.length ? p.roots : ['.']).map((r) => realPath(resolve(cwd, r)));
  const min = (...xs) => { const v = xs.filter((x) => typeof x === 'number'); return v.length ? Math.min(...v) : null; };

  function evaluate(req) {
    const { service, capability: cap, input = {}, mode: reqMode, surface = 'cli', approvals = [], maxCostUsd, estimatedUsd, spend = {}, depth = 0 } = req;
    const sid = service.id, qn = `${sid}.${cap.name}`;
    const checks = [];
    let deny = null;
    const check = (id, okay, code, message, details) => {
      checks.push({ id, ok: okay, ...(okay ? {} : { code, message }) });
      if (!okay && !deny) deny = { code, message, ...(details ? { details } : {}) };
    };
    // 1. service / capability allow-deny + hop depth
    check('service', !(p.denyServices.includes(sid) || p.denyCapabilities.includes(qn) || (p.allowServices && !p.allowServices.includes(sid))), 'FORBIDDEN', `${qn} is not allowed by policy`);
    check('depth', depth < p.maxDepth, 'LOOP_DETECTED', `gateway hop depth ${depth} reached maxDepth ${p.maxDepth}`, { depth, maxDepth: p.maxDepth });
    // 2. mode
    let mode = reqMode ?? p.defaultMode;
    if (!cap.modes) {
      check('mode', reqMode === undefined, 'MODE_UNSUPPORTED', `${qn} does not take a mode`, { supported: [] });
      mode = 'n/a';
    } else {
      check('mode', cap.modes.includes(mode), 'MODE_UNSUPPORTED', `${qn} does not support mode "${mode}"`, { supported: cap.modes });
      check('mode-allowed', p.allowModes.includes(mode), 'FORBIDDEN', `policy does not allow mode "${mode}"`, { allowed: p.allowModes });
    }
    // 3. risk (+ surface restriction for http/mcp)
    const risk = cap.riskByMode?.[mode] ?? cap.risk;
    check('risk', p.allowRisks.includes(risk), 'FORBIDDEN', `policy does not allow ${risk} capabilities`, { risk, allowed: p.allowRisks });
    const surfaceAllowed = p.surfaceRisks[surface];
    if (surfaceAllowed) check('surface', surfaceAllowed.includes(risk), 'FORBIDDEN', `the ${surface} surface allows only ${surfaceAllowed.join(',')} capabilities (this is ${risk}); use the CLI or widen surfaceRisks`, { risk, surface });
    // 4. path confinement
    const checked = [];
    for (const [field, , isArray] of pathFields(cap.inputSchema)) {
      for (const v of isArray ? [].concat(input[field] ?? []) : [input[field]]) {
        if (typeof v !== 'string' || !v) continue;
        const rp = v.includes('\0') ? null : realPath(resolve(cwd, v));
        const good = rp !== null && inside(rp, roots);
        checked.push(field);
        check('path', good, 'PATH_DENIED', `${field} "${v.replace(/\0/g, '\\0')}" is outside the allowed roots`, { field, roots });
      }
    }
    if (!checked.length) checks.push({ id: 'path', ok: true, note: 'no path inputs' });
    // 5. approval
    const needs = cap.approval === 'always' || (cap.approval === 'real' && mode === 'real') || (cap.approval === undefined && (p.approval.modes.includes(mode) || p.approval.risks.includes(risk))) || p.approval.capabilities.some((g) => approvalMatches([g], sid, cap.name));
    const approved = !needs || approvalMatches(approvals, sid, cap.name);
    check('approval', approved, 'APPROVAL_REQUIRED', `${qn} needs approval (${cap.approval === 'always' ? 'always' : `mode ${mode}, risk ${risk}`})`, { grant: qn });
    // 6. cost + budgets
    const cost = cap.cost ?? { model: 'none' };
    const billable = cost.model !== 'none' && (cost.billableModes ?? ['real']).includes(mode);
    let capUsd = null, reserveUsd = null, inputPatch;
    if (billable) {
      const bud = p.budgets;
      const remaining = (limit, spent) => (typeof limit === 'number' ? Math.max(0, limit - (spent ?? 0)) : null);
      const callCap = min(maxCostUsd, bud.perCallUsd);
      const caps = { call: callCap, run: remaining(bud.perRunUsd, spend.run), factory: remaining(bud.perFactoryUsd, spend.factory), day: remaining(bud.perDayUsd, spend.day) };
      capUsd = min(...Object.values(caps));
      check('cost-cap', typeof callCap === 'number', 'BUDGET_REQUIRED', `${qn} in mode ${mode} spends money: pass --max-cost <usd> (or set budgets.perCallUsd)`, { mode });
      const est = cost.model === 'fixed' ? cost.fixedUsd : estimatedUsd;
      if (est === undefined || est === null) {
        check('cost-known', p.unknownCost !== 'deny', 'COST_UNKNOWN', `${qn}: cost cannot be estimated and policy unknownCost is "deny"`);
        if (typeof callCap === 'number') reserveUsd = callCap; // books the whole cap as reserved spend
      } else {
        reserveUsd = est;
        for (const [scope, limit] of Object.entries(caps)) if (typeof limit === 'number') check(`budget-${scope}`, est <= limit + 1e-9, 'BUDGET_EXCEEDED', `estimated $${est} exceeds the ${scope} budget remaining ($${limit})`, { estimatedUsd: est, scope, remainingUsd: limit });
      }
      if (cost.nativeCapInput && typeof capUsd === 'number') inputPatch = { [cost.nativeCapInput]: typeof input[cost.nativeCapInput] === 'number' ? Math.min(input[cost.nativeCapInput], capUsd) : capUsd };
    } else checks.push({ id: 'cost', ok: true, note: 'not billable' });
    return {
      allow: !deny, ...(deny ? { deny } : {}), checks,
      effective: { service: sid, capability: cap.name, mode, risk, billable, approvalRequired: needs, approved, costCapUsd: capUsd, reserveUsd, ...(inputPatch ? { inputPatch } : {}) },
    };
  }
  return { doc: p, roots, evaluate };
}

/** Sum `flx:cost.incurred` USD from a gateway events file, optionally scoped. */
export function spendFromEvents(eventsFile, { factory, run, sinceIso } = {}) {
  let text = '';
  try { text = readFileSync(eventsFile, 'utf8'); } catch { return 0; }
  let total = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type !== 'flx:cost.incurred' || typeof ev.cost?.usd !== 'number') continue;
    if (factory && ev.factory !== factory) continue;
    if (run && ev.run !== run) continue;
    if (sinceIso && ev.t < sinceIso) continue;
    total += ev.cost.usd;
  }
  return Math.round(total * 1e6) / 1e6;
}
export const utcDayStart = (now = Date.now()) => `${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`;
