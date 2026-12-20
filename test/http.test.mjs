import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { join } from 'node:path';
import { startHttp, bindProblem, isLoopback, statusFor, openapi } from '../src/http.mjs';
import { createGateway } from '../src/gateway.mjs';
import { loadRegistry } from '../src/registry.mjs';
import { result, fail } from '../src/envelope.mjs';
import { ROOT, fakeEnv, fakeGateway, fakeRegistry, tmp } from './helpers.mjs';

async function serve(t, { gateway = {}, ...o } = {}) {
  const { gw } = fakeGateway({ surface: 'http', events: false, ...gateway });
  const s = await startHttp({ gw, port: 0, pollMs: 20, ...o });
  if (s.error) return s;
  t.after(() => s.close());
  return { ...s, gw, port: s.server.address().port };
}
function req(s, path, { method = 'GET', headers = {}, body, setHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const r = request({ host: '127.0.0.1', port: s.port, path, method, setHost, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let text = ''; res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, json, text }); });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

test('GW-HTTP-001 gw serve binds loopback only and refuses other addresses without a token', async (t) => {
  assert.equal(bindProblem('0.0.0.0').exit, 2);
  assert.equal(bindProblem('192.168.1.10', 'short').exit, 2);
  assert.equal(bindProblem('0.0.0.0', 'x'.repeat(16)), null);
  for (const a of ['127.0.0.1', '127.0.0.9', '::1', 'localhost']) { assert.ok(isLoopback(a), a); assert.equal(bindProblem(a), null); }
  assert.ok(!isLoopback('0.0.0.0'));
  const refused = await startHttp({ gw: fakeGateway({ surface: 'http', events: false }).gw, bind: '0.0.0.0', port: 0 });
  assert.equal(refused.error.envelope.error.code, 'BAD_INPUT');
  const s = await serve(t);
  assert.equal(s.server.address().address, '127.0.0.1');
});

test('GW-HTTP-002 requests with a non-loopback Host header are rejected (DNS rebinding)', async (t) => {
  const s = await serve(t);
  const evil = await req(s, '/v1/services', { headers: { host: 'evil.example' } });
  assert.equal(evil.status, 403); assert.equal(evil.json.error.code, 'HOST_DENIED');
  assert.equal((await req(s, '/v1/services', { headers: { host: `evil.example:${s.port}` } })).status, 403);
  assert.ok([400, 403].includes((await req(s, '/v1/services', { setHost: false })).status), 'no Host header is refused (node itself answers 400)');
  for (const host of [`127.0.0.1:${s.port}`, `localhost:${s.port}`, `[::1]:${s.port}`, 'localhost']) assert.equal((await req(s, '/v1/services', { headers: { host } })).status, 200, host);
});

