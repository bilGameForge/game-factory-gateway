// Zero-dep JSON Schema (2020-12) subset validator. Superset of game-factory's factory-core/schema.mjs:
// adds local $ref/$defs, patternProperties, oneOf, allOf, uniqueItems, minProperties, exclusive bounds.
// Returns string[] of "path: problem" (same shape as game-factory), empty when valid.
import { readFileSync, readdirSync } from 'node:fs';

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) =>
  t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t;

const reCache = new Map();
const re = (p) => {
  let r = reCache.get(p);
  if (!r) reCache.set(p, (r = new RegExp(p, 'u')));
  return r;
};

const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function resolveRef(root, ref) {
  if (!ref.startsWith('#/')) throw new Error(`unsupported $ref (only local '#/...' refs): ${ref}`);
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    node = node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    if (node === undefined) throw new Error(`unresolvable $ref: ${ref}`);
  }
  return node;
}

export function validateSchema(schema, value, path = '$') {
  const errs = [];
  const walk = (s, v, p) => {
    if (s === true || s === undefined || s === null || typeof s !== 'object') return;
    if (s.$ref) {
      walk(resolveRef(schema, s.$ref), v, p);
      return;
    }
    if (s.allOf) for (const a of s.allOf) walk(a, v, p);
    if (s.anyOf && !s.anyOf.some((a) => validateSub(a, v, p).length === 0)) {
      errs.push(`${p}: matches none of the allowed forms`);
      return;
    }
    if (s.oneOf) {
      const n = s.oneOf.filter((a) => validateSub(a, v, p).length === 0).length;
      if (n !== 1) {
        errs.push(`${p}: must match exactly one allowed form (matched ${n})`);
        return;
      }
    }
    if (s.type) {
      const ts = [].concat(s.type);
      if (!ts.some((t) => isType(v, t))) {
        errs.push(`${p}: expected ${ts.join('|')}, got ${typeOf(v)}`);
        return;
      }
    }
    if (s.enum && !s.enum.some((e) => deepEqual(e, v))) errs.push(`${p}: must be one of ${s.enum.join(', ')}`);
    if (s.const !== undefined && !deepEqual(v, s.const)) errs.push(`${p}: must equal ${JSON.stringify(s.const)}`);
    if (typeof v === 'string') {
      if (s.minLength !== undefined && [...v].length < s.minLength) errs.push(`${p}: shorter than ${s.minLength}`);
      if (s.maxLength !== undefined && [...v].length > s.maxLength) errs.push(`${p}: longer than ${s.maxLength}`);
      if (s.pattern && !re(s.pattern).test(v)) errs.push(`${p}: does not match ${s.pattern}`);
    }
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) errs.push(`${p}: below ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) errs.push(`${p}: above ${s.maximum}`);
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) errs.push(`${p}: must be above ${s.exclusiveMinimum}`);
      if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) errs.push(`${p}: must be below ${s.exclusiveMaximum}`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${p}: needs >= ${s.minItems} items`);
      if (s.maxItems !== undefined && v.length > s.maxItems) errs.push(`${p}: needs <= ${s.maxItems} items`);
      if (s.uniqueItems) {
        const seen = new Set();
        v.forEach((x, i) => {
          const k = JSON.stringify(x);
          if (seen.has(k)) errs.push(`${p}[${i}]: duplicate item`);
          seen.add(k);
        });
      }
      if (s.items) v.forEach((x, i) => walk(s.items, x, `${p}[${i}]`));
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const r of s.required || []) if (v[r] === undefined) errs.push(`${p}.${r}: required`);
      if (s.minProperties !== undefined && Object.keys(v).length < s.minProperties) errs.push(`${p}: needs >= ${s.minProperties} properties`);
      const props = s.properties || {};
      const pats = Object.entries(s.patternProperties || {});
      for (const [k, x] of Object.entries(v)) {
        let matched = false;
        if (Object.hasOwn(props, k)) {
          matched = true;
          walk(props[k], x, `${p}.${k}`);
        }
        for (const [pat, ps] of pats) {
          if (re(pat).test(k)) {
            matched = true;
            walk(ps, x, `${p}.${k}`);
          }
        }
        if (matched) continue;
        if (s.additionalProperties === false) errs.push(`${p}.${k}: unknown property`);
        else if (s.additionalProperties && typeof s.additionalProperties === 'object') walk(s.additionalProperties, x, `${p}.${k}`);
      }
    }
  };
  const validateSub = (s, v, p) => {
    const sub = validateSchema({ ...s, $defs: schema.$defs }, v, p);
    return sub;
  };
  walk(schema, value, path);
  return errs;
}

/** Drop-in alias matching game-factory's `validate(schema, value, path)` signature. */
export const validate = validateSchema;

const SCHEMA_DIR = new URL('../schemas/', import.meta.url);
let cache = null;

/** Loads every schemas/*.json keyed by document kind (e.g. "flx.event"). */
export function loadSchemas() {
  if (cache) return cache;
  cache = {};
  for (const f of readdirSync(SCHEMA_DIR)) {
    if (!f.endsWith('.json')) continue;
    const s = JSON.parse(readFileSync(new URL(f, SCHEMA_DIR), 'utf8'));
    const kind = s.properties?.kind?.const;
    if (kind) cache[kind] = s;
  }
  return cache;
}
