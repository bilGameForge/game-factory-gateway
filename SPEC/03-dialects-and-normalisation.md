# 03 Dialects and normalisation

Every subsystem answers in its own way. A **dialect** is a small adapter that turns one finished child process
(`exitCode`, `signal`, `stdout`, `stderr`, `timedOut`, `aborted`, `truncated`, `spawnError`) into:

```
{ envelope: {ok, data, error:{code,message,details?}|null, next[]},
  exit: 0..4,            // canonical exit code
  native: {dialect, exit, code?, ...},   // what the subsystem actually said (also in error.details.native)
  retryable, mayBill,    // hints for the orchestrator and for cost accounting
  state, states[],       // FLX canonical state(s) derived from the result
  warnings[], costUsd }
```

Built and tested: `gf`, `gp`, `ab`, `aa`, `bare` (tests GW-DLG-*; fixtures in `test/fixtures/dialects/`).
This document is drift-guarded: test **GW-DLG-008** fails if a native or gateway code in a dialect table is not
written here in backticks.

## Canonical contract

* Envelope: `{ok, data, error, next}`. On failure `data` is `null` and `error.details.native` always holds the
  native code and exit; for failed runs that carried a result the full result is kept in `error.details.result`.
* Exit codes: `0` ok, `1` failed, `2` usage / bad input, `3` not found, `4` conflict.
* Native exit codes **3 and 4 collide** with the canonical meaning in `ab` and `aa` (3 = credentials / path
  boundary, 4 = content filtered / backend unavailable). They are always mapped through the code table, never
  passed through, so `exit 3` from the gateway always means "something named does not exist".

## Common pre-checks (every dialect, in this order)

| Condition | Gateway code | Exit | Retryable | Notes |
|---|---|---|---|---|
| spawn error `ENOENT` | `SERVICE_NOT_FOUND` | 3 | no | hint: set the `<SERVICE>_CMD` override |
| spawn error `EARGV` (argv unsafe) | `BAD_INPUT` | 2 | no | NUL, oversize, empty program |
| any other spawn error | `SPAWN_FAILED` | 1 | no | e.g. `EACCES` |
| aborted by the caller | `CANCELLED` | 1 | no | state `cancelled`, `mayBill` true |
| hard timeout | `TIMEOUT` | 1 | **yes** | process group killed, `mayBill` true |
| output over the cap | `OUTPUT_TRUNCATED` | 1 | no | child killed |
| killed by a signal | `KILLED_BY_SIGNAL` | 1 | no | |
| exit 0 but no parsable output | `NO_ENVELOPE` | 1 | no | |
| envelope `ok` disagrees with exit (`gf`, `gp`) | `PROTOCOL_MISMATCH` | 1 | no | `ok:true` with exit != 0, or `ok:false` with exit 0 |

Gateway-originated codes that do not come from a child (policy and routing):

