// Dialect "aa": ai-audio-pipeline. Success: bare result JSON on stdout, exit 0. Failure: one JSON line
// {"error":{code,message,details}} on STDERR (with --json) or "CODE: message"; exits 0..10 by error class
// (4 BACKEND_UNAVAILABLE is NOT canonical CONFLICT; 3 PATH_BOUNDARY_ERROR is NOT canonical NOT_FOUND).
import { parseJsonLoose, isObj } from './common.mjs';

export const id = 'aa';
export const codeTable = {
  PIPELINE_ERROR: { code: 'FAILED' },
  VALIDATION_ERROR: { code: 'BAD_INPUT' },
  PATH_BOUNDARY_ERROR: { code: 'PATH_DENIED' },
  BACKEND_UNAVAILABLE: { code: 'BACKEND_UNAVAILABLE' },
  BACKEND_TIMEOUT: { code: 'TIMEOUT', retryable: true, mayBill: true },
  BACKEND_RESPONSE_ERROR: { code: 'PROVIDER_ERROR', retryable: true, mayBill: true },
  STEM_SYNC_ERROR: { code: 'STEM_SYNC_ERROR' },
  CROSSFADE_ERROR: { code: 'POST_PROCESS_ERROR' },
  GODOT_INTEGRATION_ERROR: { code: 'INTEGRATION_ERROR' },
  PLAYBACK_UNAVAILABLE: { code: 'PLAYBACK_UNAVAILABLE' },
};
export const exitTable = {
  1: { code: 'FAILED' }, 2: { code: 'BAD_INPUT' }, 3: { code: 'PATH_DENIED' }, 4: { code: 'BACKEND_UNAVAILABLE' },
  5: { code: 'TIMEOUT', retryable: true, mayBill: true }, 6: { code: 'PROVIDER_ERROR', retryable: true, mayBill: true },
  7: { code: 'STEM_SYNC_ERROR' }, 8: { code: 'POST_PROCESS_ERROR' }, 9: { code: 'INTEGRATION_ERROR' }, 10: { code: 'PLAYBACK_UNAVAILABLE' },
};
export const stateTable = { 0: 'succeeded' }; // any non-zero exit -> failed

export function parse(raw) {
  if (raw.exitCode === 0) {
    const body = parseJsonLoose(raw.stdout);
    return body === undefined ? { noEnvelope: true } : { ok: true, data: body, next: [], nativeOk: true };
  }
  const lines = (raw.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const l of [...lines].reverse()) {
    if (!l.startsWith('{')) continue;
    const j = parseJsonLoose(l);
    if (isObj(j) && isObj(j.error) && typeof j.error.code === 'string') {
      return { ok: false, nativeOk: false, next: [], nativeError: { code: j.error.code, message: String(j.error.message ?? ''), details: j.error.details } };
    }
  }
  const m = /^([A-Z][A-Z_]+): (.*)$/m.exec(raw.stderr ?? '');
  if (m) return { ok: false, nativeOk: false, next: [], nativeError: { code: m[1], message: m[2] } };
  return { ok: false, nativeOk: false, next: [], nativeError: undefined };
}
export const summarize = () => ({ states: [], state: undefined, warnings: [] });
export const costUsd = () => null;
