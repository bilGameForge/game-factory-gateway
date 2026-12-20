// Dialect adapters: normalise(dialectId, raw, ctx) -> {envelope, exit, native, retryable, mayBill, state, states, warnings, costUsd}
// raw = result of runCommand(). The native exit code and native error code are always preserved in
// envelope.error.details.native; the envelope's `exit` is the canonical 0..4.
import * as gf from './gf.mjs';
import * as gp from './gp.mjs';
import * as ab from './ab.mjs';
import * as aa from './aa.mjs';
import * as bare from './bare.mjs';
import { lookup, rowExit, tail } from './common.mjs';
import { ok, fail, CODE_EXIT } from '../envelope.mjs';
import { redactDeep, redact } from '../redact.mjs';

export const DIALECTS = { gf, gp, ab, aa, bare };
const ENVELOPE_DIALECTS = new Set(['gf', 'gp']); // native exit is already 0..4 and wins when 1..4

export function normalise(dialectId, raw, ctx = {}) {
  const d = DIALECTS[dialectId];
  if (!d) throw new TypeError(`unknown dialect "${dialectId}"`);
  const overrides = ctx.exitCodes ?? {};
  const ropts = ctx.redactOpts;
  const svc = ctx.service ?? 'service';
  const stderrTail = redact(tail(raw.stderr, ctx.tailChars ?? 1500).trim(), ropts);

  const failure = (code, message, o = {}) => {
    const exit = o.exit ?? CODE_EXIT[code] ?? 1;
    const native = { dialect: d.id, exit: raw.exitCode, ...(raw.signal ? { signal: raw.signal } : {}), ...(o.native ?? {}) };
    const details = { native, retryable: !!o.retryable, ...(o.mayBill ? { mayBill: true } : {}), ...(stderrTail ? { stderrTail } : {}), ...(o.result !== undefined ? { result: o.result } : {}) };
    return {
      envelope: redactDeep(fail(code, message, details, o.next ?? []), ropts), exit, native, retryable: !!o.retryable, mayBill: !!o.mayBill,
      state: o.state ?? 'failed', states: [], warnings: [], costUsd: null,
    };
  };

  const se = raw.spawnError;
  if (se) {
    if (se.code === 'ENOENT') return failure('SERVICE_NOT_FOUND', `${svc}: program not found (${se.message})`, { native: { spawnError: se.code }, next: [`set the command override env var for ${svc}`, 'gw health'] });
    if (se.code === 'EARGV') return failure('BAD_INPUT', `${svc}: ${se.message}`, { native: { spawnError: se.code } });
    return failure('SPAWN_FAILED', `${svc}: could not start (${se.message})`, { native: { spawnError: se.code } });
  }
  if (raw.aborted) return failure('CANCELLED', `${svc}: cancelled`, { state: 'cancelled', mayBill: true });
  if (raw.timedOut) return failure('TIMEOUT', `${svc}: timed out after ${ctx.timeoutMs ?? '?'} ms`, { retryable: true, mayBill: true });
  if (raw.truncated) return failure('OUTPUT_TRUNCATED', `${svc}: output exceeded the size cap and was killed`);
  if (raw.signal) return failure('KILLED_BY_SIGNAL', `${svc}: terminated by ${raw.signal}`);

  const p = d.parse(raw);
  if (p.noEnvelope) {
    if (raw.exitCode === 0) return failure('NO_ENVELOPE', `${svc}: exit 0 but stdout had no parsable ${ENVELOPE_DIALECTS.has(d.id) ? 'envelope' : 'JSON'}`, { native: { noEnvelope: true } });
    const row = lookup(d, overrides, undefined, raw.exitCode);
    return failure(row?.code ?? 'FAILED', `${svc} exited ${raw.exitCode} without an envelope`, { exit: row ? rowExit(row) : 1, retryable: row?.retryable, mayBill: row?.mayBill, native: { noEnvelope: true } });
  }
  if (p.ok) {
    if (ENVELOPE_DIALECTS.has(d.id) && raw.exitCode !== 0) return failure('PROTOCOL_MISMATCH', `${svc}: envelope says ok but exit code is ${raw.exitCode}`, { native: { nativeOk: true } });
    const s = d.summarize(p.data);
    return { envelope: redactDeep(ok(p.data, p.next ?? []), ropts), exit: 0, native: { dialect: d.id, exit: raw.exitCode }, retryable: false, mayBill: false, state: s.state ?? 'succeeded', states: s.states, warnings: s.warnings, costUsd: d.costUsd(p.data) };
  }
  // native failure
  if (ENVELOPE_DIALECTS.has(d.id) && raw.exitCode === 0) return failure('PROTOCOL_MISMATCH', `${svc}: envelope says failed but exit code is 0`, { native: { nativeOk: false } });
  const ne = p.nativeError;
  if (!ne) {
    const row = lookup(d, overrides, undefined, raw.exitCode);
    return failure(row?.code ?? 'FAILED', `${svc} exited ${raw.exitCode}`, { exit: row ? rowExit(row) : (raw.exitCode >= 1 && raw.exitCode <= 4 && ENVELOPE_DIALECTS.has(d.id) ? raw.exitCode : 1), retryable: row?.retryable, mayBill: row?.mayBill });
  }
  const partial = ne.code === 'build_partial';
  const row = partial ? ab.BUILD_PARTIAL : lookup(d, overrides, ne.code, raw.exitCode);
  // envelope dialects: an unlisted native code passes through unchanged (the exit still follows the native exit)
  const code = (ENVELOPE_DIALECTS.has(d.id) && row?.matched !== 'code' && !overrides[`code:${ne.code}`]) ? ne.code : (row?.code ?? ne.code);
  let exit = row ? rowExit({ ...row, code }) : 1;
  if (ENVELOPE_DIALECTS.has(d.id) && raw.exitCode >= 1 && raw.exitCode <= 4 && !overrides[`code:${ne.code}`]?.exit) exit = raw.exitCode;
  const sum = p.data !== undefined && p.data !== null ? d.summarize(p.data) : { states: [], warnings: [] };
  const out = failure(code, ne.message, {
    exit, retryable: row?.retryable, mayBill: row?.mayBill, next: p.next,
    native: { code: ne.code, ...(ne.hint ? { hint: ne.hint } : {}), ...(ne.provider ? { provider: ne.provider } : {}), ...(ne.details !== undefined ? { details: ne.details } : {}) },
    result: p.data ?? undefined,
  });
  out.states = sum.states; out.warnings = sum.warnings;
  return out;
}
