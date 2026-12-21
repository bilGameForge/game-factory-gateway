// Service registry: loads and validates `services/*.service.json`, resolves routes and commands.
import { concepts } from './concepts.mjs';
import { readFileSync, readdirSync, existsSync, statSync, accessSync, constants } from 'node:fs';
import { dirname, join, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './schema.mjs';
import { fail } from './envelope.mjs';

export const GW_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SERVICE_SCHEMA = JSON.parse(readFileSync(join(GW_ROOT, 'schemas/service.v1.json'), 'utf8'));
export const RISKS = ['read', 'write', 'exec', 'net'];
export const MODES = ['fake', 'offline', 'real'];
const ARGV_KEYS = ['pos', 'flag', 'switch', 'modeMap', 'json', 'jsonInput'];
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const EXIT_KEY = /^(exit:\d{1,3}|code:[A-Za-z0-9_.-]{1,64})$/;

const propNames = (schema) => Object.keys(schema?.properties ?? {});

/** Validate one descriptor document. Returns string[] of problems (empty = valid). */
export function validateDescriptor(doc, { allowRemoteHttp = false } = {}) {
  const errs = validate(SERVICE_SCHEMA, doc);
  if (errs.length) return errs;
  const e = [];
  if (doc.kind === 'cli' || doc.kind === 'mcp') { if (!doc.command) e.push(`$.command: required for kind ${doc.kind}`); }
  if (doc.kind === 'http') {
    if (!doc.endpoint) e.push('$.endpoint: required for kind http');
    else {
      let host = '';
      try { host = new URL(doc.endpoint.baseUrl).hostname; } catch { e.push('$.endpoint.baseUrl: not a URL'); }
      if (host && !LOOPBACK.has(host) && !allowRemoteHttp) e.push(`$.endpoint.baseUrl: host "${host}" is not loopback (needs policy allowRemoteHttp)`);
    }
  }
  if (doc.kind === 'inproc' && !doc.module) e.push('$.module: required for kind inproc');
  for (const k of Object.keys(doc.exitCodes ?? {})) if (!EXIT_KEY.test(k)) e.push(`$.exitCodes.${k}: key must be "exit:<n>" or "code:<native code>"`);
  const names = new Set();
  for (const c of doc.capabilities) if (names.has(c.name)) e.push(`capability "${c.name}": duplicate name`); else names.add(c.name);
  for (const [i, c] of doc.capabilities.entries()) {
    const at = `$.capabilities[${i}](${c.name})`;
    const props = propNames(c.inputSchema);
    if (c.inputSchema?.type !== 'object') e.push(`${at}.inputSchema: must have type "object"`);
    for (const [pn, ps] of Object.entries(c.inputSchema?.properties ?? {})) {
      if (ps['x-path'] !== undefined && !['file', 'dir'].includes(ps['x-path']) && !(ps.type === 'array' && ps.items?.['x-path'])) e.push(`${at}.inputSchema.${pn}.x-path: must be "file" or "dir"`);
    }
    for (const m of Object.keys(c.riskByMode ?? {})) if (!MODES.includes(m)) e.push(`${at}.riskByMode.${m}: unknown mode`);
    const usesModeMap = c.argv.some((el) => el && typeof el === 'object' && el.modeMap);
    if (usesModeMap && !c.modes) e.push(`${at}: argv uses modeMap so "modes" must be declared`);
    for (const el of c.argv) {
      if (typeof el === 'string') continue;
      const keys = ARGV_KEYS.filter((k) => el[k] !== undefined);
      if (keys.length !== 1) { e.push(`${at}.argv: element must have exactly one of ${ARGV_KEYS.join('|')}: ${JSON.stringify(el)}`); continue; }
      const ref = el.pos ?? (el.flag !== undefined || el.switch !== undefined ? el.from : undefined) ?? (typeof el.json === 'string' ? el.json : undefined);
      if (ref !== undefined && !props.includes(ref)) e.push(`${at}.argv: references unknown input "${ref}"`);
      if (el.flag !== undefined && !/^--?[A-Za-z][\w-]*$/.test(el.flag)) e.push(`${at}.argv: bad flag "${el.flag}"`);
      if (el.switch !== undefined && !/^--?[A-Za-z][\w-]*$/.test(el.switch)) e.push(`${at}.argv: bad switch "${el.switch}"`);
      if (el.modeMap) for (const [m, a] of Object.entries(el.modeMap)) { if (!MODES.includes(m)) e.push(`${at}.argv.modeMap.${m}: unknown mode`); if (!Array.isArray(a) || !a.every((x) => typeof x === 'string')) e.push(`${at}.argv.modeMap.${m}: must be string[]`); if (c.modes && !c.modes.includes(m)) e.push(`${at}.argv.modeMap.${m}: mode not in "modes"`); }
    }
    if (c.cost) {
      const { cost } = c;
      if (cost.model === 'fixed' && cost.fixedUsd === undefined) e.push(`${at}.cost: model "fixed" needs fixedUsd`);
      if (cost.model === 'estimated' && !cost.estimator) e.push(`${at}.cost: model "estimated" needs estimator`);
      if (cost.estimator) {
        const est = doc.capabilities.find((x) => x.name === cost.estimator.capability);
        if (!est) e.push(`${at}.cost.estimator: capability "${cost.estimator.capability}" not in this service`);
        else {
          if (est.risk !== 'read') e.push(`${at}.cost.estimator: estimator must be a read capability`);
          for (const [dst, src] of Object.entries(cost.estimator.input ?? {})) {
            if (!propNames(est.inputSchema).includes(dst)) e.push(`${at}.cost.estimator.input: "${dst}" not an input of ${est.name}`);
            if (!props.includes(src)) e.push(`${at}.cost.estimator.input: "${src}" not an input of ${c.name}`);
          }
        }
      }
      if (cost.nativeCapInput && c.inputSchema?.properties?.[cost.nativeCapInput]?.type !== 'number') e.push(`${at}.cost.nativeCapInput: "${cost.nativeCapInput}" must be a number input`);
      if (cost.model !== 'none' && !c.modes) e.push(`${at}.cost: billable capabilities must declare "modes"`);
    }
  }
  if (doc.sync) {
    const lc = doc.capabilities.find((c) => c.name === doc.sync.capability);
    if (!lc) e.push(`$.sync.capability: "${doc.sync.capability}" is not a capability of this service`);
    else if (lc.risk !== 'read') e.push('$.sync.capability: the listing capability must be a read capability');
    for (const el of doc.sync.argv ?? []) if (typeof el !== 'string' && !(el?.jsonInput === true && Object.keys(el).length === 1)) e.push(`$.sync.argv: only strings and {"jsonInput":true} are allowed (inputs of a new capability are unknown): ${JSON.stringify(el)}`);
  }
  return e;
}

/** Resolve a concept the user typed ("parry", "deflect", "action.defense", "gm:action.defense.parry") to a CURIE. */
export const normaliseConcept = (c) => { const r = concepts().resolve(c); return r.curie ?? (String(c).includes(':') ? String(c) : `gm:${c}`); };

/** Resolve the program + fixed args for a service: env override, then candidates in order. */
export function resolveCommand(service, { env = process.env, root = GW_ROOT, exists = existsSync, onPath = findOnPath } = {}) {
  const sub = (s) => s.replaceAll('{root}', root);
  const cmd = service.command;
  if (!cmd) return null;
  const raw = cmd.env ? env[cmd.env] : undefined;
  if (raw && raw.trim()) {
    try { const a = JSON.parse(raw); if (Array.isArray(a) && a.length && a.every((x) => typeof x === 'string')) return { argv: a, source: `env:${cmd.env}` }; } catch { /* whitespace-separated */ }
    return { argv: raw.trim().split(/\s+/), source: `env:${cmd.env}` };
  }
  for (const [i, c] of cmd.candidates.entries()) {
    if (c.when?.exists && !exists(resolve(root, sub(c.when.exists)))) continue;
    if (c.when?.onPath && !onPath(c.when.onPath, env.PATH)) continue;
    return { argv: c.argv.map(sub), source: `candidate:${c.label ?? i}` };
  }
  return null;
}

export function findOnPath(name, pathVar = process.env.PATH ?? '') {
  if (!name || name.includes('/') || name.includes('\\')) return null;
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    try { if (statSync(p).isFile()) { accessSync(p, constants.X_OK); return p; } } catch { /* next */ }
  }
  return null;
}

