// gw CLI. Every command accepts --json (full {ok,data,error,next} envelope). Exit codes: 0 ok, 1 failed,
// 2 bad usage/input, 3 not found, 4 conflict. main() is pure over its arguments so tests can call it directly.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ok, fail, result } from './envelope.mjs';
import { loadRegistry, defaultDirs, GW_ROOT } from './registry.mjs';
import { loadPolicyFile, tightenOnly } from './policy.mjs';
import { createGateway } from './gateway.mjs';
import { servicesOp, describeOp, mechanicsOp, planOp } from './surface.mjs';
import { startRun, cancelRun } from './orchestrate.mjs';
import { syncCapabilitiesOp } from './sync.mjs';
import { createMcpServer, serveStdio } from './mcp.mjs';
import { startHttp } from './http.mjs';
import { MAX_INPUT_BYTES } from './input-guard.mjs';

export const VERSION = JSON.parse(readFileSync(join(GW_ROOT, 'package.json'), 'utf8')).version;
export const USAGE = `gw <command> [args] [--json]
  services                          list registered services
  services --gm <concept>           only services with a capability implementing the gm concept
  mechanics [<concept>]             which service/capability implements a gm concept (parry, deflect, action.defense, gm:action.defense.parry); no arg = full index
  describe <svc>[.<cap>]            service or capability detail (schemas, risk, cost, argv template)
  call <svc>.<cap> [--input JSON|@file] [--mode fake|offline|real] [--max-cost USD] [--approve <svc.cap|svc.*|*>]...
       [--factory ID] [--run ID] [--station ID] [--line ID] [--timeout-ms N] [--no-events]
  health [svc] [--timeout-ms N]     run each service's health check
  plan <factory.json> [--mode M] [--max-cost USD] [--approve ..]   topological order + policy verdicts; executes nothing
  serve [--port N] [--bind ADDR]    local HTTP surface (loopback; default port 7878); non-loopback --bind needs GW_HTTP_TOKEN
  run <factory.json> [--mode M] [--max-cost USD] [--approve ..] [--concurrency N] [--keep-going] [--dry-run]
      [--resume <run-id>] [--idempotency-key K] [--timeout-ms N]   execute the factory graph (SPEC/05); Ctrl-C cancels
  cancel <run-id>                   stop a running gw run (signals its process after proving the run lock's identity)
  sync-capabilities <svc> [--from FILE] [--write [--prune]] [--check]
                                    diff a descriptor against the subsystem's own capability listing; report only
                                    unless --write; --prune deletes capabilities the listing dropped; --check exits 1 on drift
  mcp                               MCP server on stdio (stdout carries only protocol messages)
Global: --json  --policy FILE  --services-dir DIR  --flx-dir DIR  --trust-project  --help
Env: GW_POLICY, GW_SERVICES_DIR, GW_TRUST_PROJECT_DESCRIPTORS=1, GW_APPROVE=<grants>, GW_FACTORY, GW_HTTP_TOKEN, <SERVICE>_CMD overrides.
Exit codes: 0 ok, 1 failed, 2 bad usage/input, 3 not found, 4 conflict (LOCKED, IDEMPOTENCY_CONFLICT).`;

const VALUE = new Set(['input', 'mode', 'max-cost', 'approve', 'factory', 'run', 'station', 'line', 'timeout-ms', 'policy', 'services-dir', 'flx-dir', 'gm', 'port', 'bind', 'concurrency', 'resume', 'idempotency-key', 'from']);
const BOOL = new Set(['json', 'no-events', 'trust-project', 'help', 'version', 'keep-going', 'dry-run', 'write', 'prune', 'check']);

export function parseArgs(argv) {
  const pos = [], flags = {}, approve = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const [k, inline] = a.slice(2).split(/=(.*)/s);
    if (BOOL.has(k)) { flags[k] = true; continue; }
    if (!VALUE.has(k)) throw Object.assign(new Error(`unknown option --${k}`), { code: 'BAD_INPUT' });
    const v = inline ?? argv[++i];
    if (v === undefined) throw Object.assign(new Error(`--${k} needs a value`), { code: 'BAD_INPUT' });
    if (k === 'approve') approve.push(...v.split(',').filter(Boolean)); else flags[k] = v;
  }
  return { pos, flags: { ...flags, approve } };
}

function readInput(spec, cwd) {
  if (spec === undefined) return {};
  let text = spec;
  if (spec.startsWith('@')) {
    const f = resolve(cwd, spec.slice(1));
    if (!existsSync(f)) throw Object.assign(new Error(`input file not found: ${spec.slice(1)}`), { code: 'BAD_INPUT' });
    if (statSync(f).size > MAX_INPUT_BYTES) throw Object.assign(new Error(`input file exceeds ${MAX_INPUT_BYTES} bytes`), { code: 'BAD_INPUT' });
    text = readFileSync(f, 'utf8');
  }
  if (Buffer.byteLength(text) > MAX_INPUT_BYTES) throw Object.assign(new Error(`--input exceeds ${MAX_INPUT_BYTES} bytes`), { code: 'BAD_INPUT' });
  let v;
  try { v = JSON.parse(text); } catch { throw Object.assign(new Error('--input must be JSON (or @file containing JSON)'), { code: 'BAD_INPUT' }); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('--input must be a JSON object'), { code: 'BAD_INPUT' });
  return v;
}
const num = (v, name) => { if (v === undefined) return undefined; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw Object.assign(new Error(`--${name} must be a non-negative number`), { code: 'BAD_INPUT' }); return n; };

