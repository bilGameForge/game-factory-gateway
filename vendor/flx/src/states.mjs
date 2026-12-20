// Canonical station state machine (normative; see SPEC/02-flx-format.md section "State machine").
export const STATES = ['planned', 'queued', 'blocked', 'running', 'succeeded', 'cached', 'skipped', 'failed', 'cancelled'];
export const TERMINAL = ['succeeded', 'cached', 'skipped', 'failed', 'cancelled'];
export const DONE_OK = ['succeeded', 'cached', 'skipped'];

/** Allowed transitions. A station with no previous state may enter any state. Same-state is always allowed. */
export const TRANSITIONS = {
  planned: ['queued', 'blocked', 'running', 'cached', 'skipped', 'cancelled'],
  queued: ['running', 'blocked', 'cached', 'skipped', 'cancelled', 'succeeded', 'failed'],
  blocked: ['queued', 'running', 'skipped', 'cancelled', 'failed'],
  running: ['succeeded', 'failed', 'blocked', 'cancelled', 'queued'],
  succeeded: ['queued', 'running', 'cached'],
  cached: ['queued', 'running'],
  skipped: ['queued', 'running'],
  failed: ['queued', 'running', 'skipped', 'cancelled'],
  cancelled: ['queued', 'running', 'planned'],
};

export function checkTransition(from, to) {
  if (!STATES.includes(to)) return false;
  if (from === null || from === undefined) return true;
  if (!STATES.includes(from)) return false;
  return from === to || TRANSITIONS[from].includes(to);
}

export const RUN_FINAL = ['succeeded', 'failed', 'cancelled'];

/** Line (or factory) rollup of station states. See SPEC/04 "Rollup". */
export function rollup(states) {
  if (states.length === 0) return 'planned';
  const has = (s) => states.includes(s);
  if (has('failed')) return 'failed';
  if (has('running')) return 'running';
  if (has('blocked')) return 'blocked';
  if (states.every((s) => DONE_OK.includes(s))) {
    if (states.every((s) => s === 'skipped')) return 'skipped';
    if (states.every((s) => s === 'cached' || s === 'skipped')) return 'cached';
    return 'succeeded';
  }
  if (states.every((s) => s === 'cancelled' || s === 'skipped')) return 'cancelled';
  if (states.some((s) => DONE_OK.includes(s) || s === 'cancelled')) return 'running';
  if (has('queued')) return 'queued';
  return 'planned';
}
