import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, statSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import { loadRegistry, validateDescriptor } from '../src/registry.mjs';
import { readListing, diffDescriptor } from '../src/sync.mjs';
import { createPolicy } from '../src/policy.mjs';
import { FIXTURE_DIR, fakeEnv, tmp } from './helpers.mjs';

const SYNC = join(FIXTURE_DIR, 'sync');
const LISTING = join(SYNC, 'listing.json');

/** A private copy of the syncme descriptor (tests rewrite it) plus a cwd holding the recorded listing. */
function setup() {
  const dir = tmp('gw-sync-'), services = join(dir, 'services');
  mkdirSync(services);
  copyFileSync(join(SYNC, 'syncme.service.json'), join(services, 'syncme.service.json'));
  copyFileSync(LISTING, join(dir, 'listing.json'));
  return { dir, services, file: join(services, 'syncme.service.json') };
}
async function gw(s, args, env = {}) {
  let out = '';
  const exit = await main(['--services-dir', s.services, '--json', '--no-events', ...args], { env: fakeEnv({ FAKE_LISTING: LISTING, ...env }), cwd: s.dir, stdout: (x) => { out += x; }, stderr: () => {} });
  return { exit, json: JSON.parse(out) };
}
const changeOf = (data, name, field) => data.changed.find((c) => c.name === name)?.changes.find((c) => c.field === field);

test('GW-CAP-001 sync-capabilities reports added, removed and changed capabilities against a recorded listing', async () => {
  const s = setup();
  const r = await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json']);
  assert.equal(r.exit, 0, JSON.stringify(r.json));
  const d = r.json.data;
  assert.equal(d.source.kind, 'file');
  assert.equal(d.inSync, false);
  assert.deepEqual(d.added.map((c) => [c.name, c.risk]), [['fresh', 'write']]);
  assert.deepEqual(d.removed, ['gone']);
  assert.deepEqual(d.becameAvailable, ['soon']);
  assert.deepEqual(d.stillProposed, ['later']);
  assert.equal(d.unchanged, 1, 'only "same" is unchanged (descriptions and x-path are not drift)');
  assert.deepEqual(changeOf(d, 'validate', 'inputs'), { field: 'inputs', added: ['input'], removed: ['file'] });
  assert.deepEqual(changeOf(d, 'validate', 'required'), { field: 'required', from: [], to: ['input'] });
  assert.equal(changeOf(d, 'validate', 'summary').to, 'validate a spec (semantic checks too)');
  assert.deepEqual(changeOf(d, 'risky', 'risk'), { field: 'risk', from: 'read', to: 'exec', direction: 'escalated' });
  assert.equal(changeOf(d, 'safe', 'risk').direction, 'lowered');
  assert.ok(!d.changed.some((c) => ['listing', 'call'].includes(c.name)) && !d.removed.includes('call'), 'excluded entries are not compared');
  assert.ok(d.notes.some((n) => n.startsWith('fresh:') && n.includes('oneOf')), 'unsupported schema keywords are flagged');
  assert.deepEqual(d.confined.map((x) => `${x.capability}.${x.input}:${x.xPath}`).sort(), ['fresh.dir:dir', 'validate.input:file'], 'the report previews the x-path --write would add');
  assert.deepEqual(d.review, [], 'nothing stays unconfined once --write confines the touched inputs');
  assert.deepEqual(r.json.next, ['gw sync-capabilities syncme --from listing.json --write']);
});