| Code | Exit | Raised by |
|---|---|---|
| `BAD_INPUT` | 2 | schema validation, argv rendering, CLI usage |
| `UNKNOWN_COMMAND` | 2 | CLI |
| `UNKNOWN_SERVICE`, `UNKNOWN_CAPABILITY` | 3 | routing |
| `AMBIGUOUS_ROUTE` | 4 | a logical name with several providers and no deciding route or priority |
| `AMBIGUOUS_CONCEPT` | 4 | a concept name matching several vocabulary entries |
| `UNSUPPORTED` | 2 | calling a `proposed` capability |
| `UNSUPPORTED_KIND` | 2 | calling a non-`cli` service in this build |
| `MODE_UNSUPPORTED` | 2 | the capability does not support the mode |
| `PATH_DENIED` | 2 | path confinement |
| `BUDGET_REQUIRED` | 2 | billable call without a cap |
| `APPROVAL_REQUIRED` | 1 | needs `--approve` / `GW_APPROVE` |
| `FORBIDDEN` | 1 | policy deny list, mode or risk not allowed, surface restriction |
| `BUDGET_EXCEEDED` | 1 | estimate over a cap or remaining budget (`details.scope`: call, run, factory, day) |
| `COST_UNKNOWN` | 1 | unknown cost and `unknownCost: deny` |
| `LOOP_DETECTED` | 1 | hop depth reached `maxDepth` |
| `SERVICE_DOWN` | 1 | `gw health` found a service down |
| `INVALID_DESCRIPTOR` | 2 | descriptor validation |
| `IDEMPOTENCY_CONFLICT` | 4 | orchestrator: an explicit `--idempotency-key` reused with a different request |
| `LOCKED` | 4 | orchestrator: another run holds the factory's run lock |
| `RUN_FAILED` | 1 | orchestrator: a station failed (dependants are blocked) |
| `CANCELLED` | 1 | orchestrator: run cancelled (also the single-call abort) |
| `CANCEL_REFUSED` | 1 | `gw cancel` could not prove the lock's pid is the run's process |
| `INTERNAL` | 1 | gateway bug; includes the message |

## Dialect `gf`: game-factory

Native: stdout `{ok,data,error,next}`; exit 0 ok, 1 failed, 2 usage or `BAD_INPUT`, 3 `NOT_FOUND` or unknown
capability, 4 `CONFLICT` or `EXISTS`. This is the canonical form, so the mapping is the identity.

| Native `error.code` | Gateway code | Exit | Notes |
|---|---|---|---|
| `BAD_INPUT` | `BAD_INPUT` | native (2) | |
| `UNKNOWN_CAPABILITY` | `UNKNOWN_CAPABILITY` | native (3) | |
| `NOT_FOUND` | `NOT_FOUND` | native (3) | |
| `EXISTS` | `EXISTS` | native (4) | |
| `CONFLICT` | `CONFLICT` | native (4) | |
| `FORBIDDEN` | `FORBIDDEN` | native | |
| `UNAUTHORIZED` | `FORBIDDEN` | native | folded into one code |
| `INTERNAL` | `INTERNAL` | native (1) | |
| any other | passed through unchanged | native exit | e.g. a subsystem-specific `TRACKER_LOCKED` stays `TRACKER_LOCKED` |

| Native exit (no envelope) | Gateway code | Exit |
|---|---|---|
| 1 | `FAILED` | 1 |
| 2 | `BAD_INPUT` | 2 |
| 3 | `NOT_FOUND` | 3 |
| 4 | `CONFLICT` | 4 |

`next` hints are copied through. State: `ok` becomes `succeeded`, a failure `failed`.

## Dialect `gp`: game-pipeline

Same envelope and exits as `gf`, plus pipeline-specific codes.

| Native `error.code` | Gateway code | Exit | Retryable | Notes |
|---|---|---|---|---|
| `BAD_INPUT` | `BAD_INPUT` | 2 | no | |
| `CYCLE` | `CYCLE` | 2 | no | manifest graph has a cycle |
| `UNKNOWN_TYPE` | `UNKNOWN_TYPE` | 2 | no | stage type not registered |
| `NOT_FOUND` | `NOT_FOUND` | 3 | no | manifest or stage missing |
| `EXISTS` | `EXISTS` | 4 | no | |
| `CONFLICT` | `CONFLICT` | 4 | no | |
| `LOCKED` | `LOCKED` | 4 | no | another run holds the state lock |
| `BUDGET` | `BUDGET_EXCEEDED` | 1 | no | **renamed**: the native name is `BUDGET` |
| `TRANSIENT` | `TRANSIENT` | 1 | **yes** | provider hiccup |
| `TASK_FAILED` | `TASK_FAILED` | 1 | no | a run whose stages failed; the full run result is kept in `error.details.result` |

Native plan statuses and run outcomes map to FLX canonical station states (used for `flx:station.state` and for
`data.states` in orchestrated runs):

