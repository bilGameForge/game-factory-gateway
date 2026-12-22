import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, PassThrough } from 'node:stream';
import { fakeGateway, fakeEnv, tmp } from './helpers.mjs';
import { inputProblem, MAX_INPUT_BYTES, MAX_INPUT_DEPTH } from '../src/input-guard.mjs';
import { argvProblem, MAX_ARGV_ITEMS } from '../src/run.mjs';
import { createHttpHandler } from '../src/http.mjs';
import { createMcpServer, serveStdio } from '../src/mcp.mjs';
import { main } from '../src/cli.mjs';

// Seeded generator (mulberry32) so a failing case can be replayed from its seed.
const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const KEYS = ['__proto__', 'constructor', 'prototype', 'text', 'n', 'files', 'dry', 'out', 'doc', 'ms', 'toString', 'valueOf', '', '-x'];
const STRS = ['', '-', '--evil', 'a\u0000b', '../../etc/passwd', 'x'.repeat(40000), '\u202e', 'Bearer abc', '{"a":1}'];
const PROTO = /"__proto__"|"constructor":\{[^{}]*"prototype"/;
function hostileJson(r) {
  const pick = (a) => a[Math.floor(r() * a.length)];
  const val = (d) => {
    const x = r();
    if (d > 6 || x < 0.35) return JSON.stringify(pick([null, true, false, 0, -1, 1e308, 3.5, 2 ** 53 + 1, ...STRS]));
    if (x < 0.6) return `[${Array.from({ length: Math.floor(r() * 4) }, () => val(d + 1)).join(',')}]`;
    return `{${Array.from({ length: Math.floor(r() * 5) }, () => `${JSON.stringify(pick(KEYS))}:${val(d + 1)}`).join(',')}}`;
  };
  const y = r();
  if (y < 0.1) { const n = 1 + Math.floor(r() * 5000); return `{"doc":${'['.repeat(n)}${']'.repeat(n)}}`; }
  if (y < 0.2) return `{"__proto__":{"text":"--evil"},"doc":{"constructor":{"prototype":{"polluted":1}}}}`;
  if (y < 0.25) return `{"files":${JSON.stringify(Array.from({ length: 5000 }, () => 'a'))}}`;
  return `{"doc":${val(0)},"text":${val(3)}}`;
}
const CAPS = ['echo', 'echo-pos', 'paths', 'json', 'json-all', 'notfound', 'nope'];
const fakeReq = (method, url, body) => Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url, headers: { host: '127.0.0.1', ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}) } });
const fakeRes = () => ({ status: 0, body: '', headersSent: false, writeHead(s) { this.status = s; this.headersSent = true; }, end(b) { this.body = b ?? ''; }, write() {} });

test('GW-SEC-002 input guard: __proto__ / constructor.prototype keys, nesting depth and value count', () => {
  assert.equal(inputProblem({ a: [1, { b: 'x' }], constructor: 'fine', prototype: 1 }), null);
  assert.equal(inputProblem(JSON.parse('{"a":{"__proto__":{"x":1}}}')).path, '$.a.__proto__');
  assert.match(inputProblem(JSON.parse('{"constructor":{"prototype":{"x":1}}}')).message, /constructor\.prototype/);
  let deep = 1; for (let i = 0; i < 200_000; i++) deep = [deep]; // far past any recursion limit: the walker is iterative
  assert.match(inputProblem({ deep }).message, new RegExp(`deeper than ${MAX_INPUT_DEPTH}`));
  assert.equal(inputProblem({ a: JSON.parse(`${'['.repeat(MAX_INPUT_DEPTH - 1)}${']'.repeat(MAX_INPUT_DEPTH - 1)}`) }), null);
  assert.match(inputProblem({ many: new Array(200_000).fill(0) }).message, /more than/);
  assert.match(argvProblem(new Array(MAX_ARGV_ITEMS + 1).fill('a')), /arguments/);
  assert.match(argvProblem(new Array(80).fill('a'.repeat(30_000))), /totals/);
  assert.equal(({}).polluted, undefined);
});

test('GW-SEC-002 hostile inputs are BAD_INPUT before spawn: prototype keys, deep nesting, oversized argv', async () => {
  const { gw } = fakeGateway({ events: false });
  const spawned = (r) => r.envelope.ok || r.envelope.error.details?.call !== undefined;
  const cases = [
    ['json-all', JSON.parse('{"__proto__":{"text":"--evil"}}')],
    ['json', JSON.parse('{"doc":{"constructor":{"prototype":{"polluted":1}}}}')],
    ['json', { doc: JSON.parse(`${'['.repeat(5000)}${']'.repeat(5000)}`) }],
    ['echo', { files: Array.from({ length: 100_000 }, () => 'a') }], // was spawn E2BIG
    ['echo', { files: Array.from({ length: 80 }, () => 'a'.repeat(30_000)) }],
    ['json', { doc: 'a'.repeat(40_000) }],
  ];
  for (const [cap, input] of cases) {
    const r = await gw.call(`fake.${cap}`, input);
    assert.equal(r.envelope.error?.code, 'BAD_INPUT', `${cap}: ${r.envelope.error?.message}`);
    assert.equal(r.exit, 2); assert.equal(spawned(r), false, `${cap} reached spawn`);
  }
  const fine = await gw.call('fake.json-all', { doc: { constructor: 'ok', nested: [[1]] } });
  assert.deepEqual(fine.envelope.data.result.argv, ['{"doc":{"constructor":"ok","nested":[[1]]}}']);
});

