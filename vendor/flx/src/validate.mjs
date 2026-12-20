// FLX validation: JSON-Schema-subset checks (schemas/*.json) + semantic checks.
// Public API (stable; vendored by gateway and foreman):
//   validateSchema(schema, value, path) -> string[]      (alias: validate; drop-in for game-factory factory-core/schema.mjs)
//   loadSchemas() -> { [kind]: schema }
//   validateDocument(doc, opts) -> { ok, kind, issues }  issue = { severity, code, path, message, line? }
//   validateVocabPack, validateFactory, validateEvents, validateRecords, validateState
//   checkTransition(from, to), STATES, TRANSITIONS
import { validateSchema, validate, loadSchemas } from './schema.mjs';
import { STATES, TRANSITIONS, checkTransition, RUN_FINAL } from './states.mjs';
import { bundledRegistry, buildRegistry, loadBundledPacks, splitCurie, CURIE_RE } from './vocab.mjs';
import { satisfies } from './semver.mjs';
import { isUlid, decodeTime, parseT } from './ulid.mjs';
import { orderEvents } from './project.mjs';

export { validateSchema, validate, loadSchemas, STATES, TRANSITIONS, checkTransition };

const err = (code, path, message, extra = {}) => ({ severity: 'error', code, path, message, ...extra });
const warn = (code, path, message, extra = {}) => ({ severity: 'warning', code, path, message, ...extra });
const finish = (kind, issues) => ({ ok: !issues.some((i) => i.severity === 'error'), kind, issues });

let _registry = null;
const defaultRegistry = () => (_registry ||= bundledRegistry());

function schemaIssues(kind, doc) {
  const schema = loadSchemas()[kind];
  if (!schema) return [err('UNKNOWN_KIND', '$', `no schema for kind "${kind}"`)];
  return validateSchema(schema, doc).map((m) => {
    const i = m.indexOf(': ');
    return err('SCHEMA', m.slice(0, i), m.slice(i + 2));
  });
}

/** Every CURIE-typed field gets prefix + term + role checks. `want` collects used prefixes. */
function checkCurie(issues, registry, path, curie, role, used, declared) {
  const sp = splitCurie(curie);
  if (!sp) return;
  used?.add(sp.prefix);
  if (!registry.hasPrefix(sp.prefix)) {
    issues.push(err('UNKNOWN_PREFIX', path, `prefix "${sp.prefix}" (in ${curie}) is not registered by any loaded vocab pack`));
    return;
  }
  if (declared && registry.isLoadedPrefix(sp.prefix) && !declared.has(sp.prefix)) issues.push(err('UNDECLARED_PREFIX', path, `prefix "${sp.prefix}" is used but not pinned in factory.vocab`));
  if (registry.isLoadedPrefix(sp.prefix)) {
    if (!registry.resolve(curie)) issues.push(err('UNKNOWN_TERM', path, `"${curie}" is not defined by the "${sp.prefix}" pack`));
    else if (role && !registry.roleOk(curie, role)) issues.push(err('BAD_TYPE', path, `"${curie}" is not a valid ${role} type`));
  }
}

