// Vocabulary registry: loads packs, checks pack-level semantics, resolves CURIEs and taxonomy roles.
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { satisfies } from './semver.mjs';

export const CANONICAL_STATES = ['planned', 'queued', 'blocked', 'running', 'succeeded', 'cached', 'skipped', 'failed', 'cancelled'];

/** Prefixes that name external ontologies and are always known (no pack needed). */
export const WELL_KNOWN_EXTERNAL = ['bfo', 'cco', 'skos', 'prov', 'rdf', 'rdfs', 'owl', 'xsd', 'dcterms'];
/** Prefixes used by `refs` grammar; a pack may not register these. */
export const REF_SCHEMES = ['event', 'record', 'artifact', 'station', 'line', 'run', 'file', 'git', 'plane', 'url', 'http', 'https', 'urn', 'mailto'];
export const RESERVED_PREFIXES = new Set([...WELL_KNOWN_EXTERNAL, ...REF_SCHEMES]);

export const CURIE_RE = /^([a-z][a-z0-9]{1,15}):([A-Za-z][A-Za-z0-9_.-]{0,127})$/;
export const splitCurie = (s) => {
  const m = typeof s === 'string' ? CURIE_RE.exec(s) : null;
  return m ? { prefix: m[1], local: m[2] } : null;
};

const VOCAB_DIR = new URL('../vocab/', import.meta.url);

export const sha256Text = (text) => createHash('sha256').update(text).digest('hex');

/** Reads vocab/*.vocab.json shipped with this library. Returns [{pack, sha256, file}]. */
export function loadBundledPackFiles() {
  return readdirSync(VOCAB_DIR)
    .filter((f) => f.endsWith('.vocab.json'))
    .sort()
    .map((f) => {
      const text = readFileSync(new URL(f, VOCAB_DIR), 'utf8');
      return { pack: JSON.parse(text), sha256: sha256Text(text), file: f };
    });
}

export const loadBundledPacks = () => loadBundledPackFiles().map((x) => x.pack);

const norm = (prefix, id) => (id.includes(':') ? id : `${prefix}:${id}`);

/**
 * Builds a registry from pack documents. `issues` holds pack-level semantic problems
 * (DUPLICATE_PREFIX, RESERVED_PREFIX, VOCAB_REDEFINITION, UNKNOWN_PREFIX, UNKNOWN_TERM, MISSING_EXTENDS,
 * STATE_MAPPING_CONFLICT, BAD_CANONICAL_STATE).
 */
