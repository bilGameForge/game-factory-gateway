// Concept resolution for routing-by-concept. Concepts are CURIEs from the gm vocabulary pack owned by
// game-factory-lines (vendored at vendor/flx/vocab/gm.vocab.json): "gm:action.defense.parry". Humans type
// short forms ("parry"), aliases ("deflect") or a parent ("action.defense"); this resolves them to canonical CURIEs
// and expands a parent to its descendants. Without the vendored pack it degrades to "gm:<input>" pass-through.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const CONCEPT_RE = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_.]{0,95}$/;
const norm = (s) => String(s).trim().toLowerCase().replace(/[\s-]+/g, '_');

export function loadConcepts({ file = join(ROOT, 'vendor', 'flx', 'vocab', 'gm.vocab.json') } = {}) {
  const byId = new Map(); // "gm:action.defense.parry" -> {id, label, scheme, broader[]}
  if (existsSync(file)) {
    const pack = JSON.parse(readFileSync(file, 'utf8'));
    for (const s of pack.schemes ?? []) for (const c of s.concepts ?? []) {
      byId.set(`${pack.prefix}:${c.id}`, { id: `${pack.prefix}:${c.id}`, label: c.label, scheme: s.id, broader: c.broader ?? [], aliases: c.aliases ?? [] });
    }
  }
  const children = new Map();
  for (const c of byId.values()) for (const b of c.broader) { if (!children.has(b)) children.set(b, []); children.get(b).push(c.id); }
  const names = new Map(); // normalised short name / alias / local id -> Set(ids)
  const add = (k, id) => { const n = norm(k); if (!names.has(n)) names.set(n, new Set()); names.get(n).add(id); };
  for (const c of byId.values()) {
    const local = c.id.slice(c.id.indexOf(':') + 1);
    add(local, c.id); add(local.split('.').pop(), c.id); if (c.label) add(c.label, c.id);
    for (const a of c.aliases) add(a, c.id);
  }
  const descendants = (id) => { const out = []; const stack = [...(children.get(id) ?? [])]; while (stack.length) { const x = stack.pop(); out.push(x); stack.push(...(children.get(x) ?? [])); } return out.sort(); };
  return {
    loaded: byId.size > 0, size: byId.size, byId, descendants,
    has: (curie) => byId.has(curie),
    /** -> {curie, label?, descendants[]} | {error:'UNKNOWN'|'AMBIGUOUS'|'BAD_INPUT', candidates?} */
    resolve(input) {
      const raw = String(input ?? '').trim();
      if (!/^[A-Za-z][A-Za-z0-9_.: -]{0,95}$/.test(raw)) return { error: 'BAD_INPUT' };
      if (raw.includes(':')) {
        if (!CONCEPT_RE.test(raw)) return { error: 'BAD_INPUT' };
        return { curie: raw, known: byId.has(raw), label: byId.get(raw)?.label, descendants: descendants(raw) };
      }
      const hit = names.get(norm(raw));
      if (!hit) {
        const guess = `gm:${raw}`;
        if (!byId.size && CONCEPT_RE.test(guess)) return { curie: guess, known: false, descendants: [] };
        return { error: byId.size ? 'UNKNOWN' : 'BAD_INPUT', candidates: [] };
      }
      if (hit.size > 1) return { error: 'AMBIGUOUS', candidates: [...hit].sort() };
      const [curie] = hit;
      return { curie, known: true, label: byId.get(curie).label, descendants: descendants(curie) };
    },
  };
}
let shared;
export const concepts = () => (shared ||= loadConcepts());