/**
 * loadRegistry({dirs:[{path,trust}], allowProject, allowRemoteHttp}) -> registry
 * trust: "builtin" | "user" (operator-controlled) | "project" (lives in a game repo: loaded only if allowProject).
 */
export function loadRegistry({ dirs = [{ path: join(GW_ROOT, 'services'), trust: 'builtin' }], allowProject = false, allowRemoteHttp = false } = {}) {
  const services = new Map(), errors = [], skipped = [];
  for (const d of dirs) {
    if (!existsSync(d.path)) continue;
    for (const f of readdirSync(d.path).filter((n) => n.endsWith('.service.json')).sort()) {
      const file = join(d.path, f);
      if (d.trust === 'project' && !allowProject) { skipped.push({ file: f, reason: 'project descriptors are untrusted (set GW_TRUST_PROJECT_DESCRIPTORS=1 or --trust-project)' }); continue; }
      let doc;
      try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { errors.push({ file: f, problems: [`invalid JSON: ${err.message}`] }); continue; }
      const problems = validateDescriptor(doc, { allowRemoteHttp });
      if (f !== `${doc.id}.service.json` && !problems.length) problems.push(`file name must be "${doc.id}.service.json"`);
      if (!problems.length && services.has(doc.id)) problems.push(`duplicate service id "${doc.id}" (already loaded from ${services.get(doc.id).source.file})`);
      if (problems.length) { errors.push({ file: f, problems }); continue; }
      services.set(doc.id, { ...doc, source: { file: f, dir: d.path, trust: d.trust } });
    }
  }
  // logical names must not shadow a service id
  for (const s of services.values()) for (const c of s.capabilities) for (const l of c.logical ?? []) if (services.has(l.split('.')[0])) errors.push({ file: s.source.file, problems: [`logical name "${l}" collides with service id "${l.split('.')[0]}"`] });
  const reg = {
    services, errors, skipped,
    get: (id) => services.get(id),
    list: () => [...services.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    /** concept index from capability `implements[]` tags: Map<"gm:parry", [{service, capability, availability}]> */
    concepts() {
      const m = new Map();
      for (const s of reg.list()) for (const c of s.capabilities) for (const k of c.implements ?? []) {
        if (!m.has(k)) m.set(k, []);
        m.get(k).push({ service: s.id, capability: c.name, availability: c.availability ?? 'available', risk: c.risk });
      }
      return new Map([...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    },
    /** providers of a concept; {expand:true} also includes providers of every narrower concept (children in the gm taxonomy) */
    byConcept(concept, { expand = false } = {}) {
      const r = concepts().resolve(concept);
      const curie = r.curie ?? normaliseConcept(concept);
      const idx = reg.concepts();
      const keys = expand ? [curie, ...(r.descendants ?? [])] : [curie];
      return keys.flatMap((k) => (idx.get(k) ?? []).map((p) => (k === curie ? p : { ...p, via: k })));
    },
    capability: (id, name) => services.get(id)?.capabilities.find((c) => c.name === name),
    /** name = "<service>.<capability>" or a logical name. -> {service, capability, via} | {error: envelope} */
    resolve(name, { routes = {} } = {}) {
      if (typeof name !== 'string' || !name.includes('.')) return { error: fail('BAD_INPUT', `"${name}" is not <service>.<capability> or a logical name`) };
      const dot = name.indexOf('.');
      const sid = name.slice(0, dot), cname = name.slice(dot + 1);
      const svc = services.get(sid);
      if (svc) {
        const cap = svc.capabilities.find((c) => c.name === cname);
        if (!cap) return { error: fail('UNKNOWN_CAPABILITY', `service "${sid}" has no capability "${cname}"`, { available: svc.capabilities.map((c) => c.name) }, [`gw describe ${sid}`]) };
        return { service: svc, capability: cap, via: 'direct' };
      }
      const providers = [];
      for (const s of reg.list()) for (const c of s.capabilities) if (c.logical?.includes(name)) providers.push({ service: s, capability: c });
      if (providers.length === 1) return { ...providers[0], via: 'logical' };
      if (providers.length > 1) {
        const pref = routes[name] ?? [];
        for (const id of pref) { const hit = providers.find((p) => p.service.id === id); if (hit) return { ...hit, via: 'route' }; }
        const sorted = [...providers].sort((a, b) => (b.service.priority ?? 0) - (a.service.priority ?? 0) || (a.service.id < b.service.id ? -1 : 1));
        if ((sorted[0].service.priority ?? 0) > (sorted[1].service.priority ?? 0)) return { ...sorted[0], via: 'priority' };
        return { error: fail('AMBIGUOUS_ROUTE', `logical name "${name}" has ${providers.length} providers and no route or priority picks one`, { providers: providers.map((p) => `${p.service.id}.${p.capability.name}`) }, [`add routes["${name}"] to gw.policy.json`]) };
      }
      const known = reg.list().map((s) => s.id);
      return { error: fail('UNKNOWN_SERVICE', `no service or logical capability "${name}"`, { services: known }, ['gw services']) };
    },
  };
  return reg;
}

/** Default directories: builtin + $GW_SERVICES_DIR (user) + <cwd>/.gw/services (project, untrusted). */
export function defaultDirs({ env = process.env, cwd = process.cwd() } = {}) {
  const dirs = [{ path: join(GW_ROOT, 'services'), trust: 'builtin' }];
  for (const p of (env.GW_SERVICES_DIR ?? '').split(delimiter).filter(Boolean)) dirs.push({ path: resolve(p), trust: 'user' });
  dirs.push({ path: join(cwd, '.gw', 'services'), trust: 'project' });
  return dirs;
}
