// Dialect "ab": audio-build-subsys. No envelope: success is a bare payload on stdout (--json); failure is a
// bare error.v1 object {code,message,hint,provider} on stdout plus `error [code]: msg` on stderr.
// Native exits: 0 ok, 1 generic, 2 validation family, 3 credential/billing (NOT canonical NOT_FOUND!),
// 4 content filtered (NOT canonical CONFLICT!), 5 provider/post-process/build-had-failures, 6 stream stalled,
// 7 budget, 130 interrupted.  Rule: native error `code` wins over the native exit number.
import { parseJsonLoose, isObj, stateOf } from './common.mjs';

export const id = 'ab';
export const codeTable = {
  validation_error: { code: 'BAD_INPUT' },
  unsupported_capability: { code: 'UNSUPPORTED' },
  path_escape: { code: 'PATH_DENIED' },
  file_exists: { code: 'EXISTS' },
  image_rejected: { code: 'BAD_INPUT' },
  manifest_error: { code: 'BAD_INPUT' },
  registry_error: { code: 'BAD_INPUT' },
  missing_credential: { code: 'CREDENTIAL_MISSING' },
  billing_error: { code: 'BILLING_ERROR' },
  content_filtered: { code: 'CONTENT_FILTERED', mayBill: true },
  no_audio_returned: { code: 'PROVIDER_ERROR', retryable: true },
  provider_error: { code: 'PROVIDER_ERROR', retryable: true, mayBill: true },
  post_process_error: { code: 'POST_PROCESS_ERROR' },
  stream_stalled: { code: 'STREAM_STALLED', retryable: true, mayBill: true },
  budget_exceeded: { code: 'BUDGET_EXCEEDED' },
  timeout: { code: 'TIMEOUT', retryable: true, mayBill: true },
  internal_error: { code: 'INTERNAL' },
  audio_build_error: { code: 'FAILED' },
};
export const exitTable = {
  1: { code: 'FAILED' },
  2: { code: 'BAD_INPUT' },
  3: { code: 'CREDENTIAL_MISSING' },
  4: { code: 'CONTENT_FILTERED', mayBill: true },
  5: { code: 'PROVIDER_ERROR', retryable: true, mayBill: true },
  6: { code: 'STREAM_STALLED', retryable: true, mayBill: true },
  7: { code: 'BUDGET_EXCEEDED' },
  130: { code: 'CANCELLED' },
};
// plan asset `action` and build outcome `status` -> FLX canonical state
export const stateTable = { build: 'queued', skip: 'cached', blocked: 'blocked', built: 'succeeded', skipped: 'cached', failed: 'failed' };

export function parse(raw) {
  const body = parseJsonLoose(raw.stdout);
  if (raw.exitCode === 0 && body !== undefined) return { ok: true, data: body, next: [], nativeOk: true };
  if (isObj(body) && typeof body.code === 'string' && typeof body.message === 'string') {
    return { ok: false, nativeOk: false, next: [], nativeError: { code: body.code, message: body.message, hint: body.hint ?? undefined, provider: body.provider ?? undefined } };
  }
  // `build` with failed assets: exit 5 and a normal report (schema/failed/assets) on stdout
  if (raw.exitCode === 5 && isObj(body) && typeof body.failed === 'number') {
    return { ok: false, nativeOk: false, next: [], data: body, nativeError: { code: 'build_partial', message: `${body.failed} asset(s) failed to build`, report: true } };
  }
  const m = /^error \[([\w.-]+)\]: (.*)$/m.exec(raw.stderr ?? '');
  if (m) return { ok: false, nativeOk: false, next: [], nativeError: { code: m[1], message: m[2] } };
  if (raw.exitCode === 0) return { noEnvelope: true };
  return { ok: false, nativeOk: false, next: [], nativeError: undefined };
}
export const BUILD_PARTIAL = { code: 'BUILD_PARTIAL', retryable: false };

export function summarize(data) {
  // plan assets carry `action`, build report assets carry `status`
  const rows = Array.isArray(data?.assets) ? data.assets.map((a) => [a.id, a.status ?? a.action]) : [];
  const states = rows.filter(([, s]) => typeof s === 'string').map(([station, native]) => ({ station, native, state: stateOf(stateTable, native) }));
  let state;
  if (states.length) state = states.some((s) => s.state === 'failed') ? 'failed' : states.every((s) => s.state === 'cached') ? 'cached' : 'succeeded';
  return { states, state, warnings: [] };
}
export const costUsd = (data) => (typeof data?.estimated_usd === 'number' ? data.estimated_usd : null);