test('GW-SEC-002 seeded fuzz through the gateway: never throws, never puts prototype keys or oversized values in argv', async () => {
  const { gw } = fakeGateway({ events: false });
  const r = rng(20261221);
  for (let i = 0; i < 400; i++) {
    const text = hostileJson(r);
    const cap = CAPS[Math.floor(r() * CAPS.length)];
    const res = await gw.call(`fake.${cap}`, JSON.parse(text));
    assert.ok([0, 1, 2, 3].includes(res.exit), `case ${i} exit ${res.exit}`);
    if (!res.envelope.ok) { assert.notEqual(res.envelope.error.code, 'SPAWN_FAILED', `case ${i}: ${text.slice(0, 120)}`); continue; }
    const argv = res.envelope.data.result.argv ?? [];
    assert.ok(argv.every((a) => !PROTO.test(a)), `case ${i}: prototype key reached argv: ${text.slice(0, 120)}`);
    assert.ok(argv.every((a) => Buffer.byteLength(a) <= 32768), `case ${i}: oversized arg`);
  }
  assert.equal(({}).polluted, undefined);
});

test('GW-SEC-002 seeded fuzz of the HTTP and MCP surfaces: no INTERNAL errors, no 500s', async () => {
  const { gw } = fakeGateway({ surface: 'http', events: false });
  const h = createHttpHandler({ gw });
  const mcp = createMcpServer({ gw: fakeGateway({ surface: 'mcp', events: false }).gw });
  const r = rng(7);
  const factories = ['{"flx":1,"kind":"flx.factory","stations":[null]}', '{"flx":1,"kind":"flx.factory","stations":[{"id":"a","machine":"fake.json","params":[]}]}',
    '{"flx":1,"kind":"flx.factory","stations":[{"id":"a"}],"edges":[null]}', '{"flx":1,"kind":"flx.factory","stations":[{"id":"a","machine":{"service":"fake","capability":"json"},"params":{"doc":{"__proto__":{"x":1}}}}]}'];
  for (let i = 0; i < 200; i++) {
    const input = hostileJson(r);
    const cap = CAPS[Math.floor(r() * CAPS.length)];
    for (const [path, body] of [[`/v1/call/fake/${cap}`, `{"input":${input}}`], ['/v1/plan', factories[i % factories.length]], ['/v1/runs', `{"dryRun":true,"factory":${factories[i % factories.length]}}`]]) {
      const res = fakeRes();
      await h.handle(fakeReq('POST', path, body), res);
      assert.ok(res.status >= 200 && res.status < 500, `case ${i} ${path} -> ${res.status} ${res.body.slice(0, 160)}`);
    }
    const line = `{"jsonrpc":"2.0","id":${i},"method":"tools/call","params":{"name":"gw_call","arguments":{"target":"fake.${cap}","input":${input}}}}`;
    const m = await mcp.handleLine(line);
    assert.equal(m.error, undefined, `case ${i} mcp ${JSON.stringify(m.error)}`);
  }
  // a factory whose station params carry a prototype key is planned as a BAD_INPUT station, and never runs
  const res = fakeRes();
  await h.handle(fakeReq('POST', '/v1/plan', factories[3]), res);
  const st = JSON.parse(res.body).data.stations[0];
  assert.equal(st.runnable, false); assert.equal(st.verdict.code, 'BAD_INPUT'); assert.match(st.verdict.message, /__proto__/);
  for (const f of factories.slice(0, 3)) { const x = fakeRes(); await h.handle(fakeReq('POST', '/v1/plan', f), x); assert.equal(x.status, 400, f); }
});

test('GW-SEC-002 oversized input is refused on every surface: HTTP body, MCP line, CLI --input', async () => {
  const { gw } = fakeGateway({ surface: 'http', events: false });
  const big = `{"input":{"doc":"${'a'.repeat(MAX_INPUT_BYTES)}"}}`;
  const res = fakeRes();
  await createHttpHandler({ gw }).handle(fakeReq('POST', '/v1/call/fake/json', big), res);
  assert.equal(res.status, 413);

  const input = new PassThrough(); const out = []; const output = { write: (s) => out.push(JSON.parse(s)) };
  const done = serveStdio(createMcpServer({ gw: fakeGateway({ surface: 'mcp', events: false }).gw }), { input, output, maxLineBytes: 1024 });
  input.write(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"${'a'.repeat(600)}`); // split across writes
  input.write(`${'a'.repeat(600)}"}}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\r\n`);
  input.end('{"jsonrpc":"2.0","id":3,"method":"ping"}');
  await done;
  assert.equal(out.length, 3);
  assert.equal(out[0].error.code, -32600); assert.match(out[0].error.message, /exceeds 1024 bytes/);
  assert.deepEqual(out.slice(1).map((m) => m.id).sort(), [2, 3]);

  const dir = tmp();
  writeFileSync(join(dir, 'big.json'), big);
  let text = ''; const code = await main(['call', 'fake.json', '--input', '@big.json', '--json'], { env: fakeEnv(), cwd: dir, stdout: (s) => { text += s; } });
  assert.equal(code, 2); assert.match(JSON.parse(text).error.message, /exceeds/);
});