/** Reference grammar for refs/links/evidence (SPEC/02 "Refs"). */
export function refOk(ref, registry) {
  if (/^(event|record):[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(ref)) return true;
  if (isUlid(ref)) return true;
  if (/^(artifact|station|line|run):[a-z][a-z0-9_.-]{0,127}$/.test(ref)) return true;
  if (/^(file|git|plane):\S+$/.test(ref)) return true;
  if (/^https?:\/\/\S+$/.test(ref)) return true;
  const sp = splitCurie(ref);
  return !!(sp && registry.hasPrefix(sp.prefix));
}

export function splitPortRef(ref) {
  const i = ref.lastIndexOf('.');
  return i < 0 ? null : { station: ref.slice(0, i), port: ref.slice(i + 1) };
}

// ------------------------------------------------------------------ vocab
export function validateVocabPack(pack, { registry } = {}) {
  const issues = schemaIssues('flx.vocab', pack);
  if (issues.length) return finish('flx.vocab', issues);
  const others = loadBundledPacks().filter((p) => p.id !== pack.id);
  const reg = buildRegistry([...others, pack]);
  for (const i of reg.issues) if (i.path.startsWith(`vocab[${pack.id}]`)) issues.push(i);
  // acyclic subClassOf / broader
  for (const c of pack.classes || []) {
    const self = `${pack.prefix}:${c.id.includes(':') ? c.id.split(':')[1] : c.id}`;
    const stack = [...(c.subClassOf || [])];
    const seen = new Set();
    while (stack.length) {
      const x = stack.pop();
      if (x === self) {
        issues.push(err('SUBCLASS_CYCLE', `class[${c.id}]`, `${self} is its own ancestor`));
        break;
      }
      if (seen.has(x)) continue;
      seen.add(x);
      stack.push(...(reg.resolve(x)?.def?.subClassOf || []));
    }
    if (!c.subClassOf?.length && c.tier !== 'bfo') issues.push(warn('NO_PARENT', `class[${c.id}]`, `class ${self} has no subClassOf`));
  }
  void registry;
  return finish('flx.vocab', issues);
}

// ------------------------------------------------------------------ factory
export function validateFactory(f, { registry = defaultRegistry() } = {}) {
  const issues = schemaIssues('flx.factory', f);
  if (issues.length) return finish('flx.factory', issues);

  const declared = new Map();
  for (const [i, v] of f.vocab.entries()) {
    if (declared.has(v.prefix)) issues.push(err('DUPLICATE_ID', `$.vocab[${i}]`, `vocab prefix "${v.prefix}" pinned twice`));
    declared.set(v.prefix, v.version);
    const pack = registry.packs.get(v.prefix);
    if (!pack) issues.push(err('UNKNOWN_PREFIX', `$.vocab[${i}].prefix`, `no loaded vocab pack registers prefix "${v.prefix}"`));
    else if (!satisfies(pack.version, `^${v.version}`)) issues.push(warn('VOCAB_VERSION', `$.vocab[${i}].version`, `pinned ${v.prefix}@${v.version}, loaded pack is ${pack.version}`));
  }
  const decl = new Set(declared.keys());
  const used = new Set();

  const dup = (arr, path) => {
    const seen = new Set();
    for (const [i, x] of arr.entries()) {
      if (seen.has(x.id)) issues.push(err('DUPLICATE_ID', `${path}[${i}].id`, `duplicate id "${x.id}"`));
      seen.add(x.id);
    }
  };
  dup(f.lines, '$.lines');
  dup(f.stations, '$.stations');
  dup(f.edges || [], '$.edges');
  dup(f.artifacts || [], '$.artifacts');

  const lineIds = new Set(f.lines.map((l) => l.id));
  for (const [i, l] of f.lines.entries()) checkCurie(issues, registry, `$.lines[${i}].type`, l.type, 'line', used, decl);

  const stationById = new Map();
  for (const [i, s] of f.stations.entries()) {
    stationById.set(s.id, s);
    if (!lineIds.has(s.line)) issues.push(err('UNKNOWN_LINE', `$.stations[${i}].line`, `station "${s.id}" refers to unknown line "${s.line}"`));
    checkCurie(issues, registry, `$.stations[${i}].type`, s.type, 'station', used, decl);
    for (const dir of ['in', 'out']) {
      const seen = new Set();
      for (const [j, p] of (s.ports?.[dir] || []).entries()) {
        const path = `$.stations[${i}].ports.${dir}[${j}]`;
        if (p.id === 'start' || p.id === 'done') issues.push(err('RESERVED_PORT', `${path}.id`, `port id "${p.id}" is reserved for the implicit control ports`));
        if (seen.has(p.id)) issues.push(err('DUPLICATE_ID', `${path}.id`, `duplicate ${dir} port "${p.id}" on station "${s.id}"`));
        seen.add(p.id);
        if (p.type) checkCurie(issues, registry, `${path}.type`, p.type, 'artifact', used, decl);
      }
    }
  }

  const portOf = (station, dir, port) => {
    if (dir === 'out' && port === 'done') return { id: 'done', implicit: true };
    if (dir === 'in' && port === 'start') return { id: 'start', implicit: true };
    return (station.ports?.[dir] || []).find((p) => p.id === port);
  };

  const adj = new Map();
  for (const [i, e] of (f.edges || []).entries()) {
    const path = `$.edges[${i}]`;
    checkCurie(issues, registry, `${path}.type`, e.type, 'edge', used, decl);
    const ends = {};
    for (const [key, dir] of [['from', 'out'], ['to', 'in']]) {
      const pr = splitPortRef(e[key]);
      const st = pr && stationById.get(pr.station);
      if (!st) {
        issues.push(err('DANGLING_EDGE', `${path}.${key}`, `edge "${e.id}" ${key} refers to unknown station "${pr?.station ?? e[key]}"`));
        continue;
      }
      const p = portOf(st, dir, pr.port);
      if (!p) issues.push(err('UNKNOWN_PORT', `${path}.${key}`, `station "${st.id}" has no ${dir} port "${pr.port}"`));
      ends[key] = { st, p };
    }
    if (ends.from && ends.to) {
      if (ends.from.st.id === ends.to.st.id) issues.push(err('SELF_LOOP', path, `edge "${e.id}" connects station "${ends.from.st.id}" to itself`));
      if (e.type === 'flx:dataflow' && ends.from.p && ends.to.p) {
        if (ends.from.p.implicit || ends.to.p.implicit) issues.push(err('BAD_DATAFLOW', path, `dataflow edge "${e.id}" must connect declared data ports, not the implicit start/done ports`));
        else if (ends.from.p.type && ends.to.p.type && !registry.isA(ends.from.p.type, ends.to.p.type)) issues.push(warn('PORT_TYPE_MISMATCH', path, `${ends.from.p.type} -> ${ends.to.p.type} on edge "${e.id}"`));
      }
      if (e.type !== 'flx:feeds') {
        if (!adj.has(ends.from.st.id)) adj.set(ends.from.st.id, []);
        adj.get(ends.from.st.id).push(ends.to.st.id);
      }
    }
  }

  // cycle detection over scheduling edges (dataflow + dependsOn)
  const color = new Map();
  let cyc = null;
  const dfs = (n, stack) => {
    color.set(n, 1);
    for (const m of adj.get(n) || []) {
      if (cyc) return;
      if (color.get(m) === 1) {
        cyc = [...stack, n, m].slice([...stack, n, m].indexOf(m));
        return;
      }
      if (!color.get(m)) dfs(m, [...stack, n]);
    }
    color.set(n, 2);
  };
  for (const n of stationById.keys()) if (!color.get(n) && !cyc) dfs(n, []);
  if (cyc) issues.push(err('CYCLE', '$.edges', `scheduling edges form a cycle: ${cyc.join(' -> ')}`));

  for (const [i, a] of (f.artifacts || []).entries()) {
    const path = `$.artifacts[${i}]`;
    checkCurie(issues, registry, `${path}.type`, a.type, 'artifact', used, decl);
    const pr = splitPortRef(a.producedBy);
    const stationId = stationById.has(a.producedBy) ? a.producedBy : pr?.station;
    if (!stationById.has(stationId)) issues.push(err('DANGLING_EDGE', `${path}.producedBy`, `artifact "${a.id}" producedBy unknown station "${a.producedBy}"`));
    else if (stationById.has(a.producedBy) === false && pr && !portOf(stationById.get(stationId), 'out', pr.port)) issues.push(err('UNKNOWN_PORT', `${path}.producedBy`, `station "${stationId}" has no out port "${pr.port}"`));
  }
  void used;
  return finish('flx.factory', issues);
}

// ------------------------------------------------------------------ events
const REQUIRED_BY_TYPE = {
  'flx:station.state': ['station', 'state'],
  'flx:station.progress': ['station', 'pct'],
  'flx:run.started': ['run'],
  'flx:run.finished': ['run', 'state'],
  'flx:cost.incurred': ['cost'],
};

/** Validates one event (schema + per-event semantics). Cross-event checks are in validateEvents. */
export function validateEvent(ev, { registry = defaultRegistry(), factory = null, game = null } = {}) {
  const issues = schemaIssues('flx.event', ev);
  if (issues.length) return issues;
  checkCurie(issues, registry, '$.type', ev.type, 'event');
  for (const k of REQUIRED_BY_TYPE[ev.type] || []) if (ev[k] === undefined) issues.push(err('MISSING_FIELD', `$.${k}`, `${ev.type} requires "${k}"`));
  if (ev.type === 'flx:run.finished' && ev.state && !RUN_FINAL.includes(ev.state)) issues.push(err('BAD_RUN_STATE', '$.state', 'run.finished state must be succeeded, failed or cancelled'));
  if (ev.type === 'flx:note' && ev.state) issues.push(err('NOTE_WITH_STATE', '$.state', 'a note never changes state; use flx:station.state'));
  if (ev.type === 'flx:check.reported') {
    if (typeof ev.data?.name !== 'string') issues.push(err('MISSING_FIELD', '$.data.name', 'check.reported requires data.name'));
    if (!['pass', 'fail', 'running', 'skip'].includes(ev.data?.status)) issues.push(err('MISSING_FIELD', '$.data.status', 'check.reported requires data.status pass|fail|running|skip'));
  }
  if (ev.type === 'flx:artifact.produced' && typeof ev.data?.artifact !== 'string') issues.push(err('MISSING_FIELD', '$.data.artifact', 'artifact.produced requires data.artifact'));
  if (ev.state && ev.type.startsWith('flx:') && !['flx:station.state', 'flx:station.progress', 'flx:run.finished', 'flx:note'].includes(ev.type))
    issues.push(warn('STATE_IGNORED', '$.state', `state is ignored for ${ev.type}`));
  if (ev.type.startsWith('gm:') && ev.data) {
    for (const k of ['ability', 'actor', 'target']) if (ev.data[k] !== undefined && typeof ev.data[k] !== 'string') issues.push(err('BAD_TELEMETRY', `$.data.${k}`, `gm event data.${k} must be a string`));
    if (ev.data.amount !== undefined && typeof ev.data.amount !== 'number') issues.push(err('BAD_TELEMETRY', '$.data.amount', 'gm event data.amount must be a number'));
    if (game && typeof ev.data.ability === 'string' && !game.abilities.some((a) => a.id === ev.data.ability)) issues.push(err('DANGLING_ABILITY', '$.data.ability', `ability "${ev.data.ability}" is not in game "${game.id}"`));
  }
  const ms = parseT(ev.t);
  if (Number.isNaN(ms)) issues.push(err('BAD_TIME', '$.t', 'not a valid UTC timestamp'));
  else if (Math.abs(decodeTime(ev.id) - ms) > 24 * 3600 * 1000) issues.push(warn('ULID_TIME_MISMATCH', '$.id', 'ULID time differs from t by more than 24h'));
  for (const [i, r] of (ev.refs || []).entries()) if (!refOk(r, registry)) issues.push(err('BAD_REF', `$.refs[${i}]`, `"${r}" is not a valid ref`));
  if (factory) {
    if (ev.factory !== factory.id) issues.push(err('FACTORY_MISMATCH', '$.factory', `event factory "${ev.factory}" != "${factory.id}"`));
    const st = ev.station && factory.stations.find((s) => s.id === ev.station);
    if (ev.station && !st) issues.push(err('UNKNOWN_STATION', '$.station', `station "${ev.station}" is not in factory "${factory.id}"`));
    if (st && ev.line && ev.line !== st.line) issues.push(err('LINE_MISMATCH', '$.line', `station "${st.id}" is on line "${st.line}", event says "${ev.line}"`));
    if (ev.line && !factory.lines.some((l) => l.id === ev.line)) issues.push(err('UNKNOWN_LINE', '$.line', `unknown line "${ev.line}"`));
  }
  return issues;
}

/**
 * Validates an event set: entries are docs or {writer, line, doc}. Adds duplicate/conflict, time order and
 * illegal-transition checks over the deterministic merge order.
 */
export function validateEvents(entries, opts = {}) {
  const { lenientTransitions = false } = opts;
  const issues = [];
  const norm = entries.map((e, i) => (e && e.doc ? e : { writer: '', line: i + 1, doc: e }));
  const ids = new Map();
  for (const e of norm) {
    const loc = { line: e.line, ...(e.writer ? { writer: e.writer } : {}) };
    const ev = validateEvent(e.doc, opts).map((i) => ({ ...i, ...loc }));
    issues.push(...ev);
    if (ev.some((i) => i.severity === 'error' && i.code === 'SCHEMA')) continue;
    if (ids.has(e.doc.id)) {
      const same = JSON.stringify(ids.get(e.doc.id).doc) === JSON.stringify(e.doc);
      issues.push(same ? warn('DUPLICATE_EVENT', '$.id', `event ${e.doc.id} duplicated (identical; ignored)`, loc) : err('ID_CONFLICT', '$.id', `event id ${e.doc.id} reused with different content`, loc));
    } else ids.set(e.doc.id, e);
  }
  const valid = [...ids.values()];
  const { ordered, anomalies } = orderEvents(valid);
  for (const a of anomalies) if (a.code === 'writer_clock_regression') issues.push(warn('WRITER_CLOCK_REGRESSION', '$.t', a.message, { eventId: a.eventId }));
  const cur = new Map();
  for (const { doc } of ordered) {
    if (!doc.station) continue;
    const to = doc.type === 'flx:station.state' ? doc.state : doc.type === 'flx:station.progress' ? doc.state ?? 'running' : null;
    if (!to) continue;
    const from = cur.get(doc.station) ?? null;
    if (!checkTransition(from, to)) issues.push((lenientTransitions ? warn : err)('ILLEGAL_TRANSITION', '$.state', `station "${doc.station}": ${from} -> ${to} is not allowed`, { eventId: doc.id }));
    cur.set(doc.station, to);
  }
  return finish('flx.event', issues);
}

// ------------------------------------------------------------------ records
export function validateRecord(r, { registry = defaultRegistry(), factory = null } = {}) {
  const issues = schemaIssues('flx.record', r);
  if (issues.length) return issues;
  checkCurie(issues, registry, '$.type', r.type, 'record');
  for (const [i, t] of (r.tags || []).entries()) checkCurie(issues, registry, `$.tags[${i}]`, t, 'tag');
  for (const [i, l] of (r.links || []).entries()) if (!refOk(l.ref, registry)) issues.push(err('BAD_REF', `$.links[${i}].ref`, `"${l.ref}" is not a valid ref`));
  for (const [i, x] of (r.evidence || []).entries()) if (!refOk(x, registry)) issues.push(err('BAD_REF', `$.evidence[${i}]`, `"${x}" is not a valid ref`));
  if (Number.isNaN(parseT(r.t))) issues.push(err('BAD_TIME', '$.t', 'not a valid UTC timestamp'));
  if (factory) {
    if (r.factory && r.factory !== factory.id) issues.push(err('FACTORY_MISMATCH', '$.factory', `record factory "${r.factory}" != "${factory.id}"`));
    if (r.scope?.line && !factory.lines.some((l) => l.id === r.scope.line)) issues.push(err('UNKNOWN_LINE', '$.scope.line', `unknown line "${r.scope.line}"`));
    if (r.scope?.station && !factory.stations.some((s) => s.id === r.scope.station)) issues.push(err('UNKNOWN_STATION', '$.scope.station', `unknown station "${r.scope.station}"`));
  }
  return issues;
}

export function validateRecords(entries, opts = {}) {
  const issues = [];
  const norm = entries.map((e, i) => (e && e.doc ? e : { writer: '', line: i + 1, doc: e }));
  const ids = new Map();
  for (const e of norm) {
    const loc = { line: e.line, ...(e.writer ? { writer: e.writer } : {}) };
    issues.push(...validateRecord(e.doc, opts).map((i) => ({ ...i, ...loc })));
    if (ids.has(e.doc?.id)) issues.push(err('DUPLICATE_ID', '$.id', `record id ${e.doc.id} appears twice`, loc));
    else ids.set(e.doc?.id, e);
  }
  for (const e of norm) {
    for (const [i, l] of (e.doc?.links || []).entries()) {
      if (l.rel !== 'supersedes') continue;
      const m = /^(?:record:)?([0-7][0-9A-HJKMNP-TV-Z]{25})$/.exec(l.ref);
      if (!m) issues.push(err('BAD_REF', `$.links[${i}].ref`, 'supersedes must reference a record (record:<ULID>)', { line: e.line }));
      else if (!ids.has(m[1])) issues.push(warn('SUPERSEDES_UNKNOWN', `$.links[${i}].ref`, `superseded record ${m[1]} is not in this set`, { line: e.line }));
      else if (m[1] === e.doc.id) issues.push(err('SUPERSEDES_SELF', `$.links[${i}].ref`, 'a record cannot supersede itself', { line: e.line }));
    }
  }
  return finish('flx.record', issues);
}

export function validateState(s) {
  const issues = schemaIssues('flx.state', s);
  return finish('flx.state', issues);
}


// ------------------------------------------------------------------ game
export const MECHANIC_STATUSES = ['idea', 'designed', 'implemented', 'tested', 'tuned', 'cut'];
const NEEDS_IMPL = ['implemented', 'tested', 'tuned'];
const NEEDS_TESTS = ['tested', 'tuned'];

export function validateGame(g, { registry = defaultRegistry() } = {}) {
  const issues = schemaIssues('flx.game', g);
  if (issues.length) return finish('flx.game', issues);
  const decl = new Set();
  for (const [i, v] of g.vocab.entries()) {
    decl.add(v.prefix);
    const pack = registry.packs.get(v.prefix);
    if (!pack) issues.push(err('UNKNOWN_PREFIX', `$.vocab[${i}].prefix`, `no loaded vocab pack registers prefix "${v.prefix}"`));
    else if (!satisfies(pack.version, `^${v.version}`)) issues.push(warn('VOCAB_VERSION', `$.vocab[${i}].version`, `pinned ${v.prefix}@${v.version}, loaded pack is ${pack.version}`));
  }
  const dup = (arr, path) => {
    const seen = new Set();
    for (const [i, x] of (arr || []).entries()) {
      if (seen.has(x.id)) issues.push(err('DUPLICATE_ID', `${path}[${i}].id`, `duplicate id "${x.id}"`));
      seen.add(x.id);
    }
  };
  for (const k of ['modes', 'levels', 'entities', 'abilities', 'rules', 'objectives']) dup(g[k], `$.${k}`);
  const abilityIds = new Set(g.abilities.map((a) => a.id));
  const modeIds = new Set((g.modes || []).map((m) => m.id));
  const impl = (list, path) => {
    for (const [j, x] of (list || []).entries()) checkCurie(issues, registry, `${path}[${j}].module`, x.module, 'module', null, decl);
  };

  for (const [i, c] of (g.genre || []).entries()) checkCurie(issues, registry, `$.genre[${i}]`, c, 'genre', null, decl);
  for (const [i, e] of g.entities.entries()) {
    const path = `$.entities[${i}]`;
    checkCurie(issues, registry, `${path}.type`, e.type, 'entity', null, decl);
    for (const key of Object.keys(e.resources || {})) checkCurie(issues, registry, `${path}.resources.${key}`, key, 'resource', null, decl);
    for (const [j, a] of (e.abilities || []).entries()) if (!abilityIds.has(a)) issues.push(err('DANGLING_ABILITY', `${path}.abilities[${j}]`, `entity "${e.id}" lists unknown ability "${a}"`));
  }
  const owned = new Set(g.entities.flatMap((e) => e.abilities || []));
  const byId = new Map(g.abilities.map((a) => [a.id, a]));
  for (const [i, a] of g.abilities.entries()) {
    const path = `$.abilities[${i}]`;
    checkCurie(issues, registry, `${path}.action`, a.action, 'action', null, decl);
    for (const [j, f] of (a.effects || []).entries()) {
      checkCurie(issues, registry, `${path}.effects[${j}].type`, f.type, 'effect', null, decl);
      if (f.damageType) checkCurie(issues, registry, `${path}.effects[${j}].damageType`, f.damageType, 'damage', null, decl);
      if (f.resource) checkCurie(issues, registry, `${path}.effects[${j}].resource`, f.resource, 'resource', null, decl);
    }
    for (const [j, c] of (a.counters || []).entries()) {
      if (c === a.id) issues.push(err('SELF_COUNTER', `${path}.counters[${j}]`, `ability "${a.id}" cannot counter itself`));
      else if (!abilityIds.has(c)) issues.push(err('DANGLING_COUNTER', `${path}.counters[${j}]`, `ability "${a.id}" is countered by unknown ability "${c}"`));
    }
    impl(a.implementedBy, `${path}.implementedBy`);
    if (NEEDS_IMPL.includes(a.status) && !(a.implementedBy || []).length) issues.push(err('STATUS_WITHOUT_IMPL', `${path}.status`, `ability "${a.id}" is "${a.status}" but has no implementedBy`));
    if (NEEDS_TESTS.includes(a.status) && !(a.tests || []).length) issues.push(err('STATUS_WITHOUT_TESTS', `${path}.status`, `ability "${a.id}" is "${a.status}" but lists no tests`));
    if (!owned.has(a.id)) issues.push(warn('ORPHAN_ABILITY', path, `ability "${a.id}" is not listed by any entity`));
  }
  void byId;
  for (const [i, r] of (g.rules || []).entries()) {
    impl(r.implementedBy, `$.rules[${i}].implementedBy`);
    if (NEEDS_IMPL.includes(r.status) && !(r.implementedBy || []).length) issues.push(err('STATUS_WITHOUT_IMPL', `$.rules[${i}].status`, `rule "${r.id}" is "${r.status}" but has no implementedBy`));
    if (NEEDS_TESTS.includes(r.status) && !(r.tests || []).length) issues.push(err('STATUS_WITHOUT_TESTS', `$.rules[${i}].status`, `rule "${r.id}" is "${r.status}" but lists no tests`));
  }
  for (const [i, o] of (g.objectives || []).entries()) {
    checkCurie(issues, registry, `$.objectives[${i}].kind`, o.kind, 'objective', null, decl);
    if (o.mode && !modeIds.has(o.mode)) issues.push(err('UNKNOWN_MODE', `$.objectives[${i}].mode`, `unknown mode "${o.mode}"`));
    if (NEEDS_TESTS.includes(o.status) && !(o.tests || []).length) issues.push(err('STATUS_WITHOUT_TESTS', `$.objectives[${i}].status`, `objective "${o.id}" is "${o.status}" but lists no tests`));
  }
  for (const [i, l] of (g.levels || []).entries()) if (l.mode && !modeIds.has(l.mode)) issues.push(err('UNKNOWN_MODE', `$.levels[${i}].mode`, `unknown mode "${l.mode}"`));
  return finish('flx.game', issues);
}

export function validateLock(l) {
  return finish('flx.lock', schemaIssues('flx.lock', l));
}

/** Dispatches on doc.kind. opts: { registry, factory, lenientTransitions } */
export function validateDocument(doc, opts = {}) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return finish(null, [err('SCHEMA', '$', 'document must be a JSON object')]);
  if (doc.flx !== 1) return finish(doc.kind ?? null, [err('FLX_VERSION', '$.flx', `unsupported or missing "flx" version (this validator reads flx/1), got ${JSON.stringify(doc.flx)}`)]);
  switch (doc.kind) {
    case 'flx.vocab': return validateVocabPack(doc, opts);
    case 'flx.factory': return validateFactory(doc, opts);
    case 'flx.event': return finish('flx.event', validateEvent(doc, opts));
    case 'flx.record': return finish('flx.record', validateRecord(doc, opts));
    case 'flx.state': return validateState(doc);
    case 'flx.game': return validateGame(doc, opts);
    case 'flx.lock': return validateLock(doc);
    default: return finish(doc.kind ?? null, [err('UNKNOWN_KIND', '$.kind', `unknown document kind ${JSON.stringify(doc.kind)}`)]);
  }
}

export { CURIE_RE };
