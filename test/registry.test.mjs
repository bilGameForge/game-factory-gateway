import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRegistry, validateDescriptor, resolveCommand, GW_ROOT, normaliseConcept } from '../src/registry.mjs';
import { concepts } from '../src/concepts.mjs';
import { DIALECTS } from '../src/dialects/index.mjs';
import { tmp, fakeRegistry } from './helpers.mjs';

const starter = () => loadRegistry();
const minimal = () => ({ gw: 1, id: 'x', kind: 'cli', version: '1.0.0', dialect: 'bare', command: { candidates: [{ argv: ['x'] }] }, capabilities: [{ name: 'a', summary: 's', risk: 'read', inputSchema: { type: 'object', properties: { p: { type: 'string' } } }, argv: ['a', { pos: 'p' }] }] });

test('GW-REG-001 starter descriptors load without errors', () => {
  const r = starter();
  assert.deepEqual(r.errors, []);
  assert.deepEqual([...r.services.keys()], ['game-factory', 'game-pipeline', 'audio-build', 'ai-audio'].sort());
});
test('GW-REG-002 schema violations are reported', () => {
  const d = minimal(); delete d.version; d.id = 'Bad Id'; d.dialect = 'nope';
  const e = validateDescriptor(d);
  assert.ok(e.some((x) => x.includes('version')) && e.some((x) => x.includes('id')) && e.some((x) => x.includes('dialect')), e.join('\n'));
});
test('GW-REG-003 argv template referencing an unknown input is rejected', () => {
  const d = minimal(); d.capabilities[0].argv = ['a', { pos: 'ghost' }];
  assert.match(validateDescriptor(d).join('\n'), /unknown input "ghost"/);
});
test('GW-REG-004 duplicate capability names and bad argv elements are rejected', () => {
  const d = minimal(); d.capabilities.push({ ...d.capabilities[0] }); d.capabilities[0].argv = [{ pos: 'p', flag: '--x' }];
  const e = validateDescriptor(d).join('\n');
  assert.match(e, /duplicate name/); assert.match(e, /exactly one of/);
});
test('GW-REG-005 http endpoints must be loopback unless remote is allowed', () => {
  const d = minimal(); d.kind = 'http'; delete d.command; d.endpoint = { baseUrl: 'http://example.com:80' };
  assert.match(validateDescriptor(d).join('\n'), /not loopback/);
  assert.deepEqual(validateDescriptor(d, { allowRemoteHttp: true }), []);
  d.endpoint.baseUrl = 'http://127.0.0.1:4790';
  assert.deepEqual(validateDescriptor(d), []);
});
test('GW-REG-006 cost estimator must be a read capability of the same service', () => {
  const d = minimal(); d.capabilities[0].modes = ['real']; d.capabilities[0].cost = { model: 'estimated', estimator: { capability: 'ghost', usdPath: 'data.x' } };
  assert.match(validateDescriptor(d).join('\n'), /not in this service/);
  d.capabilities.push({ name: 'w', summary: 's', risk: 'write', inputSchema: { type: 'object', properties: {} }, argv: ['w'] });
  d.capabilities[0].cost.estimator.capability = 'w';
  assert.match(validateDescriptor(d).join('\n'), /must be a read capability/);
});
test('GW-REG-007 file name must match id; project descriptors are skipped unless trusted', () => {
  const dir = tmp(); const d = minimal();
  writeFileSync(join(dir, 'other.service.json'), JSON.stringify(d));
  let r = loadRegistry({ dirs: [{ path: dir, trust: 'user' }] });
  assert.match(r.errors[0].problems[0], /file name must be "x.service.json"/);
  writeFileSync(join(dir, 'x.service.json'), JSON.stringify(d));
  r = loadRegistry({ dirs: [{ path: dir, trust: 'project' }] });
  assert.equal(r.services.size, 0); assert.match(r.skipped[0].reason, /untrusted/);
  r = loadRegistry({ dirs: [{ path: dir, trust: 'project' }], allowProject: true });
  assert.equal(r.services.has('x'), true);
});
test('GW-REG-008 command resolution: env override, sibling, PATH', () => {
  const svc = starter().get('game-pipeline');
  assert.deepEqual(resolveCommand(svc, { env: { GAME_PIPELINE_CMD: '["python","-m","gp"]' }, root: '/r' }).argv, ['python', '-m', 'gp']);
  assert.deepEqual(resolveCommand(svc, { env: { GAME_PIPELINE_CMD: 'uv run gp' }, root: '/r' }).argv, ['uv', 'run', 'gp']);
  const sib = resolveCommand(svc, { env: {}, root: '/r', exists: () => true });
  assert.equal(sib.source, 'candidate:sibling'); assert.ok(sib.argv.includes('/r/../game-pipeline'));
  const path = resolveCommand(svc, { env: {}, root: '/r', exists: () => false });
  assert.deepEqual(path.argv, ['game-pipeline']); assert.equal(path.source, 'candidate:path');
});
test('GW-REG-009 routing: direct, logical, ambiguity, routes, priority', () => {
  const r = starter();
  assert.equal(r.resolve('game-pipeline.run').via, 'direct');
  assert.equal(r.resolve('pipeline.plan').service.id, 'game-pipeline');
  assert.equal(r.resolve('game-pipeline.nope').error.error.code, 'UNKNOWN_CAPABILITY');
  assert.equal(r.resolve('zzz.q').error.error.code, 'UNKNOWN_SERVICE');
  const dir = tmp(); const a = minimal(), b = minimal();
  a.id = 'sa'; b.id = 'sb'; for (const d of [a, b]) d.capabilities[0].logical = ['thing.do'];
  for (const d of [a, b]) writeFileSync(join(dir, `${d.id}.service.json`), JSON.stringify(d));
  const rr = loadRegistry({ dirs: [{ path: dir, trust: 'user' }] });
  assert.equal(rr.resolve('thing.do').error.error.code, 'AMBIGUOUS_ROUTE');
  assert.equal(rr.resolve('thing.do', { routes: { 'thing.do': ['sb'] } }).service.id, 'sb');
  b.priority = 5; writeFileSync(join(dir, 'sb.service.json'), JSON.stringify(b));
  assert.equal(loadRegistry({ dirs: [{ path: dir, trust: 'user' }] }).resolve('thing.do').via, 'priority');
});
test('GW-REG-010 descriptor exitCodes agree with the dialect tables (drift guard)', () => {
  for (const s of starter().list()) {
    for (const [k, row] of Object.entries(s.exitCodes ?? {})) {
      const n = Number(k.replace('exit:', ''));
      const t = DIALECTS[s.dialect].exitTable[n];
      assert.ok(t, `${s.id} ${k} missing from dialect ${s.dialect}`);
      assert.equal(row.code, t.code, `${s.id} ${k}`);
      assert.equal(!!row.retryable, !!t.retryable, `${s.id} ${k} retryable`);
    }
  }
});
test('GW-REG-011 published descriptors contain no absolute or private paths', () => {
  for (const f of readdirSync(join(GW_ROOT, 'services'))) {
    const t = readFileSync(join(GW_ROOT, 'services', f), 'utf8');
    assert.doesNotMatch(t, /\/home\/|\/Users\/|\/data[n]apps|C:\\/, f);
  }
});
test('GW-REG-012 every starter descriptor has a health check and env secrets only for real mode', () => {
  for (const s of starter().list()) { assert.ok(s.health, s.id); if (s.env?.secrets?.length) assert.deepEqual(s.env.secretsModes, ['real'], s.id); }
});
test('GW-MECH-001 concept index answers "who implements gm:parry" from descriptor tags', () => {
  const r = starter();
  const p = r.byConcept('parry');
  assert.ok(p.length >= 1 && p.every((x) => x.service === 'game-factory') && p.some((x) => x.capability === 'combat3d.validate'));
  assert.deepEqual(r.byConcept('gm:action.defense.parry'), p);
  assert.deepEqual(r.byConcept('deflect'), p); // alias from the gm vocab
  assert.equal(normaliseConcept('gm:action.defense.block'), 'gm:action.defense.block');
  assert.equal(normaliseConcept('block'), 'gm:action.defense.block');
  assert.deepEqual(r.byConcept('gm:no_such_thing'), []);
});
test('GW-MECH-002 proposed capabilities are listed but flagged', () => {
  const r = starter();
  const proposed = r.get('game-factory').capabilities.filter((c) => c.availability === 'proposed').map((c) => c.name).sort();
  assert.deepEqual(proposed, ['mechanics.catalog', 'mechanics.check']);
});
test('GW-MECH-003 implements[] tags must be CURIEs', () => {
  const d = minimal(); d.capabilities[0].implements = ['Parry'];
  assert.ok(validateDescriptor(d).length > 0);
  d.capabilities[0].implements = ['gm:action.defense.parry']; assert.deepEqual(validateDescriptor(d), []);
});
test('GW-MECH-004 hierarchy expansion: a parent concept returns providers of every narrower concept', () => {
  const r = starter();
  const defence = r.byConcept('action.defense', { expand: true });
  assert.ok(defence.some((p) => p.via === 'gm:action.defense.parry') && defence.some((p) => p.via === 'gm:action.defense.block'));
  assert.deepEqual(r.byConcept('action.defense'), []); // exact match only without expand
});
test('GW-MECH-005 every implements[] tag in the starter descriptors exists in the vendored gm vocab', (t) => {
  const c = concepts();
  if (!c.loaded) { t.skip('vendor/flx not synced'); return; }
  for (const s of starter().list()) for (const cap of s.capabilities) for (const k of cap.implements ?? []) assert.ok(c.has(k), `${s.id}.${cap.name}: unknown concept ${k}`);
});
test('GW-MECH-006 concept resolution: short names, aliases, ambiguity and bad input', () => {
  const c = concepts();
  assert.equal(c.resolve('parry').curie, 'gm:action.defense.parry');
  assert.equal(c.resolve('Dodge Roll').curie, 'gm:action.movement.dodge_roll');
  assert.equal(c.resolve('gm:action.defense.parry').known, true);
  assert.equal(c.resolve('nonsense_xyz').error, 'UNKNOWN');
  assert.equal(c.resolve('Bad Concept!').error, 'BAD_INPUT');
  assert.equal(c.resolve('').error, 'BAD_INPUT');
});
test('GW-REG-013 fixture registry loads', () => { assert.deepEqual(fakeRegistry().errors, []); });

