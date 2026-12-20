import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fakeGateway } from './helpers.mjs';
import { checkEventShape } from '../src/flx-emit.mjs';

const events = (dir) => (existsSync(join(dir, '.flx', 'events', 'gateway.jsonl')) ? readFileSync(join(dir, '.flx', 'events', 'gateway.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

test('GW-CALL-001 successful call: wrapped result, canonical envelope, exit 0', async () => {
  const { gw } = fakeGateway({ events: false });
  const r = await gw.call('fake.echo', { text: 'hi', n: 3, files: ['a', 'b'], dry: true });
  assert.equal(r.exit, 0); assert.equal(r.envelope.ok, true); assert.equal(r.envelope.error, null);
  assert.deepEqual(r.envelope.data.result.argv, ['--text', 'hi', '--n', '3', '--file', 'a', '--file', 'b', '--dry']);
  assert.equal(r.envelope.data.call.service, 'fake'); assert.equal(r.envelope.data.call.native.exit, 0); assert.match(r.envelope.data.call.correlationId, /^[0-9A-Z]{26}$/);
});
test('GW-CALL-002 invalid input is BAD_INPUT (exit 2) before anything is spawned', async () => {
  const { gw, dir } = fakeGateway();
  const r = await gw.call('fake.echo', { n: 'three' });
  assert.equal(r.exit, 2); assert.equal(r.envelope.error.code, 'BAD_INPUT');
  assert.equal(events(dir).some((e) => e.type === 'gw:job.dispatched'), false);
});
test('GW-CALL-003 native NOT_FOUND exit 3 is normalised and keeps native details', async () => {
  const { gw } = fakeGateway({ events: false });
  const r = await gw.call('fake.notfound');
  assert.equal(r.exit, 3); assert.equal(r.envelope.error.code, 'NOT_FOUND'); assert.equal(r.envelope.error.details.native.exit, 3); assert.equal(r.envelope.error.details.call.service, 'fake');
});
test('GW-CALL-004 exit 0 with garbage stdout is NO_ENVELOPE (exit 1)', async () => {
  const { gw } = fakeGateway({ events: false });
  const r = await gw.call('fake.garbage'); assert.equal(r.exit, 1); assert.equal(r.envelope.error.code, 'NO_ENVELOPE');
});
test('GW-CALL-005 per-capability timeout yields retryable TIMEOUT', async () => {
  const { gw } = fakeGateway({ events: false });
  const r = await gw.call('fake.sleep', { ms: '5000' }); assert.equal(r.envelope.error.code, 'TIMEOUT'); assert.equal(r.retryable, true);
});
test('GW-CALL-006 path confinement blocks traversal before spawn', async () => {
  const { gw } = fakeGateway({ events: false });
  assert.equal((await gw.call('fake.paths', { out: '../escape.txt' })).envelope.error.code, 'PATH_DENIED');
  assert.equal((await gw.call('fake.paths', { out: 'inside/ok.txt' })).exit, 0);
});
test('GW-CALL-007 option injection through input is rejected', async () => {
  const { gw } = fakeGateway({ events: false });
  const r = await gw.call('fake.echo-pos', { text: '--evil' }); assert.equal(r.exit, 2); assert.match(r.envelope.error.message, /option injection/);
  const ok = await gw.call('fake.echo-pos', { text: 'fine', title: '--looks-like-a-flag' });
  assert.deepEqual(ok.envelope.data.result.argv, ['--title=--looks-like-a-flag', 'fine']);
});
test('GW-CALL-008 mode maps to flags; unsupported mode is rejected', async () => {
  const { gw } = fakeGateway({ events: false });
  assert.equal((await gw.call('fake.echo-mode', {}, { mode: 'fake' })).envelope.data.result.argv[0], '--fake');
  assert.equal((await gw.call('fake.echo-mode', {})).envelope.data.result.argv[0], '--fake');
  assert.equal((await gw.call('fake.echo-mode', {}, { mode: 'real' })).envelope.data.result.argv[0], '--real');
  assert.equal((await gw.call('fake.echo-mode', {}, { mode: 'offline' })).envelope.error.code, 'MODE_UNSUPPORTED');
  assert.equal((await gw.call('fake.echo', {}, { mode: 'fake' })).envelope.error.code, 'MODE_UNSUPPORTED');
});
test('GW-CALL-009 secrets reach the child only in real mode; base env is scrubbed', async () => {
  const env = { FAKE_SECRET: 'topsecretvalue123', FAKE_VISIBLE: 'v', UNRELATED: 'u' };
  const { gw } = fakeGateway({ env, events: false });
  const fake = (await gw.call('fake.env', {}, { mode: 'fake' })).envelope.data.result;
  assert.equal(fake.secret, null); assert.ok(fake.keys.includes('FAKE_VISIBLE')); assert.ok(!fake.keys.includes('UNRELATED')); assert.ok(!fake.keys.includes('FAKE_SERVICE_CMD'));
  const real = (await gw.call('fake.env', {}, { mode: 'real', approvals: ['*'] })).envelope.data.result;
  assert.equal(real.secret, '***REDACTED***'); // reached the child (non-null) and was redacted on the way back
  assert.equal(real.depth, '1'); assert.match(real.corr, /^[0-9A-Z]{26}$/);
});
test('GW-CALL-010 secrets printed by a subsystem are redacted in the result and in events', async () => {
  const { gw, dir } = fakeGateway();
  const r = await gw.call('fake.leak');
  const text = JSON.stringify(r.envelope);
  assert.ok(!text.includes('AIzaSyA1234567890') && !text.includes('abcdef123456789'));
  assert.ok(!readFileSync(join(dir, '.flx', 'events', 'gateway.jsonl'), 'utf8').includes('AIzaSyA1234567890'));
});
test('GW-CALL-011 billable call: approval + cap required, estimator preflight blocks over-budget, native cap injected', async () => {
  const { gw } = fakeGateway({ events: false });
  const o = { mode: 'real' };
  assert.equal((await gw.call('fake.spend', { est: '2' }, o)).envelope.error.code, 'APPROVAL_REQUIRED');
  assert.equal((await gw.call('fake.spend', { est: '2' }, { ...o, approvals: ['fake.spend'] })).envelope.error.code, 'BUDGET_REQUIRED');
  const over = await gw.call('fake.spend', { est: '9' }, { ...o, approvals: ['fake.spend'], maxCostUsd: 5 });
  assert.equal(over.envelope.error.code, 'BUDGET_EXCEEDED'); assert.equal(over.envelope.error.details.estimatedUsd, 9);
  const good = await gw.call('fake.spend', { est: '2' }, { ...o, approvals: ['fake.spend'], maxCostUsd: 5 });
  assert.equal(good.exit, 0); assert.equal(good.envelope.data.call.costUsd, 0.75); assert.equal(good.envelope.data.call.reservedUsd, 2);
  assert.equal(good.envelope.data.call.warnings, undefined);
});
test('GW-CALL-012 events: started/finished/cost are valid FLX with correlation ids; approval/denial events use the gw vocab types', async () => {
  const { gw, dir } = fakeGateway({ factory: 'pawfall' });
  await gw.call('fake.spend', { est: '2' }, { mode: 'real', approvals: ['*'], maxCostUsd: 5, run: 'run1', station: 'bgm', line: 'audio' });
  await gw.call('fake.spend', { est: '2' }, { mode: 'real' });
  const evs = events(dir);
  for (const e of evs) assert.deepEqual(checkEventShape(e), []);
  const types = evs.map((e) => e.type);
  assert.deepEqual(types.slice(0, 6), ['gw:approval.granted', 'gw:job.dispatched', 'gw:job.completed', 'flx:station.state', 'flx:cost.incurred', 'gw:approval.requested']);
  const [granted, started, finished, st, cost] = evs;
  assert.equal(started.state, 'running'); assert.equal(finished.state, 'succeeded'); assert.equal(st.state, 'succeeded');
  assert.equal(cost.cost.usd, 0.75); assert.equal(cost.data.source, 'reported');
  assert.equal(new Set([granted, started, finished, st, cost].map((e) => e.data.correlationId)).size, 1);
  assert.ok(evs.slice(0, 5).every((e) => e.factory === 'pawfall' && e.run === 'run1' && e.station === 'bgm' && e.line === 'audio'));
});
test('GW-CALL-013 budgets accumulate from emitted cost events (per run)', async () => {
  const { gw } = fakeGateway({ policy: { budgets: { perRunUsd: 1.0 } } });
  const o = { mode: 'real', approvals: ['*'], maxCostUsd: 5, run: 'r1' };
  assert.equal((await gw.call('fake.spend', { est: '0.5' }, o)).exit, 0);
  const second = await gw.call('fake.spend', { est: '0.5' }, o);
  assert.equal(second.envelope.error.code, 'BUDGET_EXCEEDED'); assert.equal(second.envelope.error.details.scope, 'run');
  assert.equal((await gw.call('fake.spend', { est: '0.1' }, { ...o, run: 'r2' })).exit, 0);
});
test('GW-CALL-014 missing program is SERVICE_NOT_FOUND (exit 3); proposed capabilities are UNSUPPORTED', async () => {
  const { gw } = fakeGateway({ env: { FAKE_SERVICE_CMD: '["definitely-not-installed-xyz"]' }, events: false });
  const r = await gw.call('fake.echo'); assert.equal(r.exit, 3); assert.equal(r.envelope.error.code, 'SERVICE_NOT_FOUND');
});
test('GW-CALL-015 unknown service/capability are exit 3; oversized output is cut off', async () => {
  const { gw } = fakeGateway({ events: false });
  assert.equal((await gw.call('nope.x')).exit, 3); assert.equal((await gw.call('fake.nope')).exit, 3);
  assert.equal((await gw.call('fake.big')).envelope.error.code, 'OUTPUT_TRUNCATED');
});
test('GW-CALL-016 health: up for a working service, down for a missing program', async () => {
  const up = await fakeGateway({ events: false }).gw.health('fake'); assert.equal(up.exit, 0); assert.equal(up.envelope.data.services[0].status, 'up');
  const down = await fakeGateway({ env: { FAKE_SERVICE_CMD: '["definitely-not-installed-xyz"]' }, events: false }).gw.health('fake');
  assert.equal(down.exit, 1); assert.equal(down.envelope.error.code, 'SERVICE_DOWN');
  assert.equal((await fakeGateway({ events: false }).gw.health('zzz')).exit, 3);
});
test('GW-CALL-017 proposed capability cannot be called', async () => {
  const { loadRegistry } = await import('../src/registry.mjs'); const { createGateway } = await import('../src/gateway.mjs');
  const gw = createGateway({ registry: loadRegistry(), events: false, cwd: process.cwd(), env: { PATH: process.env.PATH } });
  const r = await gw.call('game-factory.mechanics.check', {}); assert.equal(r.exit, 2); assert.equal(r.envelope.error.code, 'UNSUPPORTED');
});