export function buildRegistry(packs) {
  const issues = [];
  const add = (severity, code, path, message) => issues.push({ severity, code, path, message });
  const byPrefix = new Map();
  const terms = new Map(); // curie -> {kind, tier?, pack, def, scheme?}
  const external = new Map(WELL_KNOWN_EXTERNAL.map((p) => [p, null]));
  const schemes = new Map(); // curie of scheme -> {pack, def}
  const mappings = new Map(); // `${system}\0${native}` -> canonical

  for (const [i, pack] of packs.entries()) {
    const base = `vocab[${pack.id ?? i}]`;
    if (!pack || pack.kind !== 'flx.vocab' || typeof pack.prefix !== 'string') continue;
    if (RESERVED_PREFIXES.has(pack.prefix)) add('error', 'RESERVED_PREFIX', `${base}.prefix`, `prefix "${pack.prefix}" is reserved`);
    if (byPrefix.has(pack.prefix)) {
      add('error', 'DUPLICATE_PREFIX', `${base}.prefix`, `prefix "${pack.prefix}" is already registered by pack "${byPrefix.get(pack.prefix).id}"`);
      continue;
    }
    byPrefix.set(pack.prefix, pack);
  }

  for (const pack of packs) {
    if (!pack || byPrefix.get(pack.prefix) !== pack) continue;
    for (const e of pack.externalPrefixes || []) {
      if (byPrefix.has(e.prefix)) add('error', 'DUPLICATE_PREFIX', `vocab[${pack.id}].externalPrefixes`, `external prefix "${e.prefix}" collides with a pack prefix`);
      else external.set(e.prefix, e.iri);
    }
  }

  const define = (pack, kind, def, extra = {}) => {
    const curie = norm(pack.prefix, def.id);
    const sp = splitCurie(curie);
    if (!sp) return;
    if (sp.prefix !== pack.prefix) {
      add('error', 'VOCAB_REDEFINITION', `vocab[${pack.id}].${kind}[${def.id}]`, `pack "${pack.id}" (prefix ${pack.prefix}) may not define term "${def.id}" in prefix "${sp.prefix}"`);
      return;
    }
    if (terms.has(curie)) {
      add('error', 'VOCAB_REDEFINITION', `vocab[${pack.id}].${kind}[${def.id}]`, `term "${curie}" is defined more than once`);
      return;
    }
    terms.set(curie, { kind, def, pack: pack.id, prefix: pack.prefix, ...extra });
  };

  for (const pack of byPrefix.values()) {
    for (const c of pack.classes || []) define(pack, 'class', c, { tier: c.tier });
    for (const p of pack.properties || []) define(pack, 'property', p);
    for (const s of pack.schemes || []) {
      define(pack, 'scheme', s);
      schemes.set(norm(pack.prefix, s.id), { pack: pack.id, def: s });
      for (const c of s.concepts || []) define(pack, 'concept', c, { scheme: norm(pack.prefix, s.id) });
    }
    for (const m of pack.stateMappings || []) {
      const k = `${m.system}\0${m.native}`;
      if (mappings.has(k) && mappings.get(k).canonical !== m.canonical) {
        add('error', 'STATE_MAPPING_CONFLICT', `vocab[${pack.id}].stateMappings`, `mapping ${m.system}:${m.native} already maps to "${mappings.get(k).canonical}" (pack ${mappings.get(k).pack})`);
      } else mappings.set(k, { canonical: m.canonical, pack: pack.id });
      if (m.canonical !== 'none' && !CANONICAL_STATES.includes(m.canonical)) add('error', 'BAD_CANONICAL_STATE', `vocab[${pack.id}].stateMappings`, `"${m.canonical}" is not a canonical state`);
    }
  }

  const known = (curie) => {
    const sp = splitCurie(curie);
    if (!sp) return 'bad';
    if (terms.has(curie)) return 'term';
    if (byPrefix.has(sp.prefix)) return 'unknown-term';
    if (external.has(sp.prefix)) return 'external';
    return 'unknown-prefix';
  };
  const checkRef = (pack, path, curie) => {
    const k = known(curie);
    if (k === 'bad') add('error', 'BAD_CURIE', path, `"${curie}" is not a CURIE`);
    else if (k === 'unknown-prefix') add('error', 'UNKNOWN_PREFIX', path, `prefix of "${curie}" is not registered by any loaded pack`);
    else if (k === 'unknown-term') add('error', 'UNKNOWN_TERM', path, `"${curie}" is not defined by pack with that prefix`);
  };

  for (const pack of byPrefix.values()) {
    for (const x of pack.extends || []) {
      const dep = byPrefix.get(x.prefix);
      if (!dep) add('error', 'MISSING_EXTENDS', `vocab[${pack.id}].extends`, `pack "${pack.id}" extends prefix "${x.prefix}" which is not loaded`);
      else if (!satisfies(dep.version, x.range)) add('error', 'MISSING_EXTENDS', `vocab[${pack.id}].extends`, `pack "${x.prefix}" version ${dep.version} does not satisfy ${x.range}`);
    }
    for (const c of pack.classes || []) {
      for (const [i, s] of (c.subClassOf || []).entries()) checkRef(pack, `vocab[${pack.id}].classes[${c.id}].subClassOf[${i}]`, s);
      for (const [i, m] of (c.mappings || []).entries()) checkRef(pack, `vocab[${pack.id}].classes[${c.id}].mappings[${i}]`, m.term);
    }
    for (const p of pack.properties || []) {
      checkRef(pack, `vocab[${pack.id}].properties[${p.id}].domain`, p.domain);
      if (!/^xsd:/.test(p.range)) checkRef(pack, `vocab[${pack.id}].properties[${p.id}].range`, p.range);
    }
    for (const s of pack.schemes || []) {
      for (const c of s.concepts || []) {
        for (const [i, b] of (c.broader || []).entries()) checkRef(pack, `vocab[${pack.id}].schemes[${s.id}].${c.id}.broader[${i}]`, b);
        for (const [i, r] of (c.implementedBy || []).entries()) checkRef(pack, `vocab[${pack.id}].schemes[${s.id}].${c.id}.implementedBy[${i}]`, r.split('#')[0]);
      }
    }
  }

  const parents = (curie) => {
    const t = terms.get(curie);
    if (!t) return [];
    if (t.kind === 'class') return t.def.subClassOf || [];
    if (t.kind === 'concept') return t.def.broader || [];
    return [];
  };

  const registry = {
    issues,
    packs: byPrefix,
    terms,
    schemes,
    externalPrefixes: external,
    hasPrefix: (p) => byPrefix.has(p) || external.has(p),
    isLoadedPrefix: (p) => byPrefix.has(p),
    known,
    resolve: (curie) => terms.get(curie) || null,
    /** True if `curie` equals `ancestor` or reaches it via subClassOf/broader. */
    isA(curie, ancestor) {
      const seen = new Set();
      const stack = [curie];
      while (stack.length) {
        const c = stack.pop();
        if (c === ancestor) return true;
        if (seen.has(c)) continue;
        seen.add(c);
        stack.push(...parents(c));
      }
      return false;
    },
    /** True if curie is a concept in any scheme whose local id is `schemeLocal` (e.g. "EventType"). */
    inScheme(curie, schemeLocal) {
      const t = terms.get(curie);
      if (!t || t.kind !== 'concept') return false;
      return splitCurie(t.scheme).local === schemeLocal;
    },
    /** All concept CURIEs of every scheme named `schemeLocal`. */
    concepts(schemeLocal) {
      return [...terms].filter(([, t]) => t.kind === 'concept' && splitCurie(t.scheme).local === schemeLocal).map(([c]) => c);
    },
    /** Canonical state for a native state of `system`, or undefined. 'none' means "no state change". */
    stateFor(system, native) {
      return mappings.get(`${system}\0${native}`)?.canonical;
    },
    /** Role check shared by factory + event + record validation. */
    roleOk(curie, role) {
      switch (role) {
        case 'station': return registry.isA(curie, 'flx:Station') || registry.inScheme(curie, 'StationType');
        case 'line': return registry.inScheme(curie, 'LineType');
        case 'edge': return registry.inScheme(curie, 'EdgeType');
        case 'artifact': return registry.inScheme(curie, 'ArtifactType');
        case 'event': return registry.inScheme(curie, 'EventType') || registry.inScheme(curie, 'GameplayEventType');
        case 'record': return registry.isA(curie, 'flx:Record') && curie !== 'flx:Record';
        case 'tag': return terms.get(curie)?.kind === 'concept';
        case 'action': return registry.inScheme(curie, 'ActionType');
        case 'effect': return registry.inScheme(curie, 'EffectType');
        case 'damage': return registry.inScheme(curie, 'DamageType');
        case 'resource': return registry.inScheme(curie, 'ResourceType');
        case 'genre': return registry.inScheme(curie, 'Genre');
        case 'objective': return registry.inScheme(curie, 'ObjectiveKind');
        case 'module': return registry.inScheme(curie, 'PrimitiveModule');
        case 'entity': return registry.isA(curie, 'gm:Entity');
        default: return false;
      }
    },
  };
  return registry;
}

/** Registry over the bundled packs (flx, gf, gp, ab, aa, fm, gw). */
export const bundledRegistry = () => buildRegistry(loadBundledPacks());