test('GW-REG-014 input validation enforces exclusiveMinimum/exclusiveMaximum (synced game-factory schemas use them)', async () => {
  const { validate } = await import('../src/schema.mjs');
  const s = { type: 'object', properties: { n: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 10 } } };
  assert.deepEqual(validate(s, { n: 5 }), []);
  assert.equal(validate(s, { n: 0 }).length, 1);
  assert.equal(validate(s, { n: 10 }).length, 1);
  assert.equal(validate(s, { n: -1 }).length, 1);
  // the synced builtin descriptor really uses it, so the gateway must reject what upstream rejects
  const users = starter().get('game-factory').capabilities.filter((c) => JSON.stringify(c.inputSchema ?? {}).includes('"exclusiveMinimum"'));
  assert.ok(users.length >= 1, 'expected a game-factory capability using exclusiveMinimum');
});

test('Console plans use the read-only factory validator and a single JSON argument', () => {
  const file = JSON.parse(readFileSync(join(GW_ROOT, 'services/game-factory.service.json'), 'utf8'));
  const cap = file.capabilities.find(c => c.name === 'design.validate');
  assert.equal(cap.risk, 'read');
  assert.deepEqual(cap.inputSchema.required, ['plan']);
  assert.deepEqual(cap.argv, ['call','design.validate',{jsonInput:true},'--json']);
});
