import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEmitter, checkEventShape } from '../src/flx-emit.mjs';
import { createUlid, ULID_RE } from '../src/ulid.mjs';
import { tmp, ROOT } from './helpers.mjs';

test('GW-FLX-001 ULIDs are 26 Crockford chars, sortable and monotonic within a millisecond', () => {
  let t = 1_800_000_000_000; const u = createUlid({ now: () => t });
  const a = u(), b = u(); t += 1; const c = u();
  for (const x of [a, b, c]) assert.match(x, ULID_RE);
  assert.ok(a < b && b < c);
  assert.equal(a.slice(0, 10), b.slice(0, 10));
  assert.throws(() => u(-1), RangeError);
});
test('GW-FLX-002 emitter writes one valid JSONL line per event to .flx/events/gateway.jsonl', () => {
  const dir = tmp(); const em = createEmitter({ dir, factory: 'pawfall', now: () => Date.parse('2026-12-20T12:00:00.123Z') });
  const e = em.emit({ type: 'flx:station.state', run: 'r1', line: 'audio', station: 'bgm', state: 'running', pct: 10, msg: 'go', refs: ['gw:cap.x.y'], data: { a: 1 } });
  const lines = readFileSync(join(dir, 'events', 'gateway.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const back = JSON.parse(lines[0]);
  assert.deepEqual(back, e); assert.deepEqual(checkEventShape(back), []);
  assert.equal(back.t, '2026-12-20T12:00:00.123Z'); assert.equal(back.flx, 1); assert.equal(back.kind, 'flx.event');
  assert.deepEqual(back.actor, { kind: 'service', id: 'gateway' }); assert.equal(back.factory, 'pawfall');
});
test('GW-FLX-003 shape check rejects bad events', () => {
  const ok = { flx: 1, kind: 'flx.event', id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', t: '2026-12-20T12:00:00.000Z', factory: 'g', actor: { kind: 'service', id: 'gateway' }, type: 'flx:note', refs: [], data: {} };
  assert.deepEqual(checkEventShape(ok), []);
  const bad = (patch) => checkEventShape({ ...ok, ...patch }).length > 0;
  assert.ok(bad({ flx: 2 })); assert.ok(bad({ id: 'short' })); assert.ok(bad({ t: '2026-12-20T12:00:00Z' })); assert.ok(bad({ factory: 'Bad Factory' }));
  assert.ok(bad({ type: 'nocolon' })); assert.ok(bad({ state: 'done' })); assert.ok(bad({ pct: 101 })); assert.ok(bad({ actor: { kind: 'robot', id: 'x' } }));
  assert.ok(bad({ refs: 'x' })); assert.ok(bad({ data: [] })); assert.ok(bad({ cost: { usd: -1 } }));
});
test('GW-FLX-004 invalid events throw instead of being written', () => {
  const dir = tmp(); const em = createEmitter({ dir });
  assert.throws(() => em.emit({ type: 'bad type' }), /invalid flx.event/);
  assert.throws(() => em.emit({ type: 'flx:note', state: 'finished' }), /state/);
  assert.equal(existsSync(join(dir, 'events', 'gateway.jsonl')), false);
});
test('GW-FLX-005 secrets are redacted before an event is written', () => {
  const dir = tmp(); const em = createEmitter({ dir });
  em.emit({ type: 'flx:note', msg: 'Bearer abcdefghijklmnop', data: { url: 'https://x?key=AIzaSyA1234567890abcdefghijklmnop' } });
  const text = readFileSync(join(dir, 'events', 'gateway.jsonl'), 'utf8');
  assert.ok(!text.includes('abcdefghijklmnop') && !text.includes('AIzaSyA12345'));
});
test('GW-FLX-006 writer ids are validated and disabled emitters write nothing', () => {
  assert.throws(() => createEmitter({ dir: tmp(), writer: '../evil' }), /invalid writer/);
  const dir = tmp(); createEmitter({ dir, enabled: false }).emit({ type: 'flx:note' });
  assert.equal(existsSync(join(dir, 'events')), false);
});
test('GW-FLX-007 disk errors are recorded, never thrown', () => {
  const base = tmp(); const blocker = join(base, 'file'); writeFileSync(blocker, 'x'); // a file where a directory is needed
  const em = createEmitter({ dir: join(blocker, 'flx') });
  assert.doesNotThrow(() => em.emit({ type: 'flx:note' })); assert.equal(em.errors.length, 1);
});
test('GW-FLX-008 events from real calls pass the vendored canonical FLX validator (skipped until vendor/flx is synced)', async (t) => {
  const mf = join(ROOT, 'vendor', 'flx', 'src', 'validate.mjs');
  if (!existsSync(mf)) { t.skip('vendor/flx not synced'); return; }
  const { validateEvents } = await import(mf);
  const { fakeGateway } = await import('./helpers.mjs');
  const { gw, dir } = fakeGateway({ factory: 'pawfall' });
  await gw.call('fake.echo', {}, { run: 'r1', station: 'echo', line: 'audio' });
  await gw.call('fake.spend', { est: '0.2' }, { mode: 'real', approvals: ['*'], maxCostUsd: 1, run: 'r1' });
  await gw.call('fake.spend', { est: '0.2' }, { mode: 'real', maxCostUsd: 1 }); // denied: gw:approval.requested
  const lines = readFileSync(join(dir, '.flx', 'events', 'gateway.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.some((e) => e.type === 'gw:approval.requested') && lines.some((e) => e.type === 'flx:cost.incurred') && lines.some((e) => e.type === 'flx:station.state'));
  const r = validateEvents(lines);
  assert.deepEqual(r.issues.filter((i) => i.severity === 'error'), [], JSON.stringify(r.issues).slice(0, 800));
});
