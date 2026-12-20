// Envelope + exit codes shared by every gw surface. Identical to game-factory's contract:
//   {ok, data, error:{code,message,details?}|null, next:string[]} and exit codes 0..4.
export const ok = (data, next = []) => ({ ok: true, data, error: null, next });
export const fail = (code, message, details, next = []) => ({
  ok: false, data: null, error: { code, message, ...(details !== undefined ? { details } : {}) }, next,
});
export const EXIT = Object.freeze({ OK: 0, FAILED: 1, USAGE: 2, NOT_FOUND: 3, CONFLICT: 4 });

// Gateway error code -> canonical exit code. Anything not listed is 1 (FAILED).
export const CODE_EXIT = Object.freeze({
  // 2: the request itself is wrong
  BAD_INPUT: 2, CYCLE: 2, UNKNOWN_TYPE: 2, UNKNOWN_COMMAND: 2, MODE_UNSUPPORTED: 2, BUDGET_REQUIRED: 2,
  PATH_DENIED: 2, UNSUPPORTED: 2, INVALID_DESCRIPTOR: 2, UNSUPPORTED_KIND: 2,
  // 3: something named does not exist
  NOT_FOUND: 3, UNKNOWN_SERVICE: 3, UNKNOWN_CAPABILITY: 3, SERVICE_NOT_FOUND: 3,
  // 4: state conflict
  CONFLICT: 4, EXISTS: 4, LOCKED: 4, AMBIGUOUS_ROUTE: 4, AMBIGUOUS_CONCEPT: 4, IDEMPOTENCY_CONFLICT: 4,
});
export const exitCodeFor = (res) => (res.ok ? 0 : (CODE_EXIT[res.error?.code] ?? 1));
export const isEnvelope = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.ok === 'boolean';
// A gateway result carries the envelope and the exit code to use; surfaces map exit -> HTTP status etc.
export const result = (envelope, exit = exitCodeFor(envelope)) => ({ envelope, exit });
