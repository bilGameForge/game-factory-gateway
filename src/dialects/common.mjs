// Shared helpers for dialect normalisers. A dialect turns one finished child process (exit code, stdout,
// stderr) into a gateway envelope {ok,data,error,next} plus a canonical exit 0..4.
import { CODE_EXIT } from '../envelope.mjs';

/** Parse JSON leniently: whole text, else last non-empty line, else the outermost {...} span. */
export function parseJsonLoose(text) {
  if (typeof text !== 'string') return undefined;
  const t = text.trim();
  if (!t) return undefined;
  const attempts = [t, t.split('\n').filter((l) => l.trim()).pop(), t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)];
  for (const a of attempts) { if (!a) continue; try { return JSON.parse(a); } catch { /* next */ } }
  return undefined;
}
export const tail = (s, n = 1500) => (typeof s === 'string' && s.length > n ? `…${s.slice(-n)}` : (s ?? ''));
export const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** exit for a table row: explicit row.exit, else CODE_EXIT of the gateway code, else 1. */
export const rowExit = (row) => row.exit ?? CODE_EXIT[row.code] ?? 1;

/** Look up native code/exit in a dialect table, descriptor overrides (exitCodes) win. */
export function lookup({ codeTable, exitTable }, overrides, nativeCode, nativeExit) {
  const byCode = nativeCode !== undefined ? (overrides[`code:${nativeCode}`] ?? codeTable[nativeCode]) : undefined;
  if (byCode) return { ...byCode, matched: 'code' };
  const byExit = overrides[`exit:${nativeExit}`] ?? exitTable[nativeExit];
  if (byExit) return { ...byExit, matched: 'exit' };
  return undefined;
}

/** Map a native status through a state table to a canonical FLX state ("planned" if unknown). */
export const stateOf = (table, native) => table[native] ?? 'planned';
