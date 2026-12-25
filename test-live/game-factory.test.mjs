import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { liveGateway, skipReason, siblingFixture, TIMEOUT } from './live.mjs';

const skip = skipReason('game-factory');
function specFixtures() {
  const g = liveGateway({ prefix: 'gw-int005-' });
  const ok = siblingFixture('game-factory', 'spec/v4/examples/combat3d', join(g.cwd, 'combat3d'))
    && siblingFixture('game-factory', 'spec/v4/examples/fighter2d', join(g.cwd, 'fighter2d'));
  return ok ? g : null;
}

test('GW-INT-005 game-factory combat3d.validate through the gateway with the spec fixtures', { skip, timeout: TIMEOUT }, async (t) => {
  const g = specFixtures();
  if (!g) return t.skip('no game-factory spec/v4/examples fixtures');
  const r = await g.gw.call('game-factory.combat3d.validate', { fighters: ['combat3d/hero.json', 'combat3d/enemy-swipe.json'] });
  assert.equal(r.exit, 0, JSON.stringify(r.envelope.error));
  assert.equal(r.envelope.data.call.native.dialect, 'gf');
  assert.equal(r.envelope.data.result.valid, true);
  assert.deepEqual(r.envelope.data.result.fighters.map((f) => [f.id, f.errors.length]), [['hero', 0], ['ghoul', 0]]);
  assert.ok(r.envelope.next.length > 0);

  const missing = await g.gw.call('game-factory.combat3d.validate', { input: 'combat3d/nope.json' });
  assert.equal(missing.exit, 3);
  assert.equal(missing.envelope.error.code, 'NOT_FOUND');
  assert.equal(missing.envelope.error.details.native.exit, 3);

  const escape = await g.gw.call('game-factory.combat3d.validate', { input: '../outside.json' });
  assert.equal(escape.envelope.error.code, 'PATH_DENIED');
});

test('GW-INT-005 game-factory fighter.simulate through the gateway is deterministic', { skip, timeout: TIMEOUT }, async (t) => {
  const g = specFixtures();
  if (!g) return t.skip('no game-factory spec/v4/examples fixtures');
  const input = { input: 'fighter2d/duel.json', seeds: 2, maxSeconds: 60 };
  const a = await g.gw.call('game-factory.fighter.simulate', input);
  assert.equal(a.exit, 0, JSON.stringify(a.envelope.error));
  const res = a.envelope.data.result;
  assert.equal(res.mode, 'matrix');
  assert.deepEqual(res.ids, ['brawler', 'zoner']);
  assert.equal(res.games, 2);
  assert.ok(res.frameData.brawler.length > 0 && res.frameData.zoner.length > 0);
  const b = await g.gw.call('game-factory.fighter.simulate', input);
  assert.equal(b.envelope.data.result.hash, res.hash);
});
