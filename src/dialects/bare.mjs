// Dialect "bare": generic subsystem with no envelope. Exit 0 -> ok (JSON payload if parsable, else text);
// non-zero -> FAILED unless the descriptor's exitCodes override maps it.
import { parseJsonLoose } from './common.mjs';

export const id = 'bare';
export const codeTable = {};
export const exitTable = { 1: { code: 'FAILED' }, 2: { code: 'BAD_INPUT' }, 3: { code: 'NOT_FOUND' }, 4: { code: 'CONFLICT' } };
export const stateTable = { 0: 'succeeded' };

export function parse(raw) {
  if (raw.exitCode === 0) {
    const body = parseJsonLoose(raw.stdout);
    return { ok: true, data: body !== undefined ? body : { text: (raw.stdout ?? '').trim() }, next: [], nativeOk: true };
  }
  return { ok: false, nativeOk: false, next: [], nativeError: undefined };
}
export const summarize = () => ({ states: [], state: undefined, warnings: [] });
export const costUsd = () => null;