test('GW-HTTP-003 /openapi.json is OpenAPI 3.1 and lists every available capability with its input schema', async (t) => {
  const s = await serve(t);
  const r = await req(s, '/openapi.json');
  assert.equal(r.status, 200);
  const doc = r.json;
  assert.equal(doc.openapi, '3.1.0'); assert.ok(doc.info.title); assert.ok(doc.components.schemas.Envelope);
  const ids = [];
  for (const [path, ops] of Object.entries(doc.paths)) {
    assert.match(path, /^\//);
    for (const op of Object.values(ops)) { assert.ok(op.operationId, path); assert.ok(op.responses && Object.keys(op.responses).length, path); ids.push(op.operationId); }
  }
  assert.equal(new Set(ids).size, ids.length, 'operationIds are unique');
  for (const cap of fakeRegistry().get('fake').capabilities) {
    const op = doc.paths[`/v1/call/fake/${cap.name}`]?.post;
    assert.ok(op, cap.name);
    assert.deepEqual(op.requestBody.content['application/json'].schema.properties.input, cap.inputSchema);
    assert.equal(op['x-gw-risk'], cap.riskByMode?.fake ?? cap.risk);
  }
  assert.equal(doc.paths['/v1/call/fake/spend'].post['x-gw-http-callable'], false);
  const registry = loadRegistry({ dirs: [{ path: join(ROOT, 'services'), trust: 'builtin' }] });
  const full = openapi(createGateway({ registry, cwd: tmp(), env: fakeEnv(), events: false, surface: 'http' }));
  for (const s2 of registry.list()) for (const cap of s2.capabilities) assert.equal(!!full.paths[`/v1/call/${s2.id}/${cap.name}`], cap.availability !== 'proposed', `${s2.id}.${cap.name}`);
});

test('GW-HTTP-004 POST /v1/call returns the envelope; status codes follow the mapping table', async (t) => {
  const s = await serve(t);
  const okr = await req(s, '/v1/call/fake/echo', { method: 'POST', body: { input: { text: 'hi' } } });
  assert.equal(okr.status, 200); assert.equal(okr.json.ok, true); assert.ok(okr.json.data.result.argv.includes('hi'));
  assert.deepEqual(Object.keys(okr.json).sort(), ['data', 'error', 'next', 'ok']);
  assert.equal((await req(s, '/v1/call/fake/notfound', { method: 'POST', body: {} })).status, 404);
  assert.equal((await req(s, '/v1/call/nope/x', { method: 'POST', body: {} })).json.error.code, 'UNKNOWN_SERVICE');
  assert.equal((await req(s, '/v1/call/fake/echo', { method: 'POST', body: '{nope' })).status, 400);
  assert.equal((await req(s, '/v1/call/fake/echo', { method: 'POST', body: { input: [1] } })).status, 400);
  assert.equal((await req(s, '/v1/call/fake/echo', { method: 'POST', body: { mode: 'turbo' } })).status, 400);
  assert.equal((await req(s, '/v1/call/fake/echo')).status, 405);
  assert.equal((await req(s, '/v1/runs', { method: 'POST', body: {} })).status, 400); // runs are built (GW-HTTP-009); an empty body is not a factory
  assert.equal((await req(s, '/v2/whatever')).status, 404);
  assert.equal((await req(s, '/v1/services/fake')).json.data.id, 'fake');
  assert.equal((await req(s, '/v1/services/fake/capabilities/echo')).json.data.name, 'echo');
  assert.equal((await req(s, '/v1/services/nope')).status, 404);
  assert.equal((await req(s, '/v1/mechanics')).status, 200);
  assert.equal((await req(s, '/v1/health')).status, 200);
  const st = (code, exit) => statusFor(result(fail(code, 'x'), exit));
  assert.equal(st('FORBIDDEN'), 403); assert.equal(st('APPROVAL_REQUIRED'), 403); assert.equal(st('LOOP_DETECTED'), 403);
  assert.equal(st('BUDGET_EXCEEDED'), 402); assert.equal(st('TIMEOUT'), 504); assert.equal(st('UNSUPPORTED'), 501);
  assert.equal(st('BAD_INPUT'), 400); assert.equal(st('NOT_FOUND'), 404); assert.equal(st('LOCKED'), 409); assert.equal(st('PROVIDER_ERROR'), 500);
});

test('GW-HTTP-005 exec and net capabilities are refused over HTTP; an approval field in the body is ignored', async (t) => {
  const s = await serve(t);
  const r = await req(s, '/v1/call/fake/spend', { method: 'POST', body: { input: {}, approve: ['*'], approvals: ['*'] } });
  assert.equal(r.status, 403); assert.equal(r.json.error.code, 'FORBIDDEN');
  const widened = await serve(t, { gateway: { policy: { surfaceRisks: { http: ['read', 'write', 'exec', 'net'] } } } });
  const body = { input: { est: '0.1' }, mode: 'real', maxCostUsd: 1, approve: ['*'] };
  const denied = await req(widened, '/v1/call/fake/spend', { method: 'POST', body });
  assert.equal(denied.status, 403); assert.equal(denied.json.error.code, 'APPROVAL_REQUIRED');
  const granted = await serve(t, { gateway: { policy: { surfaceRisks: { http: ['read', 'write', 'exec', 'net'] } }, approvals: ['fake.spend'] } });
  assert.equal((await req(granted, '/v1/call/fake/spend', { method: 'POST', body })).status, 200);
});

test('GW-HTTP-006 request body size limit', async (t) => {
  const s = await serve(t, { maxBodyBytes: 1024 });
  const big = await req(s, '/v1/call/fake/echo', { method: 'POST', body: { input: { text: 'x'.repeat(4096) } } });
  assert.equal(big.status, 413); assert.equal(big.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal((await req(s, '/v1/call/fake/echo', { method: 'POST', body: { input: { text: 'small' } } })).status, 200);
});

test('GW-HTTP-007 /v1/events streams new events and honours the run filter', async (t) => {
  const s = await serve(t, { gateway: { events: true } });
  const seen = [];
  const stream = await new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: s.port, path: '/v1/events?run=r1' }, (res) => {
      assert.equal(res.statusCode, 200); assert.match(res.headers['content-type'], /text\/event-stream/);
      let buf = ''; res.setEncoding('utf8');
      res.on('data', (c) => {
        const lines = (buf + c).split('\n'); buf = lines.pop();
        for (const l of lines) if (l.startsWith('data: ')) seen.push(JSON.parse(l.slice(6)));
      });
      resolve(r);
    });
    r.on('error', reject); r.end();
  });
  t.after(() => stream.destroy());
  await req(s, '/v1/call/fake/echo', { method: 'POST', body: { input: {}, run: 'r2' } });
  await req(s, '/v1/call/fake/echo', { method: 'POST', body: { input: {}, run: 'r1' } });
  for (let i = 0; i < 100 && !seen.some((e) => e.type === 'gw:job.completed'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(seen.some((e) => e.type === 'gw:job.completed'), 'received the r1 completion event');
  assert.ok(seen.every((e) => e.run === 'r1' && e.kind === 'flx.event'));
});

test('GW-HTTP-008 no CORS headers by default; bearer token enforced when configured', async (t) => {
  const s = await serve(t);
  for (const r of [await req(s, '/v1/services', { headers: { origin: 'https://evil.example' } }), await req(s, '/v1/services', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } })]) {
    assert.ok(!Object.keys(r.headers).some((h) => h.startsWith('access-control-')), JSON.stringify(r.headers));
  }
  const token = 'tok-'.repeat(5);
  const a = await serve(t, { token });
  assert.equal((await req(a, '/v1/services')).status, 401);
  assert.equal((await req(a, '/v1/services', { headers: { authorization: 'Bearer wrong-token-value' } })).status, 401);
  assert.equal((await req(a, '/v1/services', { headers: { authorization: `Bearer ${token}` } })).status, 200);
});
