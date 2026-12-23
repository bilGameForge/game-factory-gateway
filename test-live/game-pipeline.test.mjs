import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { liveGateway, skipReason, siblingFixture, events, TIMEOUT } from './live.mjs';

const skip = skipReason('game-pipeline');
function canyon() {
  const g = liveGateway({ prefix: 'gw-int002-' });
  const dir = siblingFixture('game-pipeline', 'examples/canyon', g.cwd, { filter: (p) => !['build', 'out', 'assets'].includes(basename(p)) });
  return dir ? g : null;
}
const stateOf = (r) => Object.fromEntries(r.states.map((s) => [s.station, s.state]));

test('GW-INT-002 game-pipeline plan and run in fake mode against the real CLI: envelope, states, cost', { skip, timeout: TIMEOUT }, async (t) => {
  const g = canyon();
  if (!g) return t.skip('no game-pipeline examples/canyon fixture');
  const { gw, cwd } = g;

  const plan = await gw.call('game-pipeline.plan', { manifest: 'pipeline.yaml' }, { mode: 'fake' });
  assert.equal(plan.exit, 0, JSON.stringify(plan.envelope.error));
  assert.equal(plan.envelope.ok, true);
  assert.equal(plan.envelope.data.call.native.dialect, 'gp');
  assert.equal(plan.envelope.data.result.mode, 'fake');
  assert.equal(plan.envelope.data.result.estimated_cost_usd, 0);
  const planned = stateOf(plan);
  assert.equal(planned.ship_enhance, 'blocked');
  assert.equal(planned.npcs, 'skipped');
  assert.equal(planned.river_spline, 'queued');

  const run = await gw.call('game-pipeline.run', { manifest: 'pipeline.yaml' }, { mode: 'fake', station: 'assets' });
  assert.equal(run.exit, 0, JSON.stringify(run.envelope.error));
  assert.equal(run.state, 'succeeded');
  assert.equal(run.envelope.data.call.costUsd, 0);
  const built = stateOf(run);
  assert.equal(built.river_spline, 'succeeded');
  assert.equal(built.ship_enhance, 'blocked');
  assert.ok(existsSync(join(cwd, 'out', 'data', 'river_path.json')));
  const ev = events(cwd).find((e) => e.type === 'flx:station.state');
  assert.equal(ev?.state, 'succeeded');
  assert.deepEqual(ev.data.states, run.states);

  const again = await gw.call('game-pipeline.run', { manifest: 'pipeline.yaml' }, { mode: 'fake' });
  assert.equal(again.exit, 0);
  for (const s of again.states) assert.ok(['cached', 'blocked', 'skipped'].includes(s.state), `${s.station} ${s.native}`);
});

test('GW-INT-002 game-pipeline real-mode plan is priced and an over-budget run is refused before it starts', { skip, timeout: TIMEOUT }, async (t) => {
  const g = canyon();
  if (!g) return t.skip('no game-pipeline examples/canyon fixture');
  const { gw, cwd } = g;

  const plan = await gw.call('game-pipeline.plan', { manifest: 'pipeline.yaml' }, { mode: 'real' });
  assert.equal(plan.exit, 0, JSON.stringify(plan.envelope.error));
  const estimate = plan.envelope.data.result.estimated_cost_usd;
  assert.ok(estimate > 0.01, `estimate ${estimate}`);

  const run = await gw.call('game-pipeline.run', { manifest: 'pipeline.yaml' }, { mode: 'real', maxCostUsd: 0.01, approvals: ['game-pipeline.run'] });
  assert.equal(run.exit, 1);
  assert.equal(run.envelope.error.code, 'BUDGET_EXCEEDED');
  assert.equal(run.envelope.error.details.estimatedUsd, estimate);
  assert.equal(existsSync(join(cwd, 'build', 'state')), false);
  assert.equal(events(cwd).some((e) => e.type === 'gw:job.dispatched' && /game-pipeline\.run/.test(e.msg ?? '')), false);
});
