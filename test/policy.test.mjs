import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createPolicy, spendFromEvents, utcDayStart, loadPolicyFile } from '../src/policy.mjs';
import { loadRegistry } from '../src/registry.mjs';
import { tmp } from './helpers.mjs';

const reg = loadRegistry();
const gp = reg.get('game-pipeline'), cap = (n) => gp.capabilities.find((c) => c.name === n);
const ev = (p, o) => p.evaluate({ service: gp, capability: cap(o.cap), input: o.input ?? { manifest: 'm.yaml' }, ...o });

test('GW-POL-001 read capability in default mode is allowed', () => {
  const dir = tmp(); const p = createPolicy({}, { cwd: dir });
  const v = ev(p, { cap: 'plan' }); assert.equal(v.allow, true); assert.equal(v.effective.mode, 'fake'); assert.equal(v.effective.risk, 'read');
});
test('GW-POL-002 unsupported mode is MODE_UNSUPPORTED; capabilities without modes reject a mode', () => {
  const p = createPolicy({}, { cwd: tmp() });
  assert.equal(p.evaluate({ service: reg.get('audio-build'), capability: reg.capability('audio-build', 'build'), input: { manifest: 'a.toml' } }).deny.code, 'MODE_UNSUPPORTED');
  assert.equal(ev(p, { cap: 'validate', mode: 'fake' }).deny.code, 'MODE_UNSUPPORTED');
});
test('GW-POL-003 policy allowModes restricts modes', () => {
  const p = createPolicy({ gw: 1, allowModes: ['fake', 'offline'] }, { cwd: tmp() });
  assert.equal(ev(p, { cap: 'plan', mode: 'real' }).deny.code, 'FORBIDDEN');
});
test('GW-POL-004 riskByMode escalates real to net; allowRisks can forbid it', () => {
  const dir = tmp();
  assert.equal(ev(createPolicy({}, { cwd: dir }), { cap: 'run', mode: 'real', approvals: ['*'], maxCostUsd: 5, estimatedUsd: 1 }).effective.risk, 'net');
  assert.equal(ev(createPolicy({ gw: 1, allowRisks: ['read', 'write', 'exec'] }, { cwd: dir }), { cap: 'run', mode: 'real', approvals: ['*'], maxCostUsd: 5, estimatedUsd: 1 }).deny.code, 'FORBIDDEN');
});
test('GW-POL-005 http/mcp surfaces only allow read+write by default', () => {
  const p = createPolicy({}, { cwd: tmp() });
  assert.equal(ev(p, { cap: 'run', surface: 'mcp' }).deny.code, 'FORBIDDEN');
  assert.equal(ev(p, { cap: 'plan', surface: 'http' }).allow, true);
  assert.equal(ev(createPolicy({ gw: 1, surfaceRisks: { mcp: ['read', 'write', 'exec'] } }, { cwd: tmp() }), { cap: 'run', surface: 'mcp' }).allow, true);
});
test('GW-POL-006 approval grants: exact, service wildcard, star', () => {
  const p = createPolicy({}, { cwd: tmp() }); const o = { cap: 'run', mode: 'real', maxCostUsd: 5, estimatedUsd: 1 };
  assert.equal(ev(p, o).deny.code, 'APPROVAL_REQUIRED');
  for (const g of ['game-pipeline.run', 'game-pipeline.*', '*']) assert.equal(ev(p, { ...o, approvals: [g] }).allow, true, g);
  assert.equal(ev(p, { ...o, approvals: ['game-pipeline.plan'] }).allow, false);
});
test('GW-POL-007 billable mode needs an explicit cap', () => {
  const p = createPolicy({}, { cwd: tmp() });
  const v = ev(p, { cap: 'run', mode: 'real', approvals: ['*'] }); assert.equal(v.deny.code, 'BUDGET_REQUIRED');
  assert.equal(ev(createPolicy({ gw: 1, budgets: { perCallUsd: 2 } }, { cwd: tmp() }), { cap: 'run', mode: 'real', approvals: ['*'], estimatedUsd: 1 }).allow, true);
});
test('GW-POL-008 estimate above the cap is BUDGET_EXCEEDED; below passes and patches the native cap', () => {
  const p = createPolicy({}, { cwd: tmp() }); const base = { cap: 'run', mode: 'real', approvals: ['*'] };
  const over = ev(p, { ...base, maxCostUsd: 1, estimatedUsd: 3 }); assert.equal(over.deny.code, 'BUDGET_EXCEEDED');
  const fine = ev(p, { ...base, maxCostUsd: 5, estimatedUsd: 3 }); assert.equal(fine.allow, true); assert.deepEqual(fine.effective.inputPatch, { maxCost: 5 });
  const tighter = ev(p, { ...base, input: { manifest: 'm.yaml', maxCost: 2 }, maxCostUsd: 5, estimatedUsd: 1 }); assert.deepEqual(tighter.effective.inputPatch, { maxCost: 2 });
});
test('GW-POL-009 run/factory/day budgets use remaining spend', () => {
  const p = createPolicy({ gw: 1, budgets: { perRunUsd: 10, perFactoryUsd: 100, perDayUsd: 20 } }, { cwd: tmp() });
  const base = { cap: 'run', mode: 'real', approvals: ['*'], maxCostUsd: 50, estimatedUsd: 4 };
  assert.equal(ev(p, { ...base, spend: { run: 1, factory: 1, day: 1 } }).allow, true);
  const d = ev(p, { ...base, spend: { run: 7, factory: 1, day: 1 } }); assert.equal(d.deny.code, 'BUDGET_EXCEEDED'); assert.equal(d.deny.details.scope, 'run');
  assert.equal(ev(p, { ...base, spend: { run: 0, factory: 0, day: 18 } }).deny.details.scope, 'day');
});
test('GW-POL-010 unknown cost reserves the cap, or is denied by policy', () => {
  const ab = reg.get('audio-build'), gen = ab.capabilities.find((c) => c.name === 'gen');
  const aa = reg.get('ai-audio'), gm = aa.capabilities.find((c) => c.name === 'generate-music');
  const req = { service: aa, capability: gm, input: { prompt: 'p', name: 'n', projectRoot: '.' }, mode: 'real', approvals: ['*'], maxCostUsd: 3 };
  const v = createPolicy({}, { cwd: tmp() }).evaluate(req); assert.equal(v.allow, true); assert.equal(v.effective.reserveUsd, 3);
  assert.equal(createPolicy({ gw: 1, unknownCost: 'deny' }, { cwd: tmp() }).evaluate(req).deny.code, 'COST_UNKNOWN');
  assert.ok(gen);
});
test('GW-POL-011 path confinement: outside root, traversal, symlink escape, NUL', () => {
  const dir = tmp(), outside = tmp('gw-out-'); mkdirSync(join(dir, 'ok'));
  symlinkSync(outside, join(dir, 'link'));
  const p = createPolicy({}, { cwd: dir });
  const m = (manifest) => ev(p, { cap: 'plan', input: { manifest } });
  assert.equal(m('ok/pipeline.yaml').allow, true);
  assert.equal(m('../x').deny.code, 'PATH_DENIED');
  assert.equal(m(join(outside, 'x.yaml')).deny.code, 'PATH_DENIED');
  assert.equal(m('link/x.yaml').deny.code, 'PATH_DENIED');
  assert.equal(m('a\0b').deny.code, 'PATH_DENIED');
});
test('GW-POL-012 array path fields are confined too', () => {
  const dir = tmp(); const p = createPolicy({}, { cwd: dir });
  const svc = { id: 's' }, c = { name: 'c', risk: 'read', inputSchema: { type: 'object', properties: { files: { type: 'array', items: { type: 'string', 'x-path': 'file' } } } } };
  assert.equal(p.evaluate({ service: svc, capability: c, input: { files: ['a', '/etc/passwd'] } }).deny.code, 'PATH_DENIED');
});
test('GW-POL-013 deny lists and allowServices', () => {
  const dir = tmp();
  assert.equal(ev(createPolicy({ gw: 1, denyServices: ['game-pipeline'] }, { cwd: dir }), { cap: 'plan' }).deny.code, 'FORBIDDEN');
  assert.equal(ev(createPolicy({ gw: 1, denyCapabilities: ['game-pipeline.plan'] }, { cwd: dir }), { cap: 'plan' }).deny.code, 'FORBIDDEN');
  assert.equal(ev(createPolicy({ gw: 1, allowServices: ['audio-build'] }, { cwd: dir }), { cap: 'plan' }).deny.code, 'FORBIDDEN');
});
test('GW-POL-014 hop depth limit prevents gateway loops', () => {
  const p = createPolicy({}, { cwd: tmp() });
  assert.equal(ev(p, { cap: 'plan', depth: 3 }).deny.code, 'LOOP_DETECTED');
  assert.equal(ev(p, { cap: 'plan', depth: 2 }).allow, true);
});
test('GW-POL-015 generic game-factory call always needs approval', () => {
  const gf = reg.get('game-factory'), c = gf.capabilities.find((x) => x.name === 'call');
  const p = createPolicy({}, { cwd: tmp() }); const req = { service: gf, capability: c, input: { capability: 'x.y', input: {} } };
  assert.equal(p.evaluate(req).deny.code, 'APPROVAL_REQUIRED');
  assert.equal(p.evaluate({ ...req, approvals: ['game-factory.call'] }).allow, true);
});
test('GW-POL-016 spendFromEvents sums cost events by scope; policy files are validated', () => {
  const dir = tmp(); const f = join(dir, 'e.jsonl');
  const line = (t, usd, run, factory = 'g') => JSON.stringify({ type: 'flx:cost.incurred', t, factory, run, cost: { usd } });
  writeFileSync(f, [line('2026-12-19T23:00:00.000Z', 1, 'r1'), line('2026-12-20T01:00:00.000Z', 2, 'r1'), line('2026-12-20T02:00:00.000Z', 4, 'r2'), line('2026-12-20T02:00:00.000Z', 8, 'r2', 'other'), 'not json', JSON.stringify({ type: 'gw:job.completed' })].join('\n'));
  assert.equal(spendFromEvents(f, { factory: 'g' }), 7);
  assert.equal(spendFromEvents(f, { factory: 'g', run: 'r1' }), 3);
  assert.equal(spendFromEvents(f, { sinceIso: utcDayStart(Date.parse('2026-12-20T12:00:00Z')) }), 14);
  assert.equal(spendFromEvents(join(dir, 'missing.jsonl')), 0);
  writeFileSync(join(dir, 'p.json'), JSON.stringify({ gw: 1, defaultMode: 'bogus' }));
  assert.throws(() => loadPolicyFile(join(dir, 'p.json')), /invalid policy/);
});

