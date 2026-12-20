import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalise, DIALECTS } from '../src/dialects/index.mjs';
import { exitCodeFor, CODE_EXIT } from '../src/envelope.mjs';
import { FIXTURE_DIR, ROOT } from './helpers.mjs';

const prefix = { gf: 'GW-DLG-GF', gp: 'GW-DLG-GP', ab: 'GW-DLG-AB', aa: 'GW-DLG-AA' };
for (const d of Object.keys(prefix)) {
  const cases = JSON.parse(readFileSync(join(FIXTURE_DIR, 'dialects', `${d}.json`), 'utf8'));
  cases.forEach((c, i) => {
    test(`${prefix[d]}-${String(i + 1).padStart(3, '0')} ${d}: ${c.name}`, () => {
      const n = normalise(d, { stderr: '', ...c.raw }, { service: 'svc', exitCodes: {} });
      const e = c.expect, env = n.envelope;
      assert.equal(env.ok, e.ok); assert.equal(n.exit, e.exit);
      assert.equal(Object.keys(env).sort().join(), 'data,error,next,ok');
      if (e.ok) { assert.equal(env.error, null); if (e.data) assert.deepEqual(env.data, e.data); if (e.next) assert.deepEqual(env.next, e.next); }
      else { assert.equal(env.data, null); assert.equal(env.error.code, e.code); assert.equal(exitCodeFor(env) === n.exit || d === 'gf' || d === 'gp', true); }
      if (e.nativeExit !== undefined) assert.equal(env.error.details.native.exit, e.nativeExit);
      if (e.nativeCode !== undefined) assert.equal(env.error.details.native.code, e.nativeCode);
      if (e.retryable !== undefined) assert.equal(n.retryable, e.retryable);
      if (e.mayBill !== undefined) assert.equal(n.mayBill, e.mayBill);
      if (e.state) assert.equal(n.state, e.state);
      if (e.states) assert.deepEqual(n.states.map((s) => [s.station, s.state]), e.states);
      if (e.costUsd !== undefined) assert.equal(n.costUsd, e.costUsd);
      if (e.warnings) assert.deepEqual(n.warnings, e.warnings);
      if (e.hasResult) assert.ok(env.error.details.result);
      if (e.noSubstring) assert.ok(!JSON.stringify(env).includes(e.noSubstring));
    });
  });
}
test('GW-DLG-000 common failures: ENOENT, timeout, abort, truncation, signal, bad argv', () => {
  const f = (raw) => normalise('gp', { exitCode: null, stdout: '', stderr: '', ...raw }, { service: 's', timeoutMs: 50 });
  assert.equal(f({ spawnError: { code: 'ENOENT', message: 'x' } }).exit, 3);
  assert.equal(f({ spawnError: { code: 'ENOENT', message: 'x' } }).envelope.error.code, 'SERVICE_NOT_FOUND');
  assert.equal(f({ spawnError: { code: 'EARGV', message: 'x' } }).exit, 2);
  assert.equal(f({ spawnError: { code: 'EACCES', message: 'x' } }).envelope.error.code, 'SPAWN_FAILED');
  const t = f({ timedOut: true }); assert.equal(t.envelope.error.code, 'TIMEOUT'); assert.equal(t.retryable, true);
  const a = f({ aborted: true }); assert.equal(a.state, 'cancelled');
  assert.equal(f({ truncated: true }).envelope.error.code, 'OUTPUT_TRUNCATED');
  assert.equal(f({ signal: 'SIGSEGV' }).envelope.error.code, 'KILLED_BY_SIGNAL');
});
test('GW-DLG-005 descriptor exitCodes override dialect tables', () => {
  const n = normalise('bare', { exitCode: 9, stdout: '', stderr: 'x' }, { service: 's', exitCodes: { 'exit:9': { code: 'CONFLICT' } } });
  assert.equal(n.envelope.error.code, 'CONFLICT'); assert.equal(n.exit, 4);
});
test('GW-DLG-006 bare dialect wraps text and JSON stdout', () => {
  assert.deepEqual(normalise('bare', { exitCode: 0, stdout: 'hello\n' }, {}).envelope.data, { text: 'hello' });
  assert.deepEqual(normalise('bare', { exitCode: 0, stdout: '{"a":1}' }, {}).envelope.data, { a: 1 });
});
test('GW-DLG-007 every gateway code in a dialect table has a defined exit in 0..4', () => {
  for (const d of Object.values(DIALECTS)) for (const t of [d.codeTable, d.exitTable]) for (const row of Object.values(t)) { const x = row.exit ?? CODE_EXIT[row.code] ?? 1; assert.ok(x >= 1 && x <= 4, `${d.id} ${row.code}`); }
});
test('GW-DLG-008 SPEC/03 documents every native code and exit of every dialect (drift guard)', () => {
  const spec = readFileSync(join(ROOT, 'SPEC', '03-dialects-and-normalisation.md'), 'utf8');
  for (const d of Object.values(DIALECTS)) {
    for (const k of Object.keys(d.codeTable)) assert.ok(spec.includes(`\`${k}\``), `SPEC/03 lacks ${d.id} native code ${k}`);
    for (const row of Object.values(d.codeTable)) assert.ok(spec.includes(`\`${row.code}\``), `SPEC/03 lacks gateway code ${row.code}`);
  }
  assert.ok(readdirSync(join(ROOT, 'SPEC')).includes('03-dialects-and-normalisation.md'));
});
