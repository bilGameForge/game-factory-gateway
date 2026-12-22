import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { main, parseArgs, VERSION } from '../src/cli.mjs';
import { ROOT, FIXTURE_DIR, fakeEnv, tmp } from './helpers.mjs';

const SERVICES = join(FIXTURE_DIR, 'services');
async function gw(args, { env = {}, cwd } = {}) {
  let out = '', err = '';
  const dir = cwd ?? tmp();
  const exit = await main(args, { env: fakeEnv(env), cwd: dir, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } });
  let json; try { json = JSON.parse(out); } catch { /* human output */ }
  return { exit, out, err, json, dir };
}
const fake = (args, o) => gw(['--services-dir', SERVICES, '--json', ...args], o);

test('GW-CLI-001 every --json result is a full envelope with the four keys', async () => {
  for (const args of [['services'], ['describe', 'fake'], ['describe', 'fake.echo'], ['call', 'fake.echo', '--no-events'], ['mechanics'], ['health', 'fake']]) {
    const r = await fake(args);
    assert.equal(Object.keys(r.json).sort().join(), 'data,error,next,ok', args.join(' '));
    assert.equal(r.exit, r.json.ok ? 0 : r.exit);
  }
});
test('GW-CLI-002 services lists the registry; builtin starter descriptors are all present', async () => {
  const r = await gw(['services', '--json']);
  assert.equal(r.exit, 0);
  assert.deepEqual(r.json.data.services.map((s) => s.id).sort(), ['ai-audio', 'audio-build', 'game-factory', 'game-pipeline']);
});
test('GW-CLI-003 describe: service, capability, unknown service and capability (exit 3)', async () => {
  assert.equal((await fake(['describe', 'fake'])).json.data.id, 'fake');
  const c = await fake(['describe', 'fake.echo']); assert.equal(c.json.data.name, 'echo'); assert.ok(c.json.data.argv);
  assert.equal((await fake(['describe', 'nope'])).exit, 3);
  const u = await fake(['describe', 'fake.nope']); assert.equal(u.exit, 3); assert.equal(u.json.error.code, 'UNKNOWN_CAPABILITY');
  assert.equal((await fake(['describe'])).exit, 2);
});
test('GW-CLI-004 call: success, usage errors (exit 2), unknown service (exit 3)', async () => {
  const r = await fake(['call', 'fake.echo', '--input', '{"text":"hi"}', '--no-events']);
  assert.equal(r.exit, 0); assert.equal(r.json.data.call.service, 'fake');
  assert.equal((await fake(['call'])).exit, 2);
  assert.equal((await fake(['call', 'fake.echo', '--input', '{nope'])).exit, 2);
  assert.equal((await fake(['call', 'fake.echo', '--input', '[1]'])).exit, 2);
  assert.equal((await fake(['call', 'fake.echo', '--mode', 'turbo'])).exit, 2);
  assert.equal((await fake(['call', 'fake.echo', '--max-cost', '-1'])).exit, 2);
  assert.equal((await fake(['call', 'nope.x'])).exit, 3);
});
test('GW-CLI-005 call --input @file reads JSON from a file relative to cwd', async () => {
  const dir = tmp(); writeFileSync(join(dir, 'in.json'), '{"text":"from file"}');
  const r = await fake(['call', 'fake.echo', '--input', '@in.json', '--no-events'], { cwd: dir });
  assert.equal(r.exit, 0);
  assert.equal((await fake(['call', 'fake.echo', '--input', '@missing.json'], { cwd: dir })).exit, 2);
});
test('GW-CLI-006 billable call without approval or cap is denied with a hint (exit 1/2), with approval+cap succeeds', async () => {
  const denied = await fake(['call', 'fake.spend', '--mode', 'real', '--input', '{"est":"0.1"}', '--no-events']);
  assert.equal(denied.json.ok, false); assert.equal(denied.json.error.code, 'APPROVAL_REQUIRED'); assert.ok(denied.json.next.length);
  const allowed = await fake(['call', 'fake.spend', '--mode', 'real', '--input', '{"est":"0.1"}', '--approve', 'fake.spend', '--max-cost', '1', '--no-events']);
  assert.equal(allowed.exit, 0, JSON.stringify(allowed.json));
  const viaEnv = await fake(['call', 'fake.spend', '--mode', 'real', '--input', '{"est":"0.1"}', '--max-cost', '1', '--no-events'], { env: { GW_APPROVE: 'fake.*' } });
  assert.equal(viaEnv.exit, 0);
});
test('GW-CLI-007 health: up exits 0; down exits 1 with SERVICE_DOWN', async () => {
  assert.equal((await fake(['health', 'fake'])).exit, 0);
  const down = await fake(['health', 'fake'], { env: { FAKE_SERVICE_CMD: '["definitely-not-installed-xyz"]' } });
  assert.equal(down.exit, 1); assert.equal(down.json.error.code, 'SERVICE_DOWN');
});
test('GW-CLI-008 plan: executes nothing, exit 0 with verdicts; cycle exit 2; missing file exit 3; bad JSON exit 2', async () => {
  const dir = tmp();
  const doc = { flx: 1, kind: 'flx.factory', id: 'f', stations: [{ id: 'a', machine: { service: 'fake', capability: 'echo' } }, { id: 'b' }], edges: [{ id: 'e1', type: 'flx:dataflow', from: 'a.out', to: 'b.in' }] };
  writeFileSync(join(dir, 'f.json'), JSON.stringify(doc));
  const r = await fake(['plan', 'f.json'], { cwd: dir });
  assert.equal(r.exit, 0); assert.deepEqual(r.json.data.order, ['a', 'b']);
  assert.equal(existsSync(join(dir, '.flx')), false, 'plan must not write events');
  const cyc = { ...doc, edges: [...doc.edges, { id: 'e2', type: 'flx:dataflow', from: 'b.out', to: 'a.in' }] };
  writeFileSync(join(dir, 'c.json'), JSON.stringify(cyc));
  assert.equal((await fake(['plan', 'c.json'], { cwd: dir })).exit, 2);
  assert.equal((await fake(['plan', 'missing.json'], { cwd: dir })).exit, 3);
  writeFileSync(join(dir, 'bad.json'), '{x');
  assert.equal((await fake(['plan', 'bad.json'], { cwd: dir })).exit, 2);
  assert.equal((await fake(['plan'])).exit, 2);
});
test('GW-CLI-009 mechanics: index, concept lookup (bare or gm: prefix), unknown (3), malformed (2); services --gm filters', async () => {
  const idx = await gw(['mechanics', '--json']);
  assert.equal(idx.exit, 0); assert.ok(idx.json.data.concepts.some((c) => c.concept === 'gm:action.defense.parry'));
  const a = await gw(['mechanics', 'parry', '--json']), b = await gw(['mechanics', 'gm:action.defense.parry', '--json']);
  assert.deepEqual(a.json.data, b.json.data);
  assert.ok(a.json.data.providers.some((p) => p.service === 'game-factory' && p.capability === 'combat3d.validate'));
  assert.equal(a.json.data.concept, 'gm:action.defense.parry');
  const parent = await gw(['mechanics', 'action.defense', '--json']); // hierarchy expansion
  assert.ok(parent.json.data.providers.some((p) => p.via === 'gm:action.defense.block'));
  assert.equal((await gw(['mechanics', 'no_such_concept', '--json'])).exit, 3);
  assert.equal((await gw(['mechanics', 'action.offense.finisher', '--json'])).exit, 3); // known concept, nobody implements it
  assert.equal((await gw(['mechanics', 'Bad Concept!', '--json'])).exit, 2);
  const only = await gw(['services', '--gm', 'parry', '--json']);
  assert.deepEqual(only.json.data.services.map((s) => s.id), ['game-factory']);
});
test('GW-CLI-010 serve and mcp: usage errors exit 2; serve starts on loopback and stops cleanly', async () => {
  assert.equal((await gw(['serve', '--bind', '0.0.0.0', '--json'])).exit, 2);
  assert.equal((await gw(['serve', '--port', 'x', '--json'])).exit, 2);
  assert.equal((await gw(['serve', 'extra', '--json'])).exit, 2);
  assert.equal((await gw(['mcp', 'extra', '--json'])).exit, 2);
  const ac = new AbortController(); let out = '', url, status;
  const exit = await main(['--services-dir', SERVICES, 'serve', '--port', '0', '--json', '--no-events'], {
    env: fakeEnv(), cwd: tmp(), stdout: (s) => { out += s; }, stderr: () => {}, signal: ac.signal,
    onReady: (s) => { url = s.url; fetch(`${s.url}/v1/services`).then((r) => { status = r.status; }, () => {}).finally(() => ac.abort()); },
  });
  assert.equal(exit, 0);
  assert.equal(status, 200);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(JSON.parse(out).data.url, url);
});
test('GW-CLI-011 usage: no args/--help print usage (exit 0); unknown command and unknown option exit 2', async () => {
  assert.match((await gw([])).out, /gw <command>/);
  assert.match((await gw(['--help'])).out, /Exit codes/);
  assert.equal((await gw(['--version'])).out.trim(), VERSION);
  assert.equal((await gw(['frobnicate', '--json'])).exit, 2);
  const o = await gw(['services', '--bogus', '--json']); assert.equal(o.exit, 2); assert.equal(o.json.error.code, 'BAD_INPUT');
  assert.equal((await gw(['call', 'x.y', '--input'])).exit, 2);
});
test('GW-CLI-012 parseArgs: repeated and comma-separated --approve, inline = values', () => {
  const p = parseArgs(['call', 'a.b', '--approve', 'x.y,z.*', '--approve=q.r', '--max-cost=2']);
  assert.deepEqual(p.flags.approve, ['x.y', 'z.*', 'q.r']); assert.equal(p.flags['max-cost'], '2');
});
test('GW-CLI-013 project descriptors are skipped unless --trust-project; skipped ones produce a warning', async () => {
  const dir = tmp(); mkdirSync(join(dir, '.gw', 'services'), { recursive: true });
  const d = JSON.parse(readFileSync(join(SERVICES, 'fake.service.json'), 'utf8')); d.id = 'projsvc';
  writeFileSync(join(dir, '.gw', 'services', 'projsvc.service.json'), JSON.stringify(d));
  const a = await gw(['services', '--json'], { cwd: dir });
  assert.ok(!a.json.data.services.some((s) => s.id === 'projsvc'));
  const b = await gw(['services', '--json', '--trust-project'], { cwd: dir });
  assert.ok(b.json.data.services.some((s) => s.id === 'projsvc'));
  const human = await gw(['services'], { cwd: dir }); assert.match(human.err, /skipped/);
});
test('GW-CLI-014 events are written under --flx-dir; --no-events writes nothing', async () => {
  const dir = tmp();
  await fake(['call', 'fake.echo', '--flx-dir', join(dir, 'flx'), '--factory', 'pawfall']);
  const file = join(dir, 'flx', 'events', 'gateway.jsonl');
  assert.ok(existsSync(file));
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((e) => e.type), ['gw:job.dispatched', 'gw:job.completed']);
  assert.ok(lines.every((e) => e.factory === 'pawfall'));
  const dir2 = tmp(); await fake(['call', 'fake.echo', '--flx-dir', join(dir2, 'flx'), '--no-events']);
  assert.equal(existsSync(join(dir2, 'flx')), false);
});
test('GW-CLI-015 bin/gw as a real process: exit code and stdout JSON', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'bin', 'gw'), 'describe', 'nope', '--services-dir', SERVICES, '--json'], { encoding: 'utf8', env: fakeEnv(), cwd: tmp() });
  assert.equal(r.status, 3); assert.equal(JSON.parse(r.stdout).error.code, 'UNKNOWN_SERVICE');
  const ok = spawnSync(process.execPath, [join(ROOT, 'bin', 'gw'), 'services', '--json'], { encoding: 'utf8', env: fakeEnv(), cwd: tmp() });
  assert.equal(ok.status, 0);
});