function human(res) {
  const e = res.envelope;
  if (!e.ok) { const lines = [`FAILED ${e.error.code}: ${e.error.message}`]; const d = e.error.details; if (d) lines.push(JSON.stringify(d, null, 2).slice(0, 2000)); if (e.next?.length) lines.push(`next: ${e.next.join(' | ')}`); return lines.join('\n'); }
  const lines = ['OK', JSON.stringify(e.data, null, 2).slice(0, 6000)];
  if (e.next?.length) lines.push(`next: ${e.next.join(' | ')}`);
  return lines.join('\n');
}

// Waits for SIGINT/SIGTERM, or for `signal` to abort (tests).
const untilStopped = (signal) => new Promise((resolve) => {
  const done = () => { process.off('SIGINT', done); process.off('SIGTERM', done); signal?.removeEventListener('abort', done); resolve(); };
  process.once('SIGINT', done); process.once('SIGTERM', done);
  if (signal?.aborted) done(); else signal?.addEventListener('abort', done);
});

export async function main(argv, { env = process.env, cwd = process.cwd(), stdout = (s) => process.stdout.write(s), stderr = (s) => process.stderr.write(s), stdin = process.stdin, stdoutStream = process.stdout, signal, onReady } = {}) {
  let parsed;
  const wantJson = argv.includes('--json');
  const emit = (res) => { stdout(`${wantJson ? JSON.stringify(res.envelope, null, 2) : human(res)}\n`); return res.exit; };
  try { parsed = parseArgs(argv); } catch (e) { return emit(result(fail(e.code ?? 'BAD_INPUT', e.message, undefined, ['gw --help']), 2)); }
  const { pos, flags } = parsed;
  const [cmd, ...rest] = pos;
  if (flags.version) { stdout(`${VERSION}\n`); return 0; }
  if (!cmd || flags.help || cmd === 'help') { stdout(`${USAGE}\n`); return 0; }
  if (cmd === 'version') { stdout(`${VERSION}\n`); return 0; }
  try {
    const trustProject = flags['trust-project'] || env.GW_TRUST_PROJECT_DESCRIPTORS === '1';
    const dirs = flags['services-dir'] ? [{ path: resolve(cwd, flags['services-dir']), trust: 'user' }] : defaultDirs({ env, cwd });
    const registry = loadRegistry({ dirs, allowProject: trustProject });
    const named = flags.policy ?? env.GW_POLICY;
    const policyFile = named ?? (existsSync(join(cwd, 'gw.policy.json')) ? join(cwd, 'gw.policy.json') : null);
    let policyDoc = {}, policyIgnored = [];
    if (policyFile) { try { policyDoc = loadPolicyFile(resolve(cwd, policyFile)); } catch (e) { return emit(result(fail('BAD_INPUT', e.message, e.problems))); } }
    if (policyFile && !named && !trustProject) ({ doc: policyDoc, ignored: policyIgnored } = tightenOnly(policyDoc, { cwd }));
    const grants = [...(env.GW_APPROVE ?? '').split(',').filter(Boolean), ...flags.approve];
    const surface = cmd === 'serve' ? 'http' : cmd === 'mcp' ? 'mcp' : 'cli';
    const gw = createGateway({ registry, policyDoc, cwd, env, flxDir: flags['flx-dir'] ? resolve(cwd, flags['flx-dir']) : undefined, events: !flags['no-events'] && env.GW_EVENTS !== 'off', factory: flags.factory, approvals: grants, surface, keepEvents: surface === 'cli' });
    const warn = [...registry.errors.map((x) => `descriptor ${x.file}: ${x.problems[0]}`), ...registry.skipped.map((x) => `skipped ${x.file}: ${x.reason}`),
      ...policyIgnored.map((x) => `gw.policy.json: ignored ${x.field} (project policy may only tighten: ${x.reason}; use --trust-project or --policy)`)];
    if (!wantJson || cmd === 'mcp') for (const w of warn) stderr(`warning: ${w}\n`);

    if (cmd === 'mcp') {
      if (rest.length) return emit(result(fail('BAD_INPUT', 'usage: gw mcp'), 2));
      return (await serveStdio(createMcpServer({ gw, version: VERSION, warnings: warn }), { input: stdin, output: stdoutStream })).exit;
    }
    if (cmd === 'serve') {
      if (rest.length) return emit(result(fail('BAD_INPUT', 'usage: gw serve [--port N] [--bind ADDR]'), 2));
      const port = flags.port === undefined ? 7878 : Number(flags.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) return emit(result(fail('BAD_INPUT', '--port must be an integer 0..65535'), 2));
      const started = await startHttp({ gw, bind: flags.bind ?? '127.0.0.1', port, token: env.GW_HTTP_TOKEN || undefined, version: VERSION, warnings: warn });
      if (started.error) return emit(started.error);
      if (wantJson) stdout(`${JSON.stringify(ok({ url: started.url, surface: 'http', auth: env.GW_HTTP_TOKEN ? 'bearer' : 'none' }, [`curl ${started.url}/v1/services`]))}\n`);
      else stdout(`gw serve listening on ${started.url} (Ctrl-C to stop)\n`);
      onReady?.(started);
      await untilStopped(signal);
      await started.close();
      return 0;
    }
    if (cmd === 'mechanics') return emit(mechanicsOp(registry, rest[0]));
    if (cmd === 'services') return emit(servicesOp(gw, { gm: flags.gm, warnings: warn }));
    if (cmd === 'describe') return emit(describeOp(registry, rest[0]));
    if (cmd === 'call') {
      if (!rest[0]) return emit(result(fail('BAD_INPUT', 'usage: gw call <service>.<capability> [--input JSON]'), 2));
      const input = readInput(flags.input, cwd);
      const mode = flags.mode;
      if (mode !== undefined && !['fake', 'offline', 'real'].includes(mode)) return emit(result(fail('BAD_INPUT', '--mode must be fake, offline or real'), 2));
      return emit(await gw.call(rest[0], input, { mode, maxCostUsd: num(flags['max-cost'], 'max-cost'), run: flags.run, station: flags.station, line: flags.line, timeoutMs: flags['timeout-ms'] ? num(flags['timeout-ms'], 'timeout-ms') : undefined }));
    }
    if (cmd === 'health') return emit(await gw.health(rest[0], { timeoutMs: flags['timeout-ms'] ? num(flags['timeout-ms'], 'timeout-ms') : undefined }));
    if (cmd === 'plan' || cmd === 'run') {
      if (!rest[0]) return emit(result(fail('BAD_INPUT', `usage: gw ${cmd} <factory.json>`), 2));
      const f = resolve(cwd, rest[0]);
      if (!existsSync(f)) return emit(result(fail('NOT_FOUND', `no such file: ${rest[0]}`)));
      let doc;
      try { doc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { return emit(result(fail('BAD_INPUT', `${rest[0]} is not valid JSON: ${e.message}`))); }
      const mode = flags.mode, maxCostUsd = num(flags['max-cost'], 'max-cost');
      if (cmd === 'plan') return emit(planOp(gw, doc, { mode, approvals: grants, maxCostUsd }));
      if (mode !== undefined && !['fake', 'offline', 'real'].includes(mode)) return emit(result(fail('BAD_INPUT', '--mode must be fake, offline or real'), 2));
      const conc = flags.concurrency === undefined ? 2 : Number(flags.concurrency);
      const h = await startRun(gw, doc, { mode, approvals: grants, maxCostUsd, concurrency: conc, keepGoing: !!flags['keep-going'], dryRun: !!flags['dry-run'], resume: flags.resume, idempotencyKey: flags['idempotency-key'], timeoutMs: flags['timeout-ms'] ? num(flags['timeout-ms'], 'timeout-ms') : undefined, signal });
      if (h.error) return emit(h.error);
      if (h.run) stderr(`gw: run ${h.run} started (cancel with: gw cancel ${h.run})\n`);
      const stop = () => h.cancel();
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      try { return emit(await h.done); } finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
    }
    if (cmd === 'sync-capabilities') {
      if (rest.length !== 1) return emit(result(fail('BAD_INPUT', 'usage: gw sync-capabilities <service> [--from FILE] [--write [--prune]] [--check]'), 2));
      let fromDoc;
      if (flags.from !== undefined) {
        const f = resolve(cwd, flags.from);
        if (!existsSync(f)) return emit(result(fail('NOT_FOUND', `no such file: ${flags.from}`)));
        try { fromDoc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { return emit(result(fail('BAD_INPUT', `${flags.from} is not valid JSON: ${e.message}`))); }
      }
      return emit(await syncCapabilitiesOp(gw, rest[0], { fromDoc, fromFile: flags.from, write: !!flags.write, prune: !!flags.prune, check: !!flags.check }));
    }
    if (cmd === 'cancel') {
      if (!rest[0]) return emit(result(fail('BAD_INPUT', 'usage: gw cancel <run-id>'), 2));
      return emit(await cancelRun(gw, rest[0], { waitMs: flags['timeout-ms'] ? num(flags['timeout-ms'], 'timeout-ms') : undefined }));
    }
    return emit(result(fail('UNKNOWN_COMMAND', `unknown command "${cmd}"`, undefined, ['gw --help']), 2));
  } catch (e) {
    if (e.code === 'BAD_INPUT') return emit(result(fail('BAD_INPUT', e.message, e.details), 2));
    return emit(result(fail('INTERNAL', e.message), 1));
  }
}