test('GW-POL-017 tightenOnly: an untrusted project policy keeps only settings at least as strict as the defaults', async () => {
  const { tightenOnly, DEFAULT_POLICY } = await import('../src/policy.mjs');
  const dir = tmp(); mkdirSync(join(dir, 'sub'));
  const wide = { gw: 1, defaultMode: 'real', allowModes: ['fake', 'real'], allowRisks: ['read', 'net'], surfaceRisks: { http: ['read', 'exec'], mcp: ['read'] },
    approval: { modes: [], risks: ['net', 'exec'], capabilities: ['x.*'] }, roots: ['sub', '/'], budgets: { perCallUsd: 1000, perDayUsd: 5 },
    allowRemoteHttp: true, maxDepth: 9, unknownCost: 'deny', allowServices: ['game-pipeline'], denyServices: ['a'], denyCapabilities: ['b.c'], routes: { 'x.y': ['a'] } };
  const { doc, ignored } = tightenOnly(wide, { cwd: dir });
  assert.deepEqual(ignored.map((i) => i.field).sort(), ['allowRemoteHttp', 'approval.modes', 'budgets.perCallUsd', 'defaultMode', 'maxDepth', 'roots', 'surfaceRisks.http'].sort());
  assert.deepEqual(doc, { gw: 1, allowModes: ['fake', 'real'], allowRisks: ['read', 'net'], surfaceRisks: { mcp: ['read'] }, approval: { risks: ['net', 'exec'], capabilities: ['x.*'] },
    budgets: { perDayUsd: 5 }, unknownCost: 'deny', allowServices: ['game-pipeline'], denyServices: ['a'], denyCapabilities: ['b.c'], routes: { 'x.y': ['a'] } });
  const strict = { gw: 1, defaultMode: 'fake', roots: ['sub', '.'], allowRemoteHttp: false, maxDepth: 2, approval: { modes: ['real', 'offline'] } };
  assert.deepEqual(tightenOnly(strict, { cwd: dir }), { doc: strict, ignored: [] });
  symlinkSync('/', join(dir, 'escape'));
  assert.deepEqual(tightenOnly({ gw: 1, roots: ['escape'] }, { cwd: dir }).ignored.map((i) => i.field), ['roots']);
  // the narrowed result never widens: every default check still applies
  const p = createPolicy(doc, { cwd: dir });
  assert.equal(p.doc.defaultMode, DEFAULT_POLICY.defaultMode); assert.equal(p.doc.allowRemoteHttp, false); assert.deepEqual(p.doc.surfaceRisks.http, DEFAULT_POLICY.surfaceRisks.http);
  assert.deepEqual(p.roots, [realpathSync(dir)]);
});
