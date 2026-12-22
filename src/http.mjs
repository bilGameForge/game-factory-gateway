// `gw serve`: local HTTP surface over the same gateway. Loopback only unless --bind and GW_HTTP_TOKEN are both set;
// Host header must name the server (DNS rebinding defence); no CORS headers; bodies capped; request approvals ignored.
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { statSync, openSync, readSync, closeSync } from 'node:fs';
import { ok, fail, result } from './envelope.mjs';
import { servicesOp, describeOp, mechanicsOp, planOp, callOptions, surfaceAllows } from './surface.mjs';
import { startRun, cancelRun, runStatus } from './orchestrate.mjs';
import { MAX_INPUT_BYTES } from './input-guard.mjs';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
export const isLoopback = (addr) => addr === 'localhost' || addr === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(addr);
export const MIN_TOKEN_LENGTH = 16;

const STATUS = { FORBIDDEN: 403, APPROVAL_REQUIRED: 403, LOOP_DETECTED: 403, HOST_DENIED: 403, BUDGET_EXCEEDED: 402, TIMEOUT: 504, UNSUPPORTED: 501, UNAUTHORIZED: 401, PAYLOAD_TOO_LARGE: 413, METHOD_NOT_ALLOWED: 405 };
const EXIT_STATUS = { 0: 200, 2: 400, 3: 404, 4: 409 };
/** HTTP status for a gateway result, per SPEC/07: derived from error.code, then from the exit code. */
export const statusFor = ({ envelope, exit }) => (envelope.ok ? 200 : (STATUS[envelope.error.code] ?? EXIT_STATUS[exit] ?? 500));

/** Refuses a non-loopback bind unless a token of reasonable length is configured. Returns a result or null. */
export function bindProblem(bind, token) {
  if (isLoopback(bind)) return null;
  if (!token) return result(fail('BAD_INPUT', `refusing to bind ${bind}: a non-loopback address needs GW_HTTP_TOKEN set`, { bind }, ['omit --bind (loopback only)', 'set GW_HTTP_TOKEN']), 2);
  if (token.length < MIN_TOKEN_LENGTH) return result(fail('BAD_INPUT', `GW_HTTP_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`), 2);
  return null;
}

const digest = (s) => createHash('sha256').update(String(s)).digest();
const hostName = (h) => { const v = String(h).trim().toLowerCase(); return v.startsWith('[') ? v.slice(0, v.indexOf(']') + 1) : v.split(':')[0]; };

export function openapi(gw, { version = '0.0.0' } = {}) {
  const env = { $ref: '#/components/schemas/Envelope' };
  const reply = { description: 'gw envelope (status derived from error.code)', content: { 'application/json': { schema: env } } };
  const get = (summary, operationId, parameters = []) => ({ get: { summary, operationId, parameters, responses: { default: reply } } });
  const p = (name, where = 'path') => ({ name, in: where, required: where === 'path', schema: { type: 'string' } });
  const paths = {
    '/v1/services': get('List services', 'listServices', [p('gm', 'query')]),
    '/v1/services/{id}': get('Service detail', 'getService', [p('id')]),
    '/v1/services/{id}/capabilities/{name}': get('Capability detail with input schema', 'getCapability', [p('id'), p('name')]),
    '/v1/mechanics': get('Index of gm concepts and implementing capabilities', 'listMechanics'),
    '/v1/mechanics/{concept}': get('Capabilities implementing a gm concept', 'getMechanic', [p('concept')]),
    '/v1/plan': { post: { summary: 'Order and policy verdicts for an flx.factory (executes nothing)', operationId: 'plan', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { default: reply } } },
    '/v1/runs': { post: { summary: 'Start a gw run in the background (flx.factory, or {factory, mode?, maxCostUsd?, concurrency?, keepGoing?, dryRun?}); returns the run id', operationId: 'startRun', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { default: reply } } },
    '/v1/runs/{id}': { get: { summary: 'Run state derived from the event log', operationId: 'getRun', parameters: [p('id')], responses: { default: reply } }, delete: { summary: 'Cancel a run', operationId: 'cancelRun', parameters: [p('id')], responses: { default: reply } } },
    '/v1/health': get('Service health checks', 'health'),
    '/v1/events': { get: { summary: 'Server-sent events tailing the gateway event log', operationId: 'events', parameters: [p('run', 'query')], responses: { 200: { description: 'text/event-stream of flx.event objects', content: { 'text/event-stream': { schema: { type: 'string' } } } } } } },
  };
  for (const s of gw.registry.list()) for (const cap of s.capabilities) {
    if (cap.availability === 'proposed') continue;
    const risk = cap.riskByMode?.[gw.policy.doc.defaultMode] ?? cap.risk;
    paths[`/v1/call/${s.id}/${cap.name}`] = { post: {
      summary: cap.summary, operationId: `call_${s.id}_${cap.name}`.replace(/[^A-Za-z0-9_]/g, '_'),
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { input: cap.inputSchema ?? { type: 'object' }, mode: { type: 'string', enum: ['fake', 'offline', 'real'] }, maxCostUsd: { type: 'number', minimum: 0 }, run: { type: 'string' }, station: { type: 'string' } } } } } },
      responses: { default: reply },
      'x-gw-risk': risk, 'x-gw-modes': cap.modes ?? null, 'x-gw-cost': cap.cost?.model ?? 'none', 'x-gw-implements': cap.implements ?? [], 'x-gw-http-callable': surfaceAllows(gw, 'http', risk),
    } };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'game-factory-gateway', version, description: 'Generated from the service registry. Every response body is the gw envelope.' },
    paths,
    components: { schemas: { Envelope: { type: 'object', required: ['ok', 'data', 'error', 'next'], properties: { ok: { type: 'boolean' }, data: {}, error: { type: ['object', 'null'], properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} } }, next: { type: 'array', items: { type: 'string' } } } } } },
  };
}

