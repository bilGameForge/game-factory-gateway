// `gw mcp`: MCP over stdio (newline-delimited JSON-RPC 2.0), zero dependencies. Tools are the discovery operations
// plus one typed tool per capability the mcp surface may call. Approvals come only from the server's own
// configuration (GW_APPROVE / --approve at start), never from a tool argument.
import { ok, fail, result } from './envelope.mjs';
import { MAX_INPUT_BYTES } from './input-guard.mjs';
import { servicesOp, describeOp, mechanicsOp, planOp, callOptions, surfaceAllows } from './surface.mjs';

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export const toolName = (sid, cap) => cap.tool ?? `${sid}__${cap.name.replace(/\./g, '_')}`;

const str = { type: 'string' };
const MODE = { type: 'string', enum: ['fake', 'offline', 'real'] };
const COST = { type: 'number', minimum: 0 };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const DISCOVERY = [
  { name: 'gw_services', description: 'List registered services (optionally only those implementing a gm concept).', inputSchema: obj({ gm: str }) },
  { name: 'gw_describe', description: 'Service or capability detail: schemas, risk, modes, cost, argv template. target is <service> or <service>.<capability>.', inputSchema: obj({ target: str }, ['target']) },
  { name: 'gw_mechanics', description: 'Which service/capability implements a gm concept (parry, action.defense, gm:action.defense.parry); no concept = full index.', inputSchema: obj({ concept: str }) },
  { name: 'gw_plan', description: 'Topological order and policy verdicts for an flx.factory document. Executes nothing.', inputSchema: obj({ factory: { type: 'object' }, mode: MODE, maxCostUsd: COST }, ['factory']) },
  { name: 'gw_call', description: 'Call any capability by name (<service>.<capability>) under the mcp surface policy.', inputSchema: obj({ target: str, input: { type: 'object' }, mode: MODE, maxCostUsd: COST }, ['target']) },
  { name: 'gw_health', description: 'Run each service health check (or one service).', inputSchema: obj({ service: str }) },
];

const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } });
const rpcOk = (id, res) => ({ jsonrpc: '2.0', id, result: res });
const toolResult = ({ envelope }) => ({ content: [{ type: 'text', text: JSON.stringify(envelope, null, 2) }], structuredContent: envelope, isError: !envelope.ok });
const badArgs = (msg, details) => result(fail('BAD_INPUT', msg, details), 2);

