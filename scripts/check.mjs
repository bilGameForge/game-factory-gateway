#!/usr/bin/env node
// Static repo checks (zero-dep). Part of `npm run verify`.
//   1. every .mjs (and bin/gw) passes `node --check`
//   2. every .json under services/ schemas/ vendor/ test/fixtures parses; descriptors in services/ validate
//   3. required SPEC files exist and every relative markdown link in SPEC/, README, AGENTS, docs/ resolves
//   4. no absolute home paths, scratch paths or private host names in published files
//   5. test IDs: every GW-* id used in test/ is listed in SPEC/10-test-plan.md, and every "done" id is in test/
//   6. vendor/flx drift check against ../game-factory-lines when that sibling exists
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const bad = (area, msg) => problems.push(`[${area}] ${msg}`);
const rel = (p) => relative(ROOT, p);

function walk(dir, skip = new Set(['node_modules', '.git', '.flx', '.gw'])) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    if (skip.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...walk(p, skip)); else out.push(p);
  }
  return out;
}
const all = walk(ROOT);

// 1. syntax
for (const f of all.filter((p) => p.endsWith('.mjs') || p === join(ROOT, 'bin', 'gw'))) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) bad('syntax', `${rel(f)}: ${(r.stderr || '').split('\n').find((l) => l.trim()) ?? 'node --check failed'}`);
}

// 2. json
for (const f of all.filter((p) => p.endsWith('.json') || p.endsWith('.jsonld'))) {
  try { JSON.parse(readFileSync(f, 'utf8')); } catch (e) { bad('json', `${rel(f)}: ${e.message}`); }
}
const { loadRegistry } = await import(pathToFileURL(join(ROOT, 'src', 'registry.mjs')));
const reg = loadRegistry({ dirs: [{ path: join(ROOT, 'services'), trust: 'builtin' }] });
for (const e of reg.errors) bad('descriptor', `${e.file}: ${e.problems.join('; ')}`);
if (reg.services.size === undefined ? !reg.list().length : reg.services.size === 0) bad('descriptor', 'no starter descriptors loaded');

// 3. SPEC + links
const SPEC_FILES = ['README.md', '00-vision.md', '01-architecture.md', '02-service-registry.md', '03-dialects-and-normalisation.md', '04-routing-and-policy.md', '05-orchestration.md', '06-observability.md', '07-interfaces.md', '08-integration.md', '09-security.md', '10-test-plan.md', '11-roadmap.md', '12-decisions.md', '13-risks.md'];
for (const f of SPEC_FILES) if (!existsSync(join(ROOT, 'SPEC', f))) bad('spec', `SPEC/${f} is missing`);
for (const f of ['README.md', 'AGENTS.md', 'LICENSE', 'CHANGELOG.md', 'package.json', '.gitignore', 'vendor/flx/README.md']) if (!existsSync(join(ROOT, f))) bad('files', `${f} is missing`);
const docs = all.filter((p) => p.endsWith('.md') && !p.includes(`${join(ROOT, 'vendor')}/`));
for (const f of docs) {
  const text = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const href = m[1];
    if (/^(https?:|mailto:|#)/.test(href)) continue;
    const target = resolve(dirname(f), href.split('#')[0]);
    if (!existsSync(target)) bad('links', `${rel(f)}: broken link ${href}`);
  }
}

// 4. privacy: published = SPEC, services, schemas, src, bin, README/AGENTS/CHANGELOG/docs
const PRIVATE = [/\/home\/[a-z]/i, /\/Users\/[A-Za-z]/, /\/data[n]apps/];
const published = all.filter((p) => /^(SPEC|services|schemas|src|bin|docs|scripts)\//.test(rel(p)) || ['README.md', 'AGENTS.md', 'CHANGELOG.md'].includes(rel(p)))
  .filter((p) => rel(p) !== 'scripts/check.mjs');
for (const f of published) {
  const text = readFileSync(f, 'utf8');
  for (const re of PRIVATE) if (re.test(text)) bad('privacy', `${rel(f)} matches ${re}`);
}

// 5. test ids
const plan = existsSync(join(ROOT, 'SPEC', '10-test-plan.md')) ? readFileSync(join(ROOT, 'SPEC', '10-test-plan.md'), 'utf8') : '';
const ID = /GW-[A-Z]+-\d{3}/g;
const used = new Set();
for (const f of all.filter((p) => /^test(-live)?\/.*\.test\.mjs$/.test(rel(p)))) for (const m of readFileSync(f, 'utf8').matchAll(ID)) used.add(m[0]);
const planned = new Map();
for (const line of plan.split('\n')) {
  const m = /^\|\s*(GW-[A-Z]+-\d{3})\s*\|[^|]*\|\s*([a-z0-9-]+)\s*\|/.exec(line);
  if (m) planned.set(m[1], m[2]);
}
for (const id of used) if (!planned.has(id)) bad('test-plan', `${id} is used in test/ but not listed in SPEC/10-test-plan.md`);
for (const [id, status] of planned) if (status === 'done' && !used.has(id)) bad('test-plan', `${id} is marked done but no test uses it`);

// 6. vendored FLX drift (never fails when the sibling or the manifest is absent)
const { check } = await import(pathToFileURL(join(ROOT, 'scripts', 'sync-flx.mjs')));
const drift = check({});
if (!drift.ok) bad('vendor', `${drift.code}: ${drift.message}${(drift.problems ?? []).map((p) => ` ${p.kind}:${p.file}`).join('')}`);

if (problems.length) {
  console.error(`check: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`check: ok (${all.filter((p) => p.endsWith('.mjs')).length} modules, ${reg.list().length} descriptors, ${used.size} test ids, vendor ${drift.synced ? `synced (${drift.files} files${drift.sourceChecked ? ', source compared' : ''})` : 'not synced'})`);