| Native | FLX state |
|---|---|
| `CACHED` | `cached` |
| `STALE`, `PENDING` | `queued` |
| `BLOCKED` | `blocked` |
| `DISABLED` | `skipped` |
| `BUILT` | `succeeded` |
| `FAILED` | `failed` |
| `SKIPPED` | `skipped` |
| `SKIPPED_BUDGET` | `skipped` (also adds a warning `stage <id>: SKIPPED_BUDGET`) |

A plan or run result with several stages yields one state per stage (`states[]`) and an overall state: `failed`
if any stage failed, `cached` if all are cached, else `succeeded`. `costUsd` is read from `data.spent_usd`.

## Dialect `ab`: audio-build-subsys

No envelope. Success is a bare JSON payload on stdout (with `--json`), exit 0. Failure is a bare error object
`{code, message, hint, provider}` on stdout and `error [code]: message` on stderr. **Rule: the native error `code`
wins over the native exit number** (several different codes share exit 2 or 5).

| Native `code` | Gateway code | Exit | Retryable | May bill |
|---|---|---|---|---|
| `validation_error` | `BAD_INPUT` | 2 | no | no |
| `unsupported_capability` | `UNSUPPORTED` | 2 | no | no |
| `path_escape` | `PATH_DENIED` | 2 | no | no |
| `file_exists` | `EXISTS` | 4 | no | no |
| `image_rejected` | `BAD_INPUT` | 2 | no | no |
| `manifest_error` | `BAD_INPUT` | 2 | no | no |
| `registry_error` | `BAD_INPUT` | 2 | no | no |
| `missing_credential` | `CREDENTIAL_MISSING` | 1 | no | no |
| `billing_error` | `BILLING_ERROR` | 1 | no | no |
| `content_filtered` | `CONTENT_FILTERED` | 1 | no | **yes** |
| `no_audio_returned` | `PROVIDER_ERROR` | 1 | **yes** | no |
| `provider_error` | `PROVIDER_ERROR` | 1 | **yes** | **yes** |
| `post_process_error` | `POST_PROCESS_ERROR` | 1 | no | no |
| `stream_stalled` | `STREAM_STALLED` | 1 | **yes** | **yes** |
| `budget_exceeded` | `BUDGET_EXCEEDED` | 1 | no | no |
| `timeout` | `TIMEOUT` | 1 | **yes** | **yes** |
| `internal_error` | `INTERNAL` | 1 | no | no |
| `audio_build_error` | `FAILED` | 1 | no | no |

Used only when no error object could be parsed (native exit to gateway code):

| Native exit | Gateway code | Exit | Notes |
|---|---|---|---|
| 1 | `FAILED` | 1 | |
| 2 | `BAD_INPUT` | 2 | validation family |
| 3 | `CREDENTIAL_MISSING` | 1 | **not** canonical 3 |
| 4 | `CONTENT_FILTERED` | 1 | **not** canonical 4; may bill |
| 5 | `PROVIDER_ERROR` | 1 | retryable, may bill |
| 6 | `STREAM_STALLED` | 1 | retryable, may bill |
| 7 | `BUDGET_EXCEEDED` | 1 | |
| 130 | `CANCELLED` | 1 | interrupted |

**Build-partial rule.** `build` exits 5 and prints a normal report (with a numeric `failed` count) when some
assets failed. That is not a provider error. The adapter turns it into `BUILD_PARTIAL` (exit 1, not retryable)
with the whole report in `error.details.result`, so a caller can see which assets built.

Plan asset `action` and build outcome `status` map to FLX states: `build` becomes `queued`, `skip` `cached`,
`blocked` `blocked`, `built` `succeeded`, `skipped` `cached`, `failed` `failed`. `costUsd` is read from
`data.estimated_usd` of a plan.

## Dialect `aa`: ai-audio-pipeline

