// Writes FLX `flx/1` events (kind "flx.event") as JSONL to <flxDir>/events/<writer>.jsonl.
// One writer per file, append-only (same rule as .tracker/). The gateway's writer id is "gateway".
// TODO(flx-sync): checkEventShape is a minimal local check (cheap, always on). The canonical validator is
// vendored under vendor/flx/ (scripts/sync-flx.mjs) and test GW-FLX-008 runs every emitted event type through
// it; wiring it into emit() at runtime is a P1 item in SPEC/11-roadmap.md.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createUlid, ULID_RE } from './ulid.mjs';
import { redactDeep } from './redact.mjs';

export const FLX_VERSION = 1;
export const STATES = ['planned', 'queued', 'blocked', 'running', 'succeeded', 'cached', 'skipped', 'failed', 'cancelled'];
export const ACTOR_KINDS = ['agent', 'human', 'ide', 'ci', 'service'];
const CURIE = /^[a-z][a-z0-9_]*:[A-Za-z][A-Za-z0-9_.-]*$/;
const ENTITY = /^[a-z][a-z0-9_.-]{0,127}$/;
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const WRITER_RE = /^[a-z][a-z0-9_.-]{0,63}$/;

/** Minimal shape check of one flx.event; returns string[] of problems (empty = ok). */
export function checkEventShape(ev) {
  const e = [];
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return ['event: must be an object'];
  if (ev.flx !== FLX_VERSION) e.push('flx: must be 1');
  if (ev.kind !== 'flx.event') e.push('kind: must be "flx.event"');
  if (!ULID_RE.test(ev.id ?? '')) e.push('id: must be a 26-char ULID');
  if (!TS.test(ev.t ?? '')) e.push('t: must be ISO-8601 UTC with ms and Z');
  if (!ENTITY.test(ev.factory ?? '')) e.push('factory: must match ^[a-z][a-z0-9_.-]{0,127}$');
  for (const k of ['run', 'line', 'station']) if (ev[k] !== undefined && !(typeof ev[k] === 'string' && ev[k].length > 0 && ev[k].length <= 128)) e.push(`${k}: must be a non-empty string <= 128`);
  if (!ev.actor || typeof ev.actor !== 'object' || !ACTOR_KINDS.includes(ev.actor.kind) || typeof ev.actor.id !== 'string' || !ev.actor.id) e.push('actor: needs {kind: agent|human|ide|ci|service, id}');
  if (!CURIE.test(ev.type ?? '')) e.push('type: must be a CURIE prefix:local');
  if (ev.state !== undefined && !STATES.includes(ev.state)) e.push(`state: must be one of ${STATES.join(', ')}`);
  if (ev.pct !== undefined && !(typeof ev.pct === 'number' && ev.pct >= 0 && ev.pct <= 100)) e.push('pct: must be 0..100');
  if (ev.msg !== undefined && typeof ev.msg !== 'string') e.push('msg: must be a string');
  if (ev.cost !== undefined) {
    if (!ev.cost || typeof ev.cost !== 'object') e.push('cost: must be an object');
    else if (ev.cost.usd !== undefined && !(typeof ev.cost.usd === 'number' && ev.cost.usd >= 0)) e.push('cost.usd: must be >= 0');
  }
  if (!Array.isArray(ev.refs) || !ev.refs.every((r) => typeof r === 'string')) e.push('refs: must be string[]');
  if (!ev.data || typeof ev.data !== 'object' || Array.isArray(ev.data)) e.push('data: must be an object');
  return e;
}

/**
 * createEmitter({dir, writer, enabled, factory, actor, now, ulid, redactOpts})
 * emit({type, run?, line?, station?, state?, pct?, msg?, cost?, refs?, data?, factory?}) -> event
 * Invalid events throw (programming error). Disk errors never throw: they are recorded in emitter.errors.
 */
export function createEmitter({ dir = '.flx', writer = 'gateway', enabled = true, factory = 'adhoc', actor = { kind: 'service', id: 'gateway' }, now = Date.now, ulid = createUlid({ now }), redactOpts, memory = false } = {}) {
  if (!WRITER_RE.test(writer)) throw new TypeError(`invalid writer id "${writer}"`);
  const file = join(dir, 'events', `${writer}.jsonl`);
  const emitter = { file, writer, enabled, events: [], errors: [], ulid };
  emitter.emit = (f) => {
    const ev = redactDeep({
      flx: FLX_VERSION, kind: 'flx.event', id: ulid(), t: new Date(now()).toISOString(), factory: f.factory ?? factory,
      ...(f.run ? { run: f.run } : {}), ...(f.line ? { line: f.line } : {}), ...(f.station ? { station: f.station } : {}),
      actor: f.actor ?? actor, type: f.type,
      ...(f.state ? { state: f.state } : {}), ...(f.pct !== undefined ? { pct: f.pct } : {}),
      ...(f.msg !== undefined ? { msg: f.msg } : {}), ...(f.cost ? { cost: f.cost } : {}),
      refs: f.refs ?? [], data: f.data ?? {},
    }, redactOpts);
    const problems = checkEventShape(ev);
    if (problems.length) throw new TypeError(`invalid flx.event: ${problems.join('; ')}`);
    if (!enabled) return ev;
    if (memory) emitter.events.push(ev);
    try { mkdirSync(join(dir, 'events'), { recursive: true }); appendFileSync(file, `${JSON.stringify(ev)}\n`); }
    catch (err) { emitter.errors.push(err.message); }
    return ev;
  };
  return emitter;
}
