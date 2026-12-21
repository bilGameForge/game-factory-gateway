// gw sync-capabilities: diff a descriptor against the subsystem's own capability listing (SPEC/02, SPEC/11).
// Report only by default. --write updates the descriptor file; --prune also deletes capabilities the subsystem no
// longer lists. Gateway-owned fields (x-path, implements, cost, modes, approval, argv, ...) are never taken from the
// listing, and a declared risk is never lowered (a stale `read` hiding a new `exec` is threat T-18). Path-like string
// inputs that --write touches and that carry no x-path get one, so they are confined to the policy roots (T-21).
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { ok, fail, result } from './envelope.mjs';
import { validateDescriptor, RISKS } from './registry.mjs';

const NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const SUMMARY_MAX = 600;
const PATHY = /^(project|dir|directory|root|file|files|path|paths|input|inputs|out|output|outdir|manifest)$/i;
const SUPPORTED = new Set(['type', 'enum', 'const', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems', 'items', 'required', 'properties', 'additionalProperties', 'anyOf', '$ref', '$defs', 'description', 'title', 'default', 'examples', 'x-path']);

const dig = (obj, path) => path.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), obj);
const strip = (v) => (Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter((k) => k !== 'x-path' && k !== 'description').sort().map((k) => [k, strip(v[k])])) : v);
const canon = (s) => JSON.stringify(strip(s ?? {}));
const rank = (r) => RISKS.indexOf(r);

/** Keywords in a schema that src/schema.mjs does not enforce (they would silently validate less than upstream). */
function unsupportedKeywords(s, found = new Set()) {
  if (Array.isArray(s)) { for (const x of s) unsupportedKeywords(x, found); return found; }
  if (!s || typeof s !== 'object') return found;
  for (const [k, v] of Object.entries(s)) {
    if (!SUPPORTED.has(k)) found.add(k);
    if (k === 'properties' || k === '$defs') for (const x of Object.values(v ?? {})) unsupportedKeywords(x, found);
    else if (k === 'items' || k === 'additionalProperties' || k === 'anyOf') unsupportedKeywords(v, found);
  }
  return found;
}

/** Input names an argv template reads (same rules as registry validation). */
const argvRefs = (argv = []) => argv.flatMap((el) => (el && typeof el === 'object' ? [el.pos ?? (el.flag !== undefined || el.switch !== undefined ? el.from : undefined) ?? (typeof el.json === 'string' ? el.json : undefined)] : [])).filter(Boolean);

/** Accepts an envelope, a bare data object or an array; returns {list} or {error}. Entries are normalised. */
export function readListing(doc, listPath = 'capabilities') {
  const d = doc && typeof doc === 'object' && !Array.isArray(doc) && typeof doc.ok === 'boolean' ? doc.data : doc;
  const arr = Array.isArray(d) ? d : dig(d, listPath);
  if (!Array.isArray(arr)) return { error: `no capability array at "${listPath}"` };
  const list = [], problems = [];
  for (const [i, c] of arr.entries()) {
    if (!c || typeof c !== 'object' || typeof c.name !== 'string' || !NAME.test(c.name)) { problems.push(`[${i}]: missing or invalid name`); continue; }
    const risk = RISKS.includes(c.risk) ? c.risk : 'exec';
    list.push({
      name: c.name,
      summary: String(c.summary ?? c.name).slice(0, SUMMARY_MAX) || c.name,
      risk, ...(risk !== c.risk ? { riskNote: `listing risk ${JSON.stringify(c.risk)} is not one of ${RISKS.join('|')}; treated as exec` } : {}),
      inputSchema: c.inputSchema && typeof c.inputSchema === 'object' && c.inputSchema.type === 'object' ? c.inputSchema : { type: 'object', properties: {} },
    });
  }
  const seen = new Set();
  for (const c of list) { if (seen.has(c.name)) problems.push(`duplicate name "${c.name}"`); seen.add(c.name); }
  return problems.length ? { error: 'listing has invalid entries', problems } : { list };
}

function inputChanges(o = {}, n = {}) {
  const op = o.properties ?? {}, np = n.properties ?? {};
  const added = Object.keys(np).filter((k) => !(k in op)), removed = Object.keys(op).filter((k) => !(k in np));
  const changed = Object.keys(np).filter((k) => k in op && canon(op[k]) !== canon(np[k]));
  const req = (s) => [...(s.required ?? [])].sort();
  const out = [];
  if (added.length || removed.length || changed.length) out.push({ field: 'inputs', ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}), ...(changed.length ? { changed } : {}) });
  if (req(o).join() !== req(n).join()) out.push({ field: 'required', from: req(o), to: req(n) });
  if (!out.length && canon(o) !== canon(n)) out.push({ field: 'inputSchema', note: 'schema details differ (additionalProperties, $defs, ...)' });
  return out;
}