test('GW-CLI-018 a project gw.policy.json may only tighten unless --trust-project or named by --policy / GW_POLICY', async () => {
  const dir = tmp(); const outside = join(tmp(), 'x.txt');
  writeFileSync(join(dir, 'gw.policy.json'), JSON.stringify({ gw: 1, roots: ['/'], denyCapabilities: ['fake.notfound'] }));
  const call = (extra, env) => gw(['--services-dir', SERVICES, '--json', '--no-events', 'call', 'fake.paths', '--input', JSON.stringify({ out: outside }), ...extra], { cwd: dir, env });
  assert.equal((await call([])).json.error.code, 'PATH_DENIED');
  assert.equal((await gw(['--services-dir', SERVICES, '--json', '--no-events', 'call', 'fake.notfound'], { cwd: dir })).json.error.code, 'FORBIDDEN'); // tightening still applies
  const w = await gw(['--services-dir', SERVICES, '--json', 'services'], { cwd: dir });
  assert.ok(w.json.data.warnings.some((x) => /gw\.policy\.json: ignored roots/.test(x)));
  assert.match((await gw(['--services-dir', SERVICES, 'services'], { cwd: dir })).err, /ignored roots/);
  assert.equal((await call(['--trust-project'])).exit, 0);
  assert.equal((await call(['--policy', 'gw.policy.json'])).exit, 0);
  assert.equal((await call([], { GW_POLICY: join(dir, 'gw.policy.json') })).exit, 0);
});