export function createHttpHandler({ gw, token, bind = '127.0.0.1', maxBodyBytes = MAX_INPUT_BYTES, version, warnings = [], pollMs = 250, keepaliveMs = 15000 }) {
  const allowedHosts = new Set([...LOOPBACK_HOSTS, ...(isLoopback(bind) ? [] : [bind.toLowerCase(), `[${bind.toLowerCase()}]`])]);
  const tokenDigest = token ? digest(token) : null;
  const streams = new Set();
  const runs = new Map(); // run id -> handle, for runs this server started

  const send = (res, r, extra = {}) => {
    const body = JSON.stringify(r.envelope);
    res.writeHead(statusFor(r), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
    res.end(body);
  };
  const deny = (code, message, exit = 1) => result(fail(code, message), exit);

  function readBody(req) {
    return new Promise((resolve) => {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBodyBytes) return resolve({ tooLarge: true });
      const chunks = []; let n = 0; let done = false;
      req.on('data', (c) => { if (done) return; n += c.length; if (n > maxBodyBytes) { done = true; resolve({ tooLarge: true }); return; } chunks.push(c); });
      req.on('end', () => { if (!done) { done = true; resolve({ text: Buffer.concat(chunks).toString('utf8') }); } });
      req.on('error', () => { if (!done) { done = true; resolve({ error: true }); } });
    });
  }
  async function jsonBody(req, res) {
    const b = await readBody(req);
    if (b.tooLarge) { send(res, deny('PAYLOAD_TOO_LARGE', `request body exceeds ${maxBodyBytes} bytes`, 2), { connection: 'close' }); req.destroy(); return undefined; }
    if (b.error) return undefined;
    if (!b.text.trim()) { send(res, deny('BAD_INPUT', 'request body must be a JSON object', 2)); return undefined; }
    let v; try { v = JSON.parse(b.text); } catch { send(res, deny('BAD_INPUT', 'request body is not valid JSON', 2)); return undefined; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) { send(res, deny('BAD_INPUT', 'request body must be a JSON object', 2)); return undefined; }
    return v;
  }

  function events(req, res, run) {
    const file = gw.emitter.file;
    const size = () => { try { return statSync(file).size; } catch { return 0; } };
    let offset = size(); let partial = '';
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-content-type-options': 'nosniff' });
    res.write(': gw events\n\n');
    const tick = () => {
      const now = size();
      if (now < offset) { offset = 0; partial = ''; }
      if (now === offset) return;
      const buf = Buffer.alloc(now - offset);
      let fd; try { fd = openSync(file, 'r'); readSync(fd, buf, 0, buf.length, offset); } catch { return; } finally { if (fd !== undefined) closeSync(fd); }
      offset = now;
      const lines = (partial + buf.toString('utf8')).split('\n');
      partial = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (run && ev.run !== run) continue;
        res.write(`id: ${ev.id}\nevent: flx.event\ndata: ${JSON.stringify(ev)}\n\n`);
      }
    };
    const poll = setInterval(tick, pollMs);
    const ka = setInterval(() => res.write(': keepalive\n\n'), keepaliveMs);
    const stop = () => { clearInterval(poll); clearInterval(ka); streams.delete(stop); res.end(); };
    streams.add(stop);
    req.on('close', stop);
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return null; } });
    if (parts.includes(null)) return send(res, deny('BAD_INPUT', 'malformed path', 2));
    const m = req.method;
    const only = (method) => { if (m === method) return true; send(res, deny('METHOD_NOT_ALLOWED', `${m} not allowed on ${url.pathname}`, 2), { allow: method }); return false; };
    const path = `/${parts.join('/')}`;

    if (path === '/openapi.json') {
      if (!only('GET')) return undefined;
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(JSON.stringify(openapi(gw, { version })));
    }
    if (parts[0] !== 'v1') return send(res, deny('NOT_FOUND', `no route ${url.pathname}`, 3));
    const [, a, b, c, d] = parts;
    if (a === 'services' && parts.length === 2) return only('GET') && send(res, servicesOp(gw, { gm: url.searchParams.get('gm') ?? undefined, warnings }));
    if (a === 'services' && parts.length === 3) return only('GET') && send(res, b.includes('.') ? deny('UNKNOWN_SERVICE', `no service "${b}"`, 3) : describeOp(gw.registry, b));
    if (a === 'services' && c === 'capabilities' && parts.length === 5) return only('GET') && send(res, b.includes('.') ? deny('UNKNOWN_SERVICE', `no service "${b}"`, 3) : describeOp(gw.registry, `${b}.${d}`));
    if (a === 'mechanics' && parts.length <= 3) return only('GET') && send(res, mechanicsOp(gw.registry, b));
    if (a === 'health' && parts.length === 2) return only('GET') && send(res, await gw.health());
    if (a === 'events' && parts.length === 2) return only('GET') && events(req, res, url.searchParams.get('run') ?? undefined);
    if (a === 'plan' && parts.length === 2) {
      if (!only('POST')) return undefined;
      const body = await jsonBody(req, res); if (!body) return undefined;
      const { opts, error } = callOptions({ mode: body.mode, maxCostUsd: body.maxCostUsd });
      if (error) return send(res, error);
      const factory = body.kind === 'flx.factory' ? body : body.factory;
      return send(res, planOp(gw, factory, opts));
    }
    if (a === 'call' && parts.length === 4) {
      if (!only('POST')) return undefined;
      const body = await jsonBody(req, res); if (!body) return undefined;
      if (body.input !== undefined && (!body.input || typeof body.input !== 'object' || Array.isArray(body.input))) return send(res, deny('BAD_INPUT', 'input must be a JSON object', 2));
      const { opts, error } = callOptions(body);
      if (error) return send(res, error);
      return send(res, await gw.call(`${b}.${c}`, body.input ?? {}, opts));
    }
    if (a === 'runs' && parts.length === 2) {
      if (!only('POST')) return undefined;
      const body = await jsonBody(req, res); if (!body) return undefined;
      const { opts, error } = callOptions({ mode: body.mode, maxCostUsd: body.maxCostUsd }); // request approvals are never read
      if (error) return send(res, error);
      const h = await startRun(gw, body.kind === 'flx.factory' ? body : body.factory, { mode: opts.mode, maxCostUsd: opts.maxCostUsd, concurrency: body.concurrency, keepGoing: body.keepGoing === true, dryRun: body.dryRun === true });
      if (h.error) return send(res, h.error);
      if (!h.run) return send(res, await h.done); // dryRun
      runs.set(h.run, h); h.done.then(() => {}, () => {}).then(() => runs.delete(h.run));
      return send(res, result(ok({ run: h.run, factory: h.factory, state: 'running', status: `/v1/runs/${h.run}`, events: `/v1/events?run=${h.run}` }, [`GET /v1/runs/${h.run}`]), 0));
    }
    if (a === 'runs' && parts.length === 3) {
      if (m === 'GET') return send(res, runStatus(gw, b));
      if (m === 'DELETE') return send(res, await cancelRun(gw, b, { waitMs: 5000 }));
      return send(res, deny('METHOD_NOT_ALLOWED', `${m} not allowed on ${url.pathname}`, 2), { allow: 'GET, DELETE' });
    }
    if (a === 'runs') return send(res, deny('NOT_FOUND', `no route ${url.pathname}`, 3));
    return send(res, deny('NOT_FOUND', `no route ${url.pathname}`, 3));
  }

  async function handle(req, res) {
    try {
      const host = req.headers.host;
      if (!host || !allowedHosts.has(hostName(host))) return send(res, deny('HOST_DENIED', 'Host header must name this server (loopback); request refused'));
      if (tokenDigest) {
        const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
        if (!m || !timingSafeEqual(digest(m[1].trim()), tokenDigest)) return send(res, deny('UNAUTHORIZED', 'missing or wrong bearer token'), { 'www-authenticate': 'Bearer' });
      }
      return await route(req, res);
    } catch (e) {
      if (!res.headersSent) send(res, deny('INTERNAL', e.message)); else res.end();
      return undefined;
    }
  }

  return {
    handle, closeStreams: () => { for (const stop of [...streams]) stop(); },
    closeRuns: async () => { const hs = [...runs.values()]; for (const h of hs) h.cancel(); await Promise.all(hs.map((h) => h.done.catch(() => {}))); },
  };
}

/** Starts the server; resolves {server, url, close} or {error} (a gateway result) when the bind is refused. */
export function startHttp({ gw, bind = '127.0.0.1', port = 7878, token, ...rest }) {
  const problem = bindProblem(bind, token);
  if (problem) return Promise.resolve({ error: problem });
  const handler = createHttpHandler({ gw, token, bind, ...rest });
  const server = createServer(handler.handle);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bind, () => {
      const host = bind.includes(':') ? `[${bind}]` : bind;
      resolve({
        server, url: `http://${host}:${server.address().port}`,
        close: async () => { await handler.closeRuns(); await new Promise((r) => { handler.closeStreams(); server.close(() => r()); server.closeAllConnections?.(); }); },
      });
    });
  });
}