function capChanges(cap, up) {
  const ch = [];
  if (cap.summary !== up.summary) ch.push({ field: 'summary', from: cap.summary, to: up.summary });
  if (cap.risk !== up.risk) ch.push({ field: 'risk', from: cap.risk, to: up.risk, direction: rank(up.risk) > rank(cap.risk) ? 'escalated' : 'lowered' });
  return [...ch, ...inputChanges(cap.inputSchema, up.inputSchema)];
}

/** Upstream schema with the descriptor's x-path annotations carried over (same property name). */
function carryPaths(oldS, newS) {
  const s = structuredClone(newS);
  for (const [k, p] of Object.entries(s.properties ?? {})) {
    const op = oldS?.properties?.[k];
    if (!op || !p || typeof p !== 'object') continue;
    if (op['x-path']) p['x-path'] = op['x-path'];
    if (op.items?.['x-path'] && p.items && typeof p.items === 'object') p.items['x-path'] = op.items['x-path'];
  }
  return s;
}

/** Path-looking string inputs without x-path: the gateway will not confine them until someone annotates them. */
const unconfined = (cap) => Object.entries(cap.inputSchema?.properties ?? {})
  .filter(([k, p]) => PATHY.test(k) && ((p?.type === 'string' && !p['x-path']) || (p?.type === 'array' && p.items?.type === 'string' && !p.items['x-path'])))
  .map(([k]) => k);

const DIRISH = /^(project|dir|directory|root|outdir)$/i;

/** Adds x-path to every unconfined path-like input of cap (in place); returns [{input, xPath}]. */
function confine(cap) {
  return unconfined(cap).map((k) => {
    const p = cap.inputSchema.properties[k], xPath = DIRISH.test(k) ? 'dir' : 'file';
    if (p.type === 'array') p.items['x-path'] = xPath; else p['x-path'] = xPath;
    return { input: k, xPath };
  });
}

function bumpPatch(v) { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? ''); return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : v; }

/** Pure diff + (optionally) the rewritten descriptor document. */
export function diffDescriptor(doc, listing, { write = false, prune = false } = {}) {
  const exclude = new Set(doc.sync?.exclude ?? []);
  const up = new Map(listing.map((c) => [c.name, c]));
  const mine = doc.capabilities.filter((c) => !exclude.has(c.name));
  const have = new Set(mine.map((c) => c.name));
  const added = listing.filter((c) => !have.has(c.name) && !exclude.has(c.name));
  const removed = mine.filter((c) => !up.has(c.name) && c.availability !== 'proposed').map((c) => c.name);
  const stillProposed = mine.filter((c) => !up.has(c.name) && c.availability === 'proposed').map((c) => c.name);
  const becameAvailable = mine.filter((c) => up.has(c.name) && c.availability === 'proposed').map((c) => c.name);
  const changed = [], notes = [];
  let unchanged = 0;
  for (const c of mine) {
    const u = up.get(c.name);
    if (!u) continue;
    const ch = capChanges(c, u);
    if (ch.length) changed.push({ name: c.name, changes: ch }); else if (c.availability !== 'proposed') unchanged++;
  }
  for (const c of listing) {
    if (c.riskNote) notes.push(`${c.name}: ${c.riskNote}`);
    const kw = [...unsupportedKeywords(c.inputSchema)];
    if (kw.length && (!have.has(c.name) || changed.some((x) => x.name === c.name))) notes.push(`${c.name}: inputSchema uses keywords the gateway does not enforce: ${kw.join(', ')}`);
  }
  const report = {
    added: added.map((c) => ({ name: c.name, risk: c.risk, summary: c.summary })),
    removed, changed, becameAvailable, stillProposed, unchanged,
    inSync: !added.length && !removed.length && !changed.length && !becameAvailable.length,
    notes,
  };
  if (!write) return { report };

  const next = structuredClone(doc);
  const skipped = [], confined = [];
  const confineAll = (c) => confined.push(...confine(c).map((x) => ({ capability: c.name, ...x })));
  const byName = new Map(next.capabilities.map((c) => [c.name, c]));
  for (const name of new Set([...changed.map((c) => c.name), ...becameAvailable])) {
    const c = byName.get(name), u = up.get(name);
    if (!c || !u) continue;
    const lost = argvRefs(c.argv).filter((r) => !(r in (u.inputSchema.properties ?? {})));
    c.summary = u.summary;
    if (rank(u.risk) > rank(c.risk)) c.risk = u.risk;
    else if (u.risk !== c.risk) notes.push(`${name}: listing says risk "${u.risk}", descriptor keeps the stricter "${c.risk}"`);
    if (lost.length) skipped.push({ name, reason: `argv reads input(s) the listing dropped: ${lost.join(', ')}; inputSchema left as is (fix argv by hand)` });
    else { c.inputSchema = carryPaths(c.inputSchema, u.inputSchema); confineAll(c); }
    if (c.availability === 'proposed') delete c.availability;
  }
  if (added.length && !doc.sync?.argv) skipped.push(...added.map((c) => ({ name: c.name, reason: 'descriptor has no sync.argv, so a new capability cannot be rendered' })));
  else for (const u of added) {
    const c = { name: u.name, summary: u.summary, risk: u.risk, inputSchema: structuredClone(u.inputSchema), argv: doc.sync.argv.map((el) => (typeof el === 'string' ? el.replaceAll('{name}', u.name) : { ...el })) };
    confineAll(c);
    next.capabilities.push(c);
  }
  const pruned = prune ? removed : [];
  if (pruned.length) next.capabilities = next.capabilities.filter((c) => !pruned.includes(c.name));
  next.version = bumpPatch(doc.version);
  return { report: { ...report, skipped, pruned, confined }, doc: next };
}

