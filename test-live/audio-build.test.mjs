import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { liveGateway, skipReason, write, registry, uvSiblingSkip, uvPython, TIMEOUT } from './live.mjs';
import * as ab from '../src/dialects/ab.mjs';

const skip = skipReason('audio-build');
const SFX = (id, preset) => `[[asset]]\nid = "${id}"\nkind = "sfx"\nprompt = "${id}"\nprovider_opts = { preset = "${preset}" }\nout = "sfx/${id}"\n`;
const PROCEDURAL = `schema = 1\noutput_root = "out"\n${SFX('coin', 'coin')}${SFX('jump', 'jump')}`;
// The lyria asset fails on the missing credential: the scratch HOME has no credentials file and no key is passed.
const MIXED = `schema = 1\noutput_root = "mixed"\n${SFX('coin', 'coin')}[[asset]]\nid = "theme"\nkind = "music"\nprovider = "lyria"\nprompt = "calm theme"\nduration_s = 10\nout = "music/theme"\n`;
const enableFake = (home) => write(join(home, '.config', 'audio-build', 'config.toml'), '[providers.fake]\nenabled = true\n');

test('GW-INT-003 audio-build plan and a free procedural build against the real CLI', { skip, timeout: TIMEOUT }, async () => {
  const { gw, cwd } = liveGateway({ prefix: 'gw-int003-' });
  write(join(cwd, 'sfx.toml'), PROCEDURAL);

  const plan = await gw.call('audio-build.plan', { manifest: 'sfx.toml' });
  assert.equal(plan.exit, 0, JSON.stringify(plan.envelope.error));
  assert.equal(plan.envelope.data.call.native.dialect, 'ab');
  assert.equal(plan.envelope.data.result.estimated_usd, 0);
  assert.deepEqual(plan.states.map((s) => [s.station, s.native, s.state]), [['coin', 'build', 'queued'], ['jump', 'build', 'queued']]);

  const build = await gw.call('audio-build.build', { manifest: 'sfx.toml' }, { mode: 'real', maxCostUsd: 0, approvals: ['audio-build.build'] });
  assert.equal(build.exit, 0, JSON.stringify(build.envelope.error));
  assert.equal(build.state, 'succeeded');
  assert.equal(build.envelope.data.result.built, 2);
  assert.ok(existsSync(join(cwd, 'out', 'sfx', 'coin.wav')));

  const again = await gw.call('audio-build.build', { manifest: 'sfx.toml' }, { mode: 'real', maxCostUsd: 0, approvals: ['audio-build.build'] });
  assert.equal(again.exit, 0);
  assert.equal(again.state, 'cached');
});

test('GW-INT-003 audio-build build with one failing asset is BUILD_PARTIAL with the report kept', { skip, timeout: TIMEOUT }, async () => {
  const { gw, cwd } = liveGateway({ prefix: 'gw-int003-' });
  write(join(cwd, 'mixed.toml'), MIXED);
  const r = await gw.call('audio-build.build', { manifest: 'mixed.toml' }, { mode: 'real', maxCostUsd: 0.5, approvals: ['audio-build.build'] });
  assert.equal(r.exit, 1);
  assert.equal(r.envelope.error.code, 'BUILD_PARTIAL');
  assert.equal(r.envelope.error.details.native.exit, 5);
  assert.equal(r.state, 'failed');
  assert.deepEqual(r.states.map((s) => [s.station, s.state]), [['coin', 'succeeded'], ['theme', 'failed']]);
  const report = r.envelope.error.details.result;
  assert.equal(report.built, 1); assert.equal(report.failed, 1);
  assert.equal(report.assets.find((a) => a.id === 'theme').error.code, 'missing_credential');
  assert.ok(existsSync(join(cwd, 'mixed', 'sfx', 'coin.wav')));
});

test('GW-INT-003 audio-build exit 3 is CREDENTIAL_MISSING, not NOT_FOUND', { skip, timeout: TIMEOUT }, async () => {
  const { gw } = liveGateway({ prefix: 'gw-int003-' });
  const r = await gw.call('audio-build.gen', { kind: 'music', prompt: 'calm theme', out: 'theme.wav', durationS: 5 }, { mode: 'real', maxCostUsd: 0.5, approvals: ['audio-build.gen'] });
  assert.equal(r.envelope.error.details.native.exit, 3);
  assert.equal(r.envelope.error.code, 'CREDENTIAL_MISSING');
  assert.equal(r.exit, 1);
});

test('GW-INT-003 audio-build gen mode fake needs the opt-in fake provider; offline is procedural', { skip, timeout: TIMEOUT }, async () => {
  const off = liveGateway({ prefix: 'gw-int003-' });
  const refused = await off.gw.call('audio-build.gen', { kind: 'sfx', prompt: 'zap', out: 'zap.wav' }, { mode: 'fake' });
  assert.equal(refused.envelope.error.code, 'UNSUPPORTED');
  assert.equal(refused.envelope.error.details.native.provider, 'fake');
  const offline = await off.gw.call('audio-build.gen', { kind: 'sfx', prompt: 'zap', out: 'zap.wav' }, { mode: 'offline' });
  assert.equal(offline.exit, 0, JSON.stringify(offline.envelope.error));
  assert.equal(offline.envelope.data.result.results[0].provenance.provider, 'procedural');

  const on = liveGateway({ prefix: 'gw-int003-', home: enableFake });
  const fake = await on.gw.call('audio-build.gen', { kind: 'sfx', prompt: 'zap', out: 'zap.wav' }, { mode: 'fake' });
  assert.equal(fake.exit, 0, JSON.stringify(fake.envelope.error));
  assert.equal(fake.envelope.data.result.results[0].provenance.provider, 'fake');
  assert.ok(existsSync(join(on.cwd, 'zap.wav')));
});

const ERRORS_PY = `import json, audio_build.errors as e
def walk(c):
    for s in c.__subclasses__():
        yield s
        yield from walk(s)
print(json.dumps({s.default_code: s.exit_code for s in [e.AudioBuildError, *walk(e.AudioBuildError)]}))`;

test('GW-INT-003 audio-build native error classes match the ab dialect and descriptor exit tables', { skip: uvSiblingSkip('audio-build-subsys'), timeout: TIMEOUT }, () => {
  const native = uvPython('audio-build-subsys', ERRORS_PY);
  const exits = registry.get('audio-build').exitCodes;
  assert.ok(Object.keys(native).length >= 10);
  for (const [code, exit] of Object.entries(native)) {
    assert.ok(ab.codeTable[code], `native code ${code} has no ab codeTable row`);
    assert.ok(ab.exitTable[exit], `native exit ${exit} has no ab exitTable row`);
    assert.ok(exit === 0 || exits[`exit:${exit}`], `native exit ${exit} has no descriptor exitCodes row`);
  }
  for (const [n, row] of Object.entries(ab.exitTable)) {
    assert.equal(exits[`exit:${n}`]?.code, row.code, `descriptor exit:${n}`);
    if (Object.values(native).includes(Number(n))) assert.ok(Object.entries(native).some(([c, e]) => e === Number(n) && ab.codeTable[c].code === row.code), `exit ${n} -> ${row.code} matches no native class`);
  }
  assert.equal(ab.exitTable[3].code, 'CREDENTIAL_MISSING');
  assert.equal(ab.exitTable[4].code, 'CONTENT_FILTERED');
});
