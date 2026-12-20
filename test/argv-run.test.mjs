import test from 'node:test';
import assert from 'node:assert/strict';
import { renderArgv, ArgvError } from '../src/argv.mjs';
import { runCommand, scrubEnv, argvProblem } from '../src/run.mjs';
import { redact } from '../src/redact.mjs';
import { FAKE } from './helpers.mjs';

const node = process.execPath;
const echo = (...a) => runCommand({ argv: [node, FAKE, 'echo', ...a], env: scrubEnv({ PATH: process.env.PATH }) }).then((r) => JSON.parse(r.stdout).data.argv);

test('GW-ARG-001 template rendering: literals, positionals, flags, switches, repeat, modeMap', () => {
  const t = ['run', { pos: 'm' }, { modeMap: { fake: ['--fake'], real: ['--real'] } }, { flag: '--stage', from: 's', repeat: true }, { flag: '--max-cost', from: 'c' }, { switch: '--dry-run', from: 'd' }, '--json'];
  assert.deepEqual(renderArgv(t, { m: 'a.yaml', s: ['x', 'y'], c: 2.5, d: true }, { mode: 'fake' }), ['run', 'a.yaml', '--fake', '--stage', 'x', '--stage', 'y', '--max-cost', '2.5', '--dry-run', '--json']);
  assert.deepEqual(renderArgv(t, { m: 'a.yaml', d: false }, { mode: 'real' }), ['run', 'a.yaml', '--real', '--json']);
  assert.deepEqual(renderArgv([{ jsonInput: true }, { json: 'o' }], { o: { a: 1 } }), ['{"o":{"a":1}}', '{"a":1}']);
});
test('GW-ARG-002 missing required positional is BAD_INPUT', () => {
  assert.throws(() => renderArgv([{ pos: 'm' }], {}), (e) => e instanceof ArgvError && e.code === 'BAD_INPUT');
});
test('GW-ARG-003 option injection: values starting with "-" are rejected unless join "=" or allowDash', () => {
  assert.throws(() => renderArgv([{ pos: 'm' }], { m: '--exec=rm' }), /option injection/);
  assert.throws(() => renderArgv([{ flag: '--prompt', from: 'p' }], { p: '-x' }), /option injection/);
  assert.deepEqual(renderArgv([{ flag: '--prompt', from: 'p', join: '=' }], { p: '-x' }), ['--prompt=-x']);
  assert.deepEqual(renderArgv([{ pos: 'm', allowDash: true }], { m: '-x' }), ['-x']);
  assert.deepEqual(renderArgv([{ pos: 'n' }], { n: -5 }), ['-5']);
});
test('GW-ARG-004 NUL bytes, oversize values and bad types are rejected', () => {
  assert.throws(() => renderArgv([{ pos: 'm' }], { m: 'a\0b' }), /NUL/);
  assert.throws(() => renderArgv([{ pos: 'm' }], { m: 'x'.repeat(40000) }), /too long/);
  assert.throws(() => renderArgv([{ pos: 'm' }], { m: { a: 1 } }), /string, number or boolean/);
  assert.equal(argvProblem([node, 'a\0']) !== null, true);
  assert.equal(argvProblem([]) !== null, true);
});
test('GW-ARG-005 shell metacharacters are passed verbatim, never interpreted', async () => {
  const nasty = ['$(touch /nonexistent/pwned)', '`id`', 'a; echo hi', 'a && b', 'a | b', '> out.txt', "it's \"quoted\"", '*', '~', '$HOME', 'line1\nline2', '\\'];
  assert.deepEqual(await echo(...nasty), nasty);
});
test('GW-RUN-001 timeout kills the process and reports timedOut', async () => {
  const r = await runCommand({ argv: [node, FAKE, 'sleep', '5000'], timeoutMs: 150, killGraceMs: 200, env: scrubEnv({ PATH: process.env.PATH }) });
  assert.equal(r.timedOut, true); assert.ok(r.durationMs < 3000);
});
test('GW-RUN-002 missing program yields spawnError ENOENT, not a throw', async () => {
  const r = await runCommand({ argv: ['definitely-not-a-program-xyz'], env: {} });
  assert.equal(r.spawnError.code, 'ENOENT');
});
test('GW-RUN-003 output cap kills runaway output', async () => {
  const r = await runCommand({ argv: [node, FAKE, 'big'], maxBytes: 1024 * 1024, env: scrubEnv({ PATH: process.env.PATH }) });
  assert.equal(r.truncated, true);
});
test('GW-RUN-004 abort signal cancels', async () => {
  const ac = new AbortController(); setTimeout(() => ac.abort(), 100);
  const r = await runCommand({ argv: [node, FAKE, 'sleep', '5000'], signal: ac.signal, killGraceMs: 200, env: scrubEnv({ PATH: process.env.PATH }) });
  assert.equal(r.aborted, true);
});
test('GW-RUN-005 scrubEnv passes only the allowlist; secrets only when allowed', () => {
  const parent = { PATH: '/bin', HOME: '/h', GEMINI_API_KEY: 'abcdefgh12345', FOO: 'bar', XDG_DATA_HOME: '/x', KEEP: '1' };
  assert.deepEqual(Object.keys(scrubEnv(parent, { pass: ['KEEP'] })).sort(), ['HOME', 'KEEP', 'PATH', 'XDG_DATA_HOME']);
  assert.equal(scrubEnv(parent, { secrets: ['GEMINI_API_KEY'], allowSecrets: true }).GEMINI_API_KEY, 'abcdefgh12345');
  assert.equal(scrubEnv(parent, { secrets: ['GEMINI_API_KEY'], allowSecrets: false }).GEMINI_API_KEY, undefined);
});
test('GW-SEC-001 redaction patterns and verbatim env secrets', () => {
  const t = 'k=AIzaSyA1234567890abcdefghijklmnop Bearer tok_abcdefghij url?api_key=zzzzzzzz1 sk-abcdefghijklmnopqrstuv {"password": "hunter22x"} mine:supersecretvalue';
  const r = redact(t, { env: { MY_API_KEY: 'supersecretvalue' } });
  for (const s of ['AIzaSyA12345', 'tok_abcdefghij', 'zzzzzzzz1', 'sk-abcdefgh', 'hunter22x', 'supersecretvalue']) assert.ok(!r.includes(s), s);
  assert.equal(redact('nothing secret here'), 'nothing secret here');
});