test('GW-CAP-002 sync-capabilities never rewrites a descriptor without --write (report, --check, live)', async () => {
  const s = setup();
  const before = readFileSync(s.file, 'utf8'), mtime = statSync(s.file).mtimeMs;
  assert.equal((await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json'])).exit, 0);
  const chk = await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json', '--check']);
  assert.equal(chk.exit, 1); assert.equal(chk.json.error.code, 'DRIFT'); assert.equal(chk.json.error.details.written, false);
  assert.equal((await gw(s, ['sync-capabilities', 'syncme'])).exit, 0);
  assert.equal(readFileSync(s.file, 'utf8'), before);
  assert.equal(statSync(s.file).mtimeMs, mtime);
});

test('GW-CAP-003 --write applies the listing but keeps gateway-owned fields and never lowers risk', async () => {
  const s = setup();
  const r = await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json', '--write']);
  assert.equal(r.exit, 0, JSON.stringify(r.json));
  assert.deepEqual(r.json.data.written, { file: 'syncme.service.json', version: '0.0.2' });
  const doc = JSON.parse(readFileSync(s.file, 'utf8'));
  assert.deepEqual(validateDescriptor(doc), []);
  const cap = (n) => doc.capabilities.find((c) => c.name === n);
  assert.equal(cap('validate').inputSchema.properties.project['x-path'], 'dir', 'x-path carried over by property name');
  assert.equal(cap('validate').inputSchema.properties.input['x-path'], 'file', 'a renamed path input is confined (T-21)');
  assert.equal(cap('fresh').inputSchema.properties.dir['x-path'], 'dir', 'a new path input is confined');
  assert.equal(cap('fresh').inputSchema.properties.shape['x-path'], undefined, 'non-path inputs are left alone');
  assert.equal(cap('flagged').inputSchema.properties.x['x-path'], undefined);
  assert.deepEqual(cap('validate').inputSchema.required, ['input']);
  assert.deepEqual(cap('validate').implements, ['gm:action.defense.parry']);
  assert.equal(cap('validate').idempotent, true);
  assert.equal(cap('risky').risk, 'exec', 'escalation is applied');
  assert.equal(cap('safe').risk, 'exec', 'a lower upstream risk is not applied');
  assert.ok(r.json.data.notes.some((n) => n.startsWith('safe:') && n.includes('stricter')));
  assert.equal(cap('soon').availability, undefined); assert.equal(cap('soon').summary, 'now shipped');
  assert.equal(cap('later').availability, 'proposed');
  assert.deepEqual(cap('fresh').argv, ['call', 'fresh', { jsonInput: true }]);
  assert.equal(cap('fresh').risk, 'write');
  assert.ok(cap('gone'), 'removed capabilities stay without --prune');
  assert.deepEqual(cap('flagged').inputSchema.properties, { x: { type: 'string' } }, 'argv would break, so the schema is left alone');
  assert.ok(r.json.data.skipped.some((x) => x.name === 'flagged'));
  const reg = loadRegistry({ dirs: [{ path: s.services, trust: 'user' }] });
  assert.deepEqual(reg.errors, []);
  const again = await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json']);
  assert.deepEqual(again.json.data.added, []); assert.deepEqual(again.json.data.becameAvailable, []);
  assert.deepEqual(again.json.data.changed.map((c) => c.name).sort(), ['flagged', 'safe'], 'only the deliberately kept differences remain');
});

test('GW-CAP-004 --prune (with --write) deletes capabilities the listing dropped; --prune alone is a usage error', async () => {
  const s = setup();
  assert.equal((await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json', '--prune'])).exit, 2);
  const r = await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json', '--write', '--prune']);
  assert.equal(r.exit, 0); assert.deepEqual(r.json.data.pruned, ['gone']);
  const names = JSON.parse(readFileSync(s.file, 'utf8')).capabilities.map((c) => c.name);
  assert.ok(!names.includes('gone')); assert.ok(names.includes('later') && names.includes('call') && names.includes('listing'));
});

test('GW-CAP-005 without --from the listing is fetched by calling the sync capability through the gateway', async () => {
  const s = setup();
  const live = await gw(s, ['sync-capabilities', 'syncme']);
  assert.equal(live.exit, 0, JSON.stringify(live.json));
  assert.deepEqual(live.json.data.source, { kind: 'live', capability: 'syncme.listing' });
  const file = await gw(s, ['sync-capabilities', 'syncme', '--from', 'listing.json']);
  for (const k of ['added', 'removed', 'changed', 'becameAvailable', 'unchanged']) assert.deepEqual(live.json.data[k], file.json.data[k], k);
  const down = await gw(s, ['sync-capabilities', 'syncme'], { FAKE_SERVICE_CMD: '["definitely-not-installed-xyz"]' });
  assert.equal(down.json.ok, false);
});

test('GW-CAP-007 --write confines path-like inputs it touches, so policy denies paths outside the roots', () => {
  const base = JSON.parse(readFileSync(join(SYNC, 'syncme.service.json'), 'utf8'));
  const listing = [{ name: 'gen', risk: 'write', summary: 'gen', inputSchema: { type: 'object', properties: {
    out: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, outDir: { type: 'string' }, title: { type: 'string' }, project: { type: 'string', 'x-path': 'file' },
  } } }];
  const { report, doc } = diffDescriptor(base, listing, { write: true });
  assert.deepEqual(validateDescriptor(doc), []);
  const gen = doc.capabilities.find((c) => c.name === 'gen'), props = gen.inputSchema.properties;
  assert.deepEqual([props.out['x-path'], props.files.items['x-path'], props.outDir['x-path'], props.title['x-path'], props.project['x-path']], ['file', 'file', 'dir', undefined, 'file'], 'an upstream x-path is kept');
  assert.deepEqual(report.confined.map((x) => x.input).sort(), ['files', 'out', 'outDir']);
  const root = tmp('gw-sync-root-');
  const policy = createPolicy({}, { cwd: root });
  const ev = (input) => policy.evaluate({ service: { id: 'syncme' }, capability: gen, input, surface: 'mcp' });
  assert.equal(ev({ out: 'build/a.json' }).allow, true);
  assert.equal(ev({ out: '/etc/passwd' }).deny?.code, 'PATH_DENIED');
  assert.equal(ev({ files: ['ok.txt', '../escape.txt'] }).deny?.code, 'PATH_DENIED');
});

test('GW-CAP-006 sync block validation, usage and listing errors', async () => {
  const base = JSON.parse(readFileSync(join(SYNC, 'syncme.service.json'), 'utf8'));
  const bad = (sync) => validateDescriptor({ ...base, sync: { ...base.sync, ...sync } });
  assert.match(bad({ capability: 'nope' }).join(), /not a capability/);
  assert.match(bad({ capability: 'call' }).join(), /must be a read capability/);
  assert.match(bad({ argv: ['call', { pos: 'x' }] }).join(), /only strings/);
  assert.deepEqual(bad({}), []);
  const s = setup();
  assert.equal((await gw(s, ['sync-capabilities'])).exit, 2);
  assert.equal((await gw(s, ['sync-capabilities', 'nope', '--from', 'listing.json'])).exit, 3);
  assert.equal((await gw(s, ['sync-capabilities', 'syncme', '--from', 'missing.json'])).exit, 3);
  writeFileSync(join(s.dir, 'bad.json'), '{"capabilities": [{"summary": "no name"}]}');
  const b = await gw(s, ['sync-capabilities', 'syncme', '--from', 'bad.json']);
  assert.equal(b.exit, 2); assert.equal(b.json.error.code, 'BAD_INPUT');
  const noSync = { ...base, id: 'nosync' }; delete noSync.sync;
  writeFileSync(join(s.services, 'nosync.service.json'), JSON.stringify(noSync));
  const u = await gw(s, ['sync-capabilities', 'nosync']);
  assert.equal(u.exit, 2); assert.equal(u.json.error.code, 'UNSUPPORTED');
  assert.deepEqual(readListing([{ name: 'a', risk: 'scary' }]).list[0].risk, 'exec', 'unknown risk classes are treated as exec');
  assert.equal(readListing({ capabilities: [{ name: 'a' }, { name: 'a' }] }).error, 'listing has invalid entries');
});
