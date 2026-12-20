// Dialect "gp": game-pipeline. Same envelope and exit codes as game-factory (0/1/2/3/4) plus pipeline codes.
// run failures: ok=false, error.code TASK_FAILED, data = full run result (kept in error.details.result).
import { parseJsonLoose, isObj, stateOf } from './common.mjs';

export const id = 'gp';
export const codeTable = {
  BAD_INPUT: { code: 'BAD_INPUT' },
  CYCLE: { code: 'CYCLE' },
  UNKNOWN_TYPE: { code: 'UNKNOWN_TYPE' },
  NOT_FOUND: { code: 'NOT_FOUND' },
  EXISTS: { code: 'EXISTS' },
  CONFLICT: { code: 'CONFLICT' },
  LOCKED: { code: 'LOCKED' },
  BUDGET: { code: 'BUDGET_EXCEEDED' },
  TRANSIENT: { code: 'TRANSIENT', retryable: true },
  TASK_FAILED: { code: 'TASK_FAILED' },
};
export const exitTable = {
  1: { code: 'FAILED' }, 2: { code: 'BAD_INPUT' }, 3: { code: 'NOT_FOUND' }, 4: { code: 'CONFLICT' },
};
// Native plan status / run outcome -> FLX canonical station state.
export const stateTable = {
  CACHED: 'cached', STALE: 'queued', PENDING: 'queued', BLOCKED: 'blocked', DISABLED: 'skipped',
  BUILT: 'succeeded', FAILED: 'failed', SKIPPED: 'skipped', SKIPPED_BUDGET: 'skipped',
};

export function parse(raw) {
  const env = parseJsonLoose(raw.stdout);
  if (!isObj(env) || typeof env.ok !== 'boolean') return { noEnvelope: true };
  const next = Array.isArray(env.next) ? env.next.filter((n) => typeof n === 'string') : [];
  if (env.ok) return { ok: true, data: env.data ?? null, next, nativeOk: true };
  const e = isObj(env.error) ? env.error : {};
  return { ok: false, nativeOk: false, data: env.data ?? null, next, nativeError: { code: String(e.code ?? 'FAILED'), message: String(e.message ?? 'failed'), details: e.details } };
}

/** Per-station native statuses from a plan (data.stages[]) or run (data.stages{id:{status}}) result. */
export function stationStates(data) {
  const stages = data?.stages;
  const rows = Array.isArray(stages) ? stages.map((s) => [s.id, s.status]) : isObj(stages) ? Object.entries(stages).map(([k, v]) => [k, v?.status]) : [];
  return rows.filter(([, s]) => typeof s === 'string').map(([station, native]) => ({ station, native, state: stateOf(stateTable, native) }));
}
export function summarize(data) {
  const states = stationStates(data);
  const warnings = states.filter((s) => s.native === 'SKIPPED_BUDGET').map((s) => `stage ${s.station}: SKIPPED_BUDGET`);
  let state;
  if (states.length) state = states.some((s) => s.state === 'failed') ? 'failed' : states.every((s) => s.state === 'cached') ? 'cached' : 'succeeded';
  return { states, state, warnings };
}
export const costUsd = (data) => (typeof data?.spent_usd === 'number' ? data.spent_usd : null);
