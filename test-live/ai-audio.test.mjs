import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { liveGateway, skipReason, write, registry, uvSiblingSkip, uvPython, TIMEOUT } from './live.mjs';
import * as aa from '../src/dialects/aa.mjs';

const skip = skipReason('ai-audio');
const MUSIC = { prompt: 'calm theme', name: 'theme', projectRoot: 'game', durationSeconds: 5 };

test('GW-INT-004 ai-audio generate-music in fake mode against the real CLI; a native error on stderr is parsed', { skip, timeout: TIMEOUT }, async () => {
  const { gw, cwd } = liveGateway({ prefix: 'gw-int004-' });
  write(join(cwd, 'game', 'project.godot'), 'config_version=5\n');

  const r = await gw.call('ai-audio.generate-music', MUSIC, { mode: 'fake' });
  assert.equal(r.exit, 0, JSON.stringify(r.envelope.error));
  assert.equal(r.envelope.data.call.native.dialect, 'aa');
  const out = r.envelope.data.result;
  assert.equal(out.res_path, 'res://assets/audio/music/bgm_theme_full.wav');
  assert.equal(out.duration_seconds, 5);
  assert.ok(existsSync(out.output_path) && out.output_path.startsWith(cwd));
  assert.ok(existsSync(`${out.output_path}.import`));

  const again = await gw.call('ai-audio.generate-music', MUSIC, { mode: 'fake' });
  assert.equal(again.exit, 2);
  assert.equal(again.envelope.error.code, 'BAD_INPUT');
  assert.equal(again.envelope.error.details.native.exit, 2);
  assert.equal(again.envelope.error.details.native.code, 'VALIDATION_ERROR');
  assert.equal(again.envelope.error.details.native.details.field, 'overwrite');
  assert.match(again.envelope.error.message, /already exists/);

  const over = await gw.call('ai-audio.generate-music', { ...MUSIC, overwrite: true }, { mode: 'fake' });
  assert.equal(over.exit, 0, JSON.stringify(over.envelope.error));
});

test('GW-INT-004 ai-audio EXIT_CODES match the aa dialect and descriptor exit tables', { skip: uvSiblingSkip('ai-audio-pipeline'), timeout: TIMEOUT }, () => {
  const native = uvPython('ai-audio-pipeline', 'import json; from ai_audio_pipeline.errors import EXIT_CODES; print(json.dumps(EXIT_CODES))');
  const exits = registry.get('ai-audio').exitCodes;
  assert.deepEqual(Object.keys(native).sort(), Object.keys(aa.codeTable).sort());
  for (const [code, exit] of Object.entries(native)) {
    assert.equal(aa.exitTable[exit]?.code, aa.codeTable[code].code, `${code} exits ${exit}`);
    assert.equal(exits[`exit:${exit}`]?.code, aa.codeTable[code].code, `descriptor exit:${exit}`);
  }
  assert.equal(aa.exitTable[3].code, 'PATH_DENIED');
  assert.equal(aa.exitTable[4].code, 'BACKEND_UNAVAILABLE');
});
