// Dialect "gf": game-factory. stdout carries {ok,data,error,next}; exit 0 ok,1 failed,2 usage/BAD_INPUT,
// 3 NOT_FOUND/UNKNOWN_CAPABILITY,4 CONFLICT/EXISTS. Already the gateway's canonical form (identity mapping).
import { parseJsonLoose, isObj } from './common.mjs';

export const id = 'gf';
// Native envelope error code -> gateway code (row.code) with retry hints. Exit comes from the native exit.
export const codeTable = {
  BAD_INPUT: { code: 'BAD_INPUT' },
  UNKNOWN_CAPABILITY: { code: 'UNKNOWN_CAPABILITY' },
  NOT_FOUND: { code: 'NOT_FOUND' },
  EXISTS: { code: 'EXISTS' },
  CONFLICT: { code: 'CONFLICT' },
  FORBIDDEN: { code: 'FORBIDDEN' },
  UNAUTHORIZED: { code: 'FORBIDDEN' },
  INTERNAL: { code: 'INTERNAL' },
};
// Native process exit -> gateway code, used only when no parsable envelope came back.
export const exitTable = {
  1: { code: 'FAILED' }, 2: { code: 'BAD_INPUT' }, 3: { code: 'NOT_FOUND' }, 4: { code: 'CONFLICT' },
};
export const stateTable = { ok: 'succeeded', failed: 'failed' };

export function parse(raw) {
  const env = parseJsonLoose(raw.stdout);
  if (!isObj(env) || typeof env.ok !== 'boolean') return { noEnvelope: true };
  const next = Array.isArray(env.next) ? env.next.filter((n) => typeof n === 'string') : [];
  if (env.ok) return { ok: true, data: env.data ?? null, next, nativeOk: true };
  const e = isObj(env.error) ? env.error : {};
  return { ok: false, nativeOk: false, data: env.data ?? null, next, nativeError: { code: String(e.code ?? 'FAILED'), message: String(e.message ?? 'failed'), details: e.details } };
}
export const summarize = (data) => ({ states: [], state: undefined, warnings: [], data });
export const costUsd = () => null;
