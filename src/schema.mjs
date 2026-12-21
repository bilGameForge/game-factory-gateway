// Zero-dep JSON-Schema subset validator (same family as game-factory's factory-core/schema.mjs):
// type, enum, const, minLength/maxLength/pattern, minimum/maximum, exclusiveMinimum/exclusiveMaximum, minItems/maxItems/items, required,
// properties, additionalProperties (bool|schema), anyOf, and local $ref ("#/$defs/name").
// TODO(vendor): the vendored lines validator (vendor/flx/src/schema.mjs) could replace this once it supports
// every keyword the descriptor schema uses (P1 in SPEC/11-roadmap.md); until then this copy is exercised by tests.
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => (t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t);

export function validate(schema, value, root = schema, path = '$') {
  const errs = [];
  const walk = (s, v, p) => {
    if (!s || typeof s !== 'object') return;
    if (s.$ref) {
      const m = /^#\/\$defs\/([\w.-]+)$/.exec(s.$ref);
      const target = m && root.$defs?.[m[1]];
      if (!target) { errs.push(`${p}: unresolved $ref ${s.$ref}`); return; }
      walk(target, v, p); return;
    }
    if (s.anyOf) { if (!s.anyOf.some((a) => validate(a, v, root, p).length === 0)) errs.push(`${p}: matches none of the allowed forms`); return; }
    if (s.type) { const ts = [].concat(s.type); if (!ts.some((t) => isType(v, t))) { errs.push(`${p}: expected ${ts.join('|')}, got ${typeOf(v)}`); return; } }
    if (s.enum && !s.enum.includes(v)) errs.push(`${p}: must be one of ${s.enum.join(', ')}`);
    if (s.const !== undefined && v !== s.const) errs.push(`${p}: must equal ${JSON.stringify(s.const)}`);
    if (typeof v === 'string') {
      if (s.minLength !== undefined && v.length < s.minLength) errs.push(`${p}: shorter than ${s.minLength}`);
      if (s.maxLength !== undefined && v.length > s.maxLength) errs.push(`${p}: longer than ${s.maxLength}`);
      if (s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${p}: does not match ${s.pattern}`);
    }
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) errs.push(`${p}: below ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) errs.push(`${p}: above ${s.maximum}`);
      if (typeof s.exclusiveMinimum === 'number' && v <= s.exclusiveMinimum) errs.push(`${p}: must be > ${s.exclusiveMinimum}`);
      if (typeof s.exclusiveMaximum === 'number' && v >= s.exclusiveMaximum) errs.push(`${p}: must be < ${s.exclusiveMaximum}`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${p}: needs >= ${s.minItems} items`);
      if (s.maxItems !== undefined && v.length > s.maxItems) errs.push(`${p}: needs <= ${s.maxItems} items`);
      if (s.items) v.forEach((x, i) => walk(s.items, x, `${p}[${i}]`));
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const r of s.required || []) if (v[r] === undefined) errs.push(`${p}.${r}: required`);
      const props = s.properties || {};
      for (const [k, x] of Object.entries(v)) {
        if (Object.hasOwn(props, k)) walk(props[k], x, `${p}.${k}`);
        else if (s.additionalProperties === false) errs.push(`${p}.${k}: unknown property`);
        else if (s.additionalProperties && typeof s.additionalProperties === 'object') walk(s.additionalProperties, x, `${p}.${k}`);
      }
    }
  };
  walk(schema, value, path);
  return errs;
}
