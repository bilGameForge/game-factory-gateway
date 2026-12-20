import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createMcpServer, toolName } from '../src/mcp.mjs';
import { createGateway } from '../src/gateway.mjs';
import { loadRegistry } from '../src/registry.mjs';
import { ROOT, FIXTURE_DIR, fakeEnv, fakeGateway, fakeRegistry, tmp } from './helpers.mjs';

const server = (o = {}) => createMcpServer({ gw: fakeGateway({ surface: 'mcp', events: false, ...o }).gw, version: '9.9.9' });
let seq = 0;
const rpc = (s, method, params) => s.handle({ jsonrpc: '2.0', id: ++seq, method, ...(params ? { params } : {}) });
const call = async (s, name, args) => (await rpc(s, 'tools/call', { name, arguments: args })).result;
const envOf = (r) => JSON.parse(r.content[0].text);
const DISCOVERY = ['gw_call', 'gw_describe', 'gw_health', 'gw_mechanics', 'gw_plan', 'gw_services'];

test('GW-MCP-001 initialize and tools/list: discovery tools plus one tool per mcp-callable capability', async () => {
  const s = server();
  const init = (await rpc(s, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.deepEqual(init.serverInfo, { name: 'game-factory-gateway', version: '9.9.9' });
  assert.ok(init.capabilities.tools);
  assert.equal((await rpc(s, 'initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18');
  const tools = (await rpc(s, 'tools/list')).result.tools;
  const names = tools.map((t) => t.name);
  for (const d of DISCOVERY) assert.ok(names.includes(d), d);
  const expected = fakeRegistry().get('fake').capabilities.filter((c) => ['read', 'write'].includes(c.risk)).map((c) => toolName('fake', c));
  assert.deepEqual(names.filter((n) => !DISCOVERY.includes(n)).sort(), expected.sort());
  for (const t of tools) { assert.match(t.name, /^[A-Za-z0-9_-]{1,64}$/); assert.equal(t.inputSchema.type, 'object'); }
  assert.equal(toolName('game-factory', { name: 'combat3d.validate' }), 'game-factory__combat3d_validate');
  assert.equal(toolName('x', { name: 'y', tool: 'custom' }), 'custom');
});

test('GW-MCP-002 tool results are envelopes with isError derived from ok', async () => {
  const s = server();
  const good = await call(s, 'fake__echo', { text: 'hi' });
  assert.equal(good.isError, false);
  assert.equal(envOf(good).ok, true);
  assert.deepEqual(good.structuredContent, envOf(good));
  assert.equal(envOf(good).data.call.service, 'fake');
  const bad = await call(s, 'fake__notfound', {});
  assert.equal(bad.isError, true);
  assert.equal(envOf(bad).ok, false);
  const desc = await call(s, 'gw_describe', { target: 'fake.echo' });
  assert.equal(desc.isError, false); assert.equal(envOf(desc).data.name, 'echo');
  const missing = await call(s, 'gw_describe', {});
  assert.equal(missing.isError, true); assert.equal(envOf(missing).error.code, 'BAD_INPUT');
  const typo = await call(s, 'gw_services', { gmm: 'parry' });
  assert.equal(envOf(typo).error.code, 'BAD_INPUT');
  assert.equal(envOf(await call(s, 'gw_call', { target: 'fake.echo', input: [1] })).error.code, 'BAD_INPUT');
  assert.equal(envOf(await call(s, 'gw_call', { target: 'fake.echo', mode: 'turbo' })).error.code, 'BAD_INPUT');
});

test('GW-MCP-003 exec and net capabilities are not exposed by default and are refused through gw_call', async () => {
  const s = server();
  const names = (await rpc(s, 'tools/list')).result.tools.map((t) => t.name);
  assert.ok(!names.includes('fake__spend'));
  const viaCall = await call(s, 'gw_call', { target: 'fake.spend', input: {} });
  assert.equal(viaCall.isError, true); assert.equal(envOf(viaCall).error.code, 'FORBIDDEN');
  assert.equal((await rpc(s, 'tools/call', { name: 'fake__spend', arguments: {} })).error.code, -32602);
  const widened = server({ policy: { surfaceRisks: { mcp: ['read', 'write', 'exec'] } } });
  assert.ok((await rpc(widened, 'tools/list')).result.tools.some((t) => t.name === 'fake__spend'));
});

test('GW-MCP-004 an approve argument is not accepted by any tool', async () => {
  const s = server({ approvals: [] });
  const tools = (await rpc(s, 'tools/list')).result.tools;
  for (const t of tools) assert.ok(!t.inputSchema.properties?.approve, t.name);
  for (const [name, args] of [['gw_call', { target: 'fake.echo', approve: ['*'] }], ['fake__echo', { approve: '*' }], ['gw_plan', { factory: {}, approve: '*' }]]) {
    const r = await call(s, name, args);
    assert.equal(r.isError, true, name); assert.equal(envOf(r).error.code, 'BAD_INPUT'); assert.match(envOf(r).error.message, /approve/);
  }
});

test('GW-MCP-005 proposed capabilities are listed as proposed and fail with UNSUPPORTED', async () => {
  const registry = loadRegistry({ dirs: [{ path: join(ROOT, 'services'), trust: 'builtin' }] });
  const s = createMcpServer({ gw: createGateway({ registry, cwd: tmp(), env: fakeEnv(), events: false, surface: 'mcp' }) });
  const t = (await rpc(s, 'tools/list')).result.tools.find((x) => x.name === 'game-factory__mechanics_catalog');
  assert.ok(t, 'proposed capability is listed');
  assert.match(t.description, /^\[proposed\] /);
  const r = await call(s, 'game-factory__mechanics_catalog', {});
  assert.equal(r.isError, true); assert.equal(envOf(r).error.code, 'UNSUPPORTED');
});

test('GW-MCP-006 malformed JSON-RPC and unknown methods return protocol errors without crashing', async () => {
  const s = server();
  assert.equal((await s.handleLine('{not json')).error.code, -32700);
  assert.equal((await s.handleLine('{not json')).id, null);
  assert.equal((await s.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).error.code, -32600);
  assert.equal((await s.handle({ id: 2, method: 'ping' })).error.code, -32600);
  assert.equal((await s.handle({ jsonrpc: '2.0', id: { x: 1 }, method: 'ping' })).error.code, -32600);
  assert.equal((await s.handle('hello')).error.code, -32600);
  assert.equal((await rpc(s, 'resources/list')).error.code, -32601);
  assert.equal((await rpc(s, 'tools/call', {})).error.code, -32602);
  assert.equal((await rpc(s, 'tools/call', { name: 'nope' })).error.code, -32602);
  assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(await s.handleLine('   '), null);
  assert.deepEqual((await rpc(s, 'ping')).result, {});
});

test('GW-MCP-007 gw mcp over real stdio: stdout carries only protocol messages', async () => {
  const child = spawn(process.execPath, [join(ROOT, 'bin', 'gw'), 'mcp', '--services-dir', join(FIXTURE_DIR, 'services'), '--no-events'], { cwd: tmp(), env: fakeEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fake__echo', arguments: { text: 'over stdio' } } },
  ];
  child.stdin.end(`${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  const code = await new Promise((r) => child.on('close', r));
  assert.equal(code, 0);
  const msgs = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(msgs.map((m) => m.id).sort(), [1, 2]);
  const r = msgs.find((m) => m.id === 2).result;
  assert.equal(r.isError, false);
  assert.ok(JSON.parse(r.content[0].text).data.result.argv.includes('over stdio'));
});
