import test from 'node:test';
import assert from 'node:assert/strict';
import { topoSort, planFactory } from '../src/plan.mjs';
import { loadRegistry } from '../src/registry.mjs';
import { createGateway } from '../src/gateway.mjs';
import { tmp } from './helpers.mjs';

const registry = loadRegistry();
const mkgw = () => createGateway({ registry, cwd: tmp(), env: { PATH: process.env.PATH }, events: false });
const fac = (stations, edges = []) => ({ flx: 1, kind: 'flx.factory', id: 'g', title: 'G', stations, edges });
const st = (id, machine, params) => ({ id, line: 'audio', type: 'flx:Station', ...(machine ? { machine } : {}), ...(params ? { params } : {}) });
const plan = (doc, o = {}) => planFactory(doc, { registry, gateway: mkgw(), ...o });

test('GW-PLN-001 topological order is deterministic and grouped into waves', () => {
  const r = topoSort(['d', 'c', 'b', 'a'], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']]);
  assert.deepEqual(r.order, ['a', 'b', 'c', 'd']); assert.deepEqual(r.waves, [['a'], ['b', 'c'], ['d']]);
});
test('GW-PLN-002 cycles are detected and named', () => {
  const r = topoSort(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'b']]);
  assert.deepEqual(r.cycle, ['b', 'c']);
  const res = plan(fac([st('a'), st('b')], [{ id: 'e1', from: 'a.out', to: 'b.in', type: 'flx:dataflow' }, { id: 'e2', from: 'b.out', to: 'a.in', type: 'flx:feeds' }]));
  assert.equal(res.envelope.error.code, 'CYCLE'); assert.equal(res.exit, 2);
});
test('GW-PLN-003 dependsOn runs the source first (target waits on source done); ports reduce to stations', () => {
  const res = plan(fac([st('build'), st('art')], [{ id: 'e', from: 'art.done', to: 'build.start', type: 'flx:dependsOn' }]));
  assert.deepEqual(res.envelope.data.order, ['art', 'build']);
});
test('GW-PLN-004 unknown stations, unknown edge types, duplicates and non-factory docs are BAD_INPUT', () => {
  assert.equal(plan(fac([st('a')], [{ id: 'e', from: 'a.o', to: 'zz.i', type: 'flx:dataflow' }])).exit, 2);
  assert.equal(plan(fac([st('a'), st('b')], [{ id: 'e', from: 'a.o', to: 'b.i', type: 'flx:weird' }])).exit, 2);
  assert.equal(plan(fac([st('a'), st('a')])).envelope.error.code, 'BAD_INPUT');
  assert.equal(plan({ flx: 1, kind: 'flx.event' }).exit, 2);
  assert.equal(plan(fac([])).exit, 2);
});
test('GW-PLN-005 policy verdicts per station: allowed, approval needed, path denied, unknown machine, no machine', () => {
  const res = plan(fac([
    st('plan_art', { service: 'game-pipeline', capability: 'plan' }, { manifest: 'pipeline.yaml' }),
    st('build_art', { service: 'game-pipeline', capability: 'run' }, { manifest: 'pipeline.yaml' }),
    st('steal', { service: 'game-pipeline', capability: 'plan' }, { manifest: '../../etc/passwd' }),
    st('ghost', { service: 'nope', capability: 'x' }),
    st('review'),
  ], [{ id: 'e1', from: 'plan_art.o', to: 'build_art.i', type: 'flx:dataflow' }]), { mode: 'real' });
  const by = Object.fromEntries(res.envelope.data.stations.map((s) => [s.id, s]));
  assert.equal(by.plan_art.verdict.allow, true);
  assert.equal(by.build_art.verdict.code, 'APPROVAL_REQUIRED'); assert.equal(by.build_art.approvalRequired, true);
  assert.equal(by.steal.verdict.code, 'PATH_DENIED');
  assert.equal(by.ghost.verdict.code, 'UNKNOWN_SERVICE');
  assert.equal(by.review.runnable, false); assert.equal(by.review.verdict.allow, true);
  assert.equal(res.envelope.data.totals.denied, 3); assert.equal(res.exit, 0);
  assert.ok(res.envelope.data.order.indexOf('plan_art') < res.envelope.data.order.indexOf('build_art'));
});
test('GW-PLN-006 plan with approvals and a cap clears the run station; bad params are BAD_INPUT', () => {
  const doc = fac([st('b', { service: 'game-pipeline', capability: 'run' }, { manifest: 'p.yaml' }), st('c', { service: 'game-pipeline', capability: 'run' }, { manifest: 5 })]);
  const by = Object.fromEntries(plan(doc, { mode: 'real', approvals: ['*'], maxCostUsd: 5 }).envelope.data.stations.map((s) => [s.id, s]));
  assert.equal(by.b.verdict.allow, true); assert.equal(by.c.verdict.code, 'BAD_INPUT');
});