export function createMcpServer({ gw, version = '0.0.0', warnings = [] }) {
  const { registry } = gw;
  const riskAt = (cap) => cap.riskByMode?.[gw.policy.doc.defaultMode] ?? cap.risk;

  function capabilityTools() {
    const seen = new Set(DISCOVERY.map((t) => t.name));
    const out = [];
    for (const s of registry.list()) for (const cap of s.capabilities) {
      if (!surfaceAllows(gw, 'mcp', riskAt(cap))) continue;
      const name = toolName(s.id, cap);
      if (!TOOL_NAME.test(name) || seen.has(name)) continue;
      seen.add(name);
      const proposed = cap.availability === 'proposed';
      out.push({ name, service: s.id, cap, tool: { name, description: `${proposed ? '[proposed] ' : ''}${cap.summary} (${s.id}.${cap.name}, risk ${riskAt(cap)})`, inputSchema: cap.inputSchema ?? { type: 'object' } } });
    }
    return out;
  }

  function checkArgs(schema, args) {
    if (args === undefined) args = {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: badArgs('tool arguments must be a JSON object') };
    if ('approve' in args && !schema.properties?.approve) return { error: badArgs('approve is not a tool argument; approvals come from the gateway server configuration (GW_APPROVE or --approve at start)') };
    if (schema.additionalProperties === false) {
      const unknown = Object.keys(args).filter((k) => !(k in (schema.properties ?? {})));
      if (unknown.length) return { error: badArgs(`unknown argument(s): ${unknown.join(', ')}`, { allowed: Object.keys(schema.properties ?? {}) }) };
    }
    const missing = (schema.required ?? []).filter((k) => args[k] === undefined);
    if (missing.length) return { error: badArgs(`missing argument(s): ${missing.join(', ')}`) };
    return { args };
  }

  async function callTool(name, rawArgs) {
    const disc = DISCOVERY.find((t) => t.name === name);
    if (disc) {
      const { args, error } = checkArgs(disc.inputSchema, rawArgs);
      if (error) return error;
      if (name === 'gw_services') return servicesOp(gw, { gm: args.gm, warnings });
      if (name === 'gw_describe') return describeOp(registry, args.target);
      if (name === 'gw_mechanics') return mechanicsOp(registry, args.concept);
      if (name === 'gw_health') return gw.health(args.service);
      const { opts, error: oerr } = callOptions({ mode: args.mode, maxCostUsd: args.maxCostUsd });
      if (oerr) return oerr;
      if (name === 'gw_plan') return planOp(gw, args.factory, opts);
      if (args.input !== undefined && (typeof args.input !== 'object' || Array.isArray(args.input) || !args.input)) return badArgs('input must be a JSON object');
      return gw.call(args.target, args.input ?? {}, opts);
    }
    const t = capabilityTools().find((x) => x.name === name);
    if (!t) return null;
    const { args, error } = checkArgs(t.cap.inputSchema ?? {}, rawArgs);
    if (error) return error;
    return gw.call(`${t.service}.${t.cap.name}`, args);
  }

  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return rpcError(null, -32600, 'Invalid Request: expected a single JSON-RPC object');
    const isNotification = !('id' in msg);
    const id = msg.id;
    if (!isNotification && !(typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id)))) return rpcError(null, -32600, 'Invalid Request: id must be a string or number');
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return isNotification ? null : rpcError(id, -32600, 'Invalid Request: needs jsonrpc "2.0" and a method');
    const params = msg.params ?? {};
    if (isNotification) return null;
    try {
      switch (msg.method) {
        case 'initialize': {
          const asked = params.protocolVersion;
          return rpcOk(id, {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'game-factory-gateway', version },
            instructions: 'Gateway to the game-factory subsystems. Every tool returns the gw envelope {ok,data,error,next}. Only read and write capabilities are exposed unless the operator widens surfaceRisks.mcp.',
          });
        }
        case 'ping': return rpcOk(id, {});
        case 'tools/list': return rpcOk(id, { tools: [...DISCOVERY, ...capabilityTools().map((t) => t.tool)] });
        case 'tools/call': {
          if (typeof params.name !== 'string') return rpcError(id, -32602, 'Invalid params: tools/call needs a tool name');
          const res = await callTool(params.name, params.arguments);
          if (!res) return rpcError(id, -32602, `Unknown tool: ${params.name}`);
          return rpcOk(id, toolResult(res));
        }
        default: return rpcError(id, -32601, `Method not found: ${msg.method}`);
      }
    } catch (e) {
      return rpcError(id, -32603, 'Internal error', { message: e.message });
    }
  }

  /** Parses one line and handles it; returns the response object or null (notification / blank line). */
  async function handleLine(line) {
    if (!line.trim()) return null;
    let msg;
    try { msg = JSON.parse(line); } catch { return rpcError(null, -32700, 'Parse error'); }
    return handle(msg);
  }

  return { handle, handleLine, callTool, tools: () => [...DISCOVERY, ...capabilityTools().map((t) => t.tool)] };
}

/**
 * Serves until input ends; responses are written as they complete (each carries its request id).
 * A line longer than maxLineBytes is answered with -32600 and discarded without being buffered whole.
 */
export async function serveStdio(server, { input = process.stdin, output = process.stdout, maxLineBytes = MAX_INPUT_BYTES } = {}) {
  const pending = new Set();
  const reply = (res) => { if (res) output.write(`${JSON.stringify(res)}\n`); };
  const dispatch = (buf) => { const p = server.handleLine(buf.toString('utf8')).then(reply); pending.add(p); p.finally(() => pending.delete(p)); };
  const tooLarge = () => reply(rpcError(null, -32600, `Invalid Request: message exceeds ${maxLineBytes} bytes`));
  let parts = [], size = 0, skipping = false;
  for await (const chunk of input) {
    let c = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    for (let i = c.indexOf(10); i !== -1; i = c.indexOf(10)) {
      const head = c.subarray(0, i); c = c.subarray(i + 1);
      if (skipping) skipping = false;
      else if (size + head.length > maxLineBytes) tooLarge();
      else dispatch(Buffer.concat([...parts, head]));
      parts = []; size = 0;
    }
    if (skipping || !c.length) continue;
    size += c.length; parts.push(c);
    if (size > maxLineBytes) { tooLarge(); skipping = true; parts = []; size = 0; }
  }
  if (!skipping && size) dispatch(Buffer.concat(parts));
  await Promise.all(pending);
  return result(ok({ stopped: 'stdin closed' }), 0);
}
