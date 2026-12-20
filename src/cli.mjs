// gw CLI. Every command accepts --json (full {ok,data,error,next} envelope). Exit codes: 0 ok, 1 failed,
// 2 bad usage/input, 3 not found, 4 conflict. main() is pure over its arguments so tests can call it directly.
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ok, fail, result } from './envelope.mjs';
import { loadRegistry, defaultDirs, GW_ROOT } from './registry.mjs';
import { concepts } from './concepts.mjs';
import { loadPolicyFile } from './policy.mjs';
import { createGateway } from './gateway.mjs';
import { planFactory } from './plan.mjs';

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
  serve | mcp                       local HTTP / MCP stdio surfaces (not in this build; see SPEC/11-roadmap.md)
Global: --json  --policy FILE  --services-dir DIR  --flx-dir DIR  --trust-project  --help
Env: GW_POLICY, GW_SERVICES_DIR, GW_TRUST_PROJECT_DESCRIPTORS=1, GW_APPROVE=<grants>, GW_FACTORY, <SERVICE>_CMD overrides.
Exit codes: 0 ok, 1 failed, 2 bad usage/input, 3 not found, 4 conflict.`;

const VALUE = new Set(['input', 'mode', 'max-cost', 'approve', 'factory', 'run', 'station', 'line', 'timeout-ms', 'policy', 'services-dir', 'flx-dir', 'gm']);
const BOOL = new Set(['json', 'no-events', 'trust-project', 'help', 'version']);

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
    text = readFileSync(f, 'utf8');
  }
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

export async function main(argv, { env = process.env, cwd = process.cwd(), stdout = (s) => process.stdout.write(s), stderr = (s) => process.stderr.write(s) } = {}) {
  let parsed;
  const wantJson = argv.includes('--json');
  const emit = (res) => { stdout(`${wantJson ? JSON.stringify(res.envelope, null, 2) : human(res)}\n`); return res.exit; };
  try { parsed = parseArgs(argv); } catch (e) { return emit(result(fail(e.code ?? 'BAD_INPUT', e.message, undefined, ['gw --help']), 2)); }
  const { pos, flags } = parsed;
  const [cmd, ...rest] = pos;
  if (flags.version) { stdout(`${VERSION}\n`); return 0; }
  if (!cmd || flags.help || cmd === 'help') { stdout(`${USAGE}\n`); return 0; }
  if (cmd === 'version') { stdout(`${VERSION}\n`); return 0; }
  if (cmd === 'serve' || cmd === 'mcp') return emit(result(fail('NOT_IMPLEMENTED', `gw ${cmd} is specified in SPEC/07-interfaces.md but not built yet (roadmap P3)`, undefined, ['gw call', 'gw plan'])));

  try {
    const trustProject = flags['trust-project'] || env.GW_TRUST_PROJECT_DESCRIPTORS === '1';
    const dirs = flags['services-dir'] ? [{ path: resolve(cwd, flags['services-dir']), trust: 'user' }] : defaultDirs({ env, cwd });
    const registry = loadRegistry({ dirs, allowProject: trustProject });
    const policyFile = flags.policy ?? env.GW_POLICY ?? (existsSync(join(cwd, 'gw.policy.json')) ? join(cwd, 'gw.policy.json') : null);
    let policyDoc = {};
    if (policyFile) { try { policyDoc = loadPolicyFile(resolve(cwd, policyFile)); } catch (e) { return emit(result(fail('BAD_INPUT', e.message, e.problems))); } }
    const grants = [...(env.GW_APPROVE ?? '').split(',').filter(Boolean), ...flags.approve];
    const gw = createGateway({ registry, policyDoc, cwd, env, flxDir: flags['flx-dir'] ? resolve(cwd, flags['flx-dir']) : undefined, events: !flags['no-events'] && env.GW_EVENTS !== 'off', factory: flags.factory, approvals: grants });
    const warn = [...registry.errors.map((x) => `descriptor ${x.file}: ${x.problems[0]}`), ...registry.skipped.map((x) => `skipped ${x.file}: ${x.reason}`)];
    if (!wantJson) for (const w of warn) stderr(`warning: ${w}\n`);

    if (cmd === 'mechanics') {
      const idx = registry.concepts();
      if (!rest[0]) return emit(result(ok({ concepts: [...idx.entries()].map(([concept, providers]) => ({ concept, providers })) }, ['gw mechanics parry']), 0));
      const r = concepts().resolve(rest[0]);
      if (r.error === 'BAD_INPUT') return emit(result(fail('BAD_INPUT', `"${rest[0]}" is not a concept (expected e.g. parry, deflect, action.defense or gm:action.defense.parry)`), 2));
      if (r.error === 'AMBIGUOUS') return emit(result(fail('AMBIGUOUS_CONCEPT', `"${rest[0]}" matches several concepts; use the full CURIE`, { candidates: r.candidates }, r.candidates.map((c) => `gw mechanics ${c}`))));
      if (r.error === 'UNKNOWN') return emit(result(fail('NOT_FOUND', `"${rest[0]}" is not a concept in the gm vocabulary`, { tagged: [...idx.keys()] }, ['gw mechanics'])));
      const providers = registry.byConcept(r.curie, { expand: true });
      if (!providers.length) return emit(result(fail('NOT_FOUND', `no capability implements ${r.curie}`, { concept: r.curie, label: r.label, narrower: r.descendants, tagged: [...idx.keys()] }, ['gw mechanics'])));
      const callable = providers.filter((p) => p.availability === 'available');
      return emit(result(ok({ concept: r.curie, label: r.label ?? null, providers }, callable.map((p) => `gw describe ${p.service}.${p.capability}`)), 0));
    }
    if (cmd === 'services') return emit(result(ok({ services: gw.services({ gm: flags.gm }), ...(warn.length ? { warnings: warn } : {}) }, ['gw describe <service>']), 0));
    if (cmd === 'describe') {
      const target = rest[0];
      if (!target) return emit(result(fail('BAD_INPUT', 'usage: gw describe <service>[.<capability>]'), 2));
      const dot = target.indexOf('.');
      const sid = dot < 0 ? target : target.slice(0, dot);
      const svc = registry.get(sid);
      if (!svc) return emit(result(fail('UNKNOWN_SERVICE', `no service "${sid}"`, { services: registry.list().map((s) => s.id) }, ['gw services'])));
      if (dot < 0) return emit(result(ok({ ...svc, capabilities: svc.capabilities.map((c) => ({ name: c.name, summary: c.summary, risk: c.risk, modes: c.modes ?? null, cost: c.cost?.model ?? 'none' })) }, svc.capabilities.slice(0, 2).map((c) => `gw describe ${sid}.${c.name}`)), 0));
      const cap = registry.capability(sid, target.slice(dot + 1));
      if (!cap) return emit(result(fail('UNKNOWN_CAPABILITY', `service "${sid}" has no capability "${target.slice(dot + 1)}"`, { available: svc.capabilities.map((c) => c.name) })));
      return emit(result(ok({ service: sid, ...cap }, [`gw call ${sid}.${cap.name} --input '{}'`]), 0));
    }
    if (cmd === 'call') {
      if (!rest[0]) return emit(result(fail('BAD_INPUT', 'usage: gw call <service>.<capability> [--input JSON]'), 2));
      const input = readInput(flags.input, cwd);
      const mode = flags.mode;
      if (mode !== undefined && !['fake', 'offline', 'real'].includes(mode)) return emit(result(fail('BAD_INPUT', '--mode must be fake, offline or real'), 2));
      return emit(await gw.call(rest[0], input, { mode, maxCostUsd: num(flags['max-cost'], 'max-cost'), run: flags.run, station: flags.station, line: flags.line, timeoutMs: flags['timeout-ms'] ? num(flags['timeout-ms'], 'timeout-ms') : undefined }));
    }
    if (cmd === 'health') return emit(await gw.health(rest[0], { timeoutMs: flags['timeout-ms'] ? num(flags['timeout-ms'], 'timeout-ms') : undefined }));
    if (cmd === 'plan') {
      if (!rest[0]) return emit(result(fail('BAD_INPUT', 'usage: gw plan <factory.json>'), 2));
      const f = resolve(cwd, rest[0]);
      if (!existsSync(f)) return emit(result(fail('NOT_FOUND', `no such file: ${rest[0]}`)));
      let doc;
      try { doc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { return emit(result(fail('BAD_INPUT', `${rest[0]} is not valid JSON: ${e.message}`))); }
      return emit(planFactory(doc, { registry, gateway: gw, mode: flags.mode, approvals: grants, maxCostUsd: num(flags['max-cost'], 'max-cost'), routes: gw.policy.doc.routes }));
    }
    return emit(result(fail('UNKNOWN_COMMAND', `unknown command "${cmd}"`, undefined, ['gw --help']), 2));
  } catch (e) {
    if (e.code === 'BAD_INPUT') return emit(result(fail('BAD_INPUT', e.message, e.details), 2));
    return emit(result(fail('INTERNAL', e.message), 1));
  }
}
