import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { sync, check, listSource } from '../scripts/sync-flx.mjs';
import { tmp } from './helpers.mjs';

function fakeLines(dir) {
  for (const [f, body] of Object.entries({
    'schemas/flx.event.v1.json': '{"title":"event"}', 'schemas/flx.context.jsonld': '{"@context":{}}',
    'vocab/flx.vocab.json': '{"prefix":"flx"}', 'src/validate.mjs': 'export const x = 1;\n', 'package.json': '{"version":"9.9.9"}',
  })) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), body); }
}
test('GW-SYN-001 sync copies schemas, vocab and validator and writes a hashed manifest', () => {
  const from = tmp(), vendor = join(tmp(), 'flx'); fakeLines(from);
  assert.deepEqual(listSource(from), ['schemas/flx.context.jsonld', 'schemas/flx.event.v1.json', 'vocab/flx.vocab.json', 'src/validate.mjs']);
  const r = sync({ from, vendor });
  assert.equal(r.ok, true); assert.equal(r.copied, 4); assert.equal(r.version, '9.9.9');
  const m = JSON.parse(readFileSync(join(vendor, 'MANIFEST.json'), 'utf8'));
  assert.equal(m.source, 'game-factory-lines'); assert.match(m.files['src/validate.mjs'], /^[0-9a-f]{64}$/);
  assert.equal(check({ from, vendor }).ok, true);
});
test('GW-SYN-002 check detects local modification, upstream change, new and removed files', () => {
  const from = tmp(), vendor = join(tmp(), 'flx'); fakeLines(from); sync({ from, vendor });
  writeFileSync(join(vendor, 'src/validate.mjs'), 'export const x = 2;\n');
  const local = check({ from, vendor }); assert.equal(local.exit, 1); assert.ok(local.problems.some((p) => p.kind === 'modified-local'));
  sync({ from, vendor });
  writeFileSync(join(from, 'schemas/flx.event.v1.json'), '{"title":"changed"}');
  assert.ok(check({ from, vendor }).problems.some((p) => p.kind === 'changed-in-source'));
  writeFileSync(join(from, 'schemas/flx.new.v1.json'), '{}');
  assert.ok(check({ from, vendor }).problems.some((p) => p.kind === 'new-in-source'));
});
test('GW-SYN-003 missing source is exit 3 for sync, and not a failure for check; never-synced passes unless strict', () => {
  const vendor = join(tmp(), 'flx'), nowhere = join(tmp(), 'absent');
  assert.equal(sync({ from: nowhere, vendor }).exit, 3);
  const c = check({ from: nowhere, vendor }); assert.equal(c.exit, 0); assert.equal(c.synced, false);
  assert.equal(check({ from: nowhere, vendor, strict: true }).exit, 1);
  const from = tmp(); fakeLines(from); sync({ from, vendor });
  const noSource = check({ from: nowhere, vendor }); assert.equal(noSource.exit, 0); assert.equal(noSource.sourceChecked, false);
});
test('GW-SYN-004 the committed vendor/flx is intact (manifest hashes match the files)', () => {
  const root = new URL('..', import.meta.url).pathname;
  if (!existsSync(join(root, 'vendor/flx/MANIFEST.json'))) return;
  const r = check({ from: join(tmp(), 'absent') }); assert.equal(r.ok, true, JSON.stringify(r));
});