Success: bare result JSON on stdout, exit 0. Failure: one JSON line `{"error":{code,message,details}}` on
**stderr** (with `--json`), otherwise `CODE: message`; exits 0..10 by error class.

| Native `error.code` | Gateway code | Exit | Retryable | May bill |
|---|---|---|---|---|
| `PIPELINE_ERROR` | `FAILED` | 1 | no | no |
| `VALIDATION_ERROR` | `BAD_INPUT` | 2 | no | no |
| `PATH_BOUNDARY_ERROR` | `PATH_DENIED` | 2 | no | no |
| `BACKEND_UNAVAILABLE` | `BACKEND_UNAVAILABLE` | 1 | no | no |
| `BACKEND_TIMEOUT` | `TIMEOUT` | 1 | **yes** | **yes** |
| `BACKEND_RESPONSE_ERROR` | `PROVIDER_ERROR` | 1 | **yes** | **yes** |
| `STEM_SYNC_ERROR` | `STEM_SYNC_ERROR` | 1 | no | no |
| `CROSSFADE_ERROR` | `POST_PROCESS_ERROR` | 1 | no | no |
| `GODOT_INTEGRATION_ERROR` | `INTEGRATION_ERROR` | 1 | no | no |
| `PLAYBACK_UNAVAILABLE` | `PLAYBACK_UNAVAILABLE` | 1 | no | no |

| Native exit (no parsable error) | Gateway code | Exit |
|---|---|---|
| 1 | `FAILED` | 1 |
| 2 | `BAD_INPUT` | 2 |
| 3 | `PATH_DENIED` | 2 (**not** canonical 3) |
| 4 | `BACKEND_UNAVAILABLE` | 1 (**not** canonical 4) |
| 5 | `TIMEOUT` | 1, retryable, may bill |
| 6 | `PROVIDER_ERROR` | 1, retryable, may bill |
| 7 | `STEM_SYNC_ERROR` | 1 |
| 8 | `POST_PROCESS_ERROR` | 1 |
| 9 | `INTEGRATION_ERROR` | 1 |
| 10 | `PLAYBACK_UNAVAILABLE` | 1 |

State: exit 0 is `succeeded`, any other exit `failed`. No cost is reported by this subsystem, so its billable
capabilities declare `cost.model: "unknown"` and the policy `unknownCost` rule applies ([04](04-routing-and-policy.md)).

## Dialect `bare`

For a future subsystem that has no convention. Exit 0 is ok with the parsed JSON (or `{"text": "..."}`) as
`data`; any other exit is `FAILED` unless the descriptor's `exitCodes` maps it.

## Per-service overrides: `exitCodes`

A descriptor may override or extend the dialect tables:

```json
"exitCodes": {
  "exit:7": { "code": "BUDGET_EXCEEDED" },
  "code:rate_limited": { "code": "RATE_LIMITED", "exit": 1, "retryable": true }
}
```

Lookup order: descriptor `code:` entry, dialect code table, descriptor `exit:` entry, dialect exit table.
Test GW-REG-010 asserts the starter descriptors agree with the dialect tables so the two cannot drift.

## Redaction

Everything that leaves a dialect is passed through the redactor: `AIza...` keys, `sk-...`, `gh*_...` tokens,
`Bearer ...`, `x-goog-api-key`, `?key=` and `api_key=` query values, `password` / `secret` / `token` pairs, and the
verbatim value of any secret environment variable the gateway knows about. Stderr is kept only as a short tail
(`error.details.stderrTail`, 1500 characters), after redaction.

## Adding a dialect

1. Create `src/dialects/<id>.mjs` exporting `id`, `codeTable`, `exitTable`, `stateTable`, `parse(raw)`,
   `summarize(data)` and optionally `costUsd(data)`.
2. Register it in `src/dialects/index.mjs` and in the schema enum.
3. Add table-driven fixtures in `test/fixtures/dialects/<id>.json` and document every code here (GW-DLG-008).