/**
 * syncCapabilitiesOp(gw, serviceId, {fromFile, fromDoc, write, prune, check}) -> gateway result.
 * Listing source: fromDoc (already parsed) / fromFile (recorded listing) / the service's sync.capability called
 * through the gateway (so policy, approvals and events apply as for any call).
 */
export async function syncCapabilitiesOp(gw, serviceId, { fromDoc, fromFile, write = false, prune = false, check = false } = {}) {
  if (!serviceId) return result(fail('BAD_INPUT', 'usage: gw sync-capabilities <service> [--from FILE] [--write [--prune]] [--check]'), 2);
  if (prune && !write) return result(fail('BAD_INPUT', '--prune only makes sense with --write'), 2);
  const svc = gw.registry.get(serviceId);
  if (!svc) return result(fail('UNKNOWN_SERVICE', `no service "${serviceId}"`, { services: gw.registry.list().map((s) => s.id) }, ['gw services']));
  const listPath = svc.sync?.listPath ?? 'capabilities';
  let raw, source;
  if (fromDoc !== undefined) { raw = fromDoc; source = { kind: 'file', file: fromFile ?? null }; }
  else {
    if (!svc.sync) return result(fail('UNSUPPORTED', `service "${serviceId}" declares no "sync" block, so its listing cannot be fetched; pass --from <listing.json>`, undefined, [`gw sync-capabilities ${serviceId} --from listing.json`]), 2);
    const r = await gw.call(`${serviceId}.${svc.sync.capability}`, {});
    if (!r.envelope.ok) return r;
    raw = r.envelope.data.result;
    source = { kind: 'live', capability: `${serviceId}.${svc.sync.capability}` };
  }
  const parsed = readListing(raw, listPath);
  if (parsed.error) return result(fail('BAD_INPUT', `capability listing for "${serviceId}": ${parsed.error}`, parsed.problems));
  const file = join(svc.source.dir, svc.source.file);
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  const preview = diffDescriptor(doc, parsed.list, { write: true, prune });
  const report = write ? preview.report : diffDescriptor(doc, parsed.list).report;
  const next = preview.doc;
  const review = next.capabilities.filter((c) => !(doc.sync?.exclude ?? []).includes(c.name) && parsed.list.some((u) => u.name === c.name))
    .flatMap((c) => unconfined(c).map((input) => ({ capability: c.name, input, note: 'path-like input without x-path is not confined by policy' })));
  const data = { service: serviceId, file: svc.source.file, trust: svc.source.trust, source, listed: parsed.list.length, ...report, confined: preview.report.confined, review, written: false };
  if (write && !report.inSync) {
    const problems = validateDescriptor(next);
    if (problems.length) return result(fail('INVALID_DESCRIPTOR', 'the updated descriptor would not validate; nothing was written', { problems, ...data }));
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, file);
    data.written = { file: svc.source.file, version: next.version };
  }
  if (check && !report.inSync && !data.written) return result(fail('DRIFT', `descriptor "${serviceId}" differs from the subsystem's listing`, data, [`gw sync-capabilities ${serviceId} --write`]));
  const hint = report.inSync ? [] : data.written ? [`gw describe ${serviceId}`] : [`gw sync-capabilities ${serviceId}${fromFile ? ` --from ${fromFile}` : ''} --write`];
  return result(ok(data, hint), 0);
}
