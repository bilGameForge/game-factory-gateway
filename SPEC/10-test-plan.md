# 10 Test plan

All tests are zero-dependency `node --test` files under `test/`. `npm run verify` runs the static checks
(`scripts/check.mjs`) and then the whole suite. Subsystem behaviour is exercised against a **fake service**
(`test/fixtures/fake-service.mjs`, descriptor `test/fixtures/services/fake.service.json`) and against recorded
**dialect fixtures** (`test/fixtures/dialects/*.json`), so the suite needs no Python, no network and no money.

## How ids work

* `GW-<AREA>-<nnn>` is the stable id of a case; it appears at the start of the test title.
* `scripts/check.mjs` fails the build if a test uses an id missing from this document, or if a row marked `done`
  has no test.
* Status: `done` (implemented and passing), `P1`, `P2`, `P3`, `P4` (planned in that roadmap phase, see
  [11](11-roadmap.md)).
* The dialect fixture tests are generated per fixture row and named `GW-DLG-GF-nnn`, `GW-DLG-GP-nnn`,
  `GW-DLG-AB-nnn`, `GW-DLG-AA-nnn`.

## Summary

| Area | Done | Planned |
|---|---|---|
| Registry and descriptors | 13 | 0 |
| Routing by concept (`implements[]`, `gw mechanics`) | 6 | 0 |
| Dialect adapters and normalisation | 5 + fixtures | 0 |
| Argv templates | 5 | 0 |
| Process runner | 5 | 0 |
| Redaction | 1 | 2 |
| Policy engine | 16 | 0 |
| End-to-end call pipeline (fake subsystem) | 17 | 0 |
| Plan: topological order and verdicts | 6 | 0 |
| FLX events | 8 | 0 |
| CLI surface | 17 | 0 |
| Vendored FLX sync | 4 | 0 |
| Integration against live subsystems | 0 | 8 |
| Orchestration | 17 | 0 |
| HTTP surface | 9 | 0 |
| MCP surface | 0 | 6 |
| Capability sync | 0 | 2 |

## Registry and descriptors

| ID | Case | Status | File |
|---|---|---|---|
| GW-REG-001 | starter descriptors load without errors | done | `test/registry.test.mjs` |
| GW-REG-002 | schema violations are reported | done | `test/registry.test.mjs` |
| GW-REG-003 | argv template referencing an unknown input is rejected | done | `test/registry.test.mjs` |
| GW-REG-004 | duplicate capability names and bad argv elements are rejected | done | `test/registry.test.mjs` |
| GW-REG-005 | http endpoints must be loopback unless remote is allowed | done | `test/registry.test.mjs` |
| GW-REG-006 | cost estimator must be a read capability of the same service | done | `test/registry.test.mjs` |
| GW-REG-007 | file name must match id; project descriptors are skipped unless trusted | done | `test/registry.test.mjs` |
| GW-REG-008 | command resolution: env override, sibling, PATH | done | `test/registry.test.mjs` |
| GW-REG-009 | routing: direct, logical, ambiguity, routes, priority | done | `test/registry.test.mjs` |
| GW-REG-010 | descriptor exitCodes agree with the dialect tables (drift guard) | done | `test/registry.test.mjs` |
| GW-REG-011 | published descriptors contain no absolute or private paths | done | `test/registry.test.mjs` |
| GW-REG-012 | every starter descriptor has a health check and env secrets only for real mode | done | `test/registry.test.mjs` |
| GW-REG-013 | fixture registry loads | done | `test/registry.test.mjs` |
| GW-REG-014 | input validation enforces `exclusiveMinimum`/`exclusiveMaximum` (used by synced game-factory schemas) | done | `test/registry.test.mjs` |

## Routing by concept (`implements[]`, `gw mechanics`)

| ID | Case | Status | File |
|---|---|---|---|
| GW-MECH-001 | concept index answers "who implements gm:parry" from descriptor tags | done | `test/registry.test.mjs` |
| GW-MECH-002 | proposed capabilities are listed but flagged | done | `test/registry.test.mjs` |
| GW-MECH-003 | implements[] tags must be CURIEs | done | `test/registry.test.mjs` |
| GW-MECH-004 | hierarchy expansion: a parent concept returns providers of every narrower concept | done | `test/registry.test.mjs` |
| GW-MECH-005 | every implements[] tag in the starter descriptors exists in the vendored gm vocab | done | `test/registry.test.mjs` |
| GW-MECH-006 | concept resolution: short names, aliases, ambiguity and bad input | done | `test/registry.test.mjs` |

## Dialect adapters and normalisation

| ID | Case | Status | File |
|---|---|---|---|
| GW-DLG-000 | common failures: ENOENT, timeout, abort, truncation, signal, bad argv | done | `test/dialects.test.mjs` |
| GW-DLG-005 | descriptor exitCodes override dialect tables | done | `test/dialects.test.mjs` |
| GW-DLG-006 | bare dialect wraps text and JSON stdout | done | `test/dialects.test.mjs` |
| GW-DLG-007 | every gateway code in a dialect table has a defined exit in 0..4 | done | `test/dialects.test.mjs` |
| GW-DLG-008 | SPEC/03 documents every native code and exit of every dialect (drift guard) | done | `test/dialects.test.mjs` |
| GW-DLG-GF-001 .. 011 | table-driven `gf` cases from `test/fixtures/dialects/gf.json` (see [03](03-dialects-and-normalisation.md)) | done | `test/dialects.test.mjs` |
| GW-DLG-GP-001 .. 009 | table-driven `gp` cases from `test/fixtures/dialects/gp.json` (see [03](03-dialects-and-normalisation.md)) | done | `test/dialects.test.mjs` |
| GW-DLG-AB-001 .. 012 | table-driven `ab` cases from `test/fixtures/dialects/ab.json` (see [03](03-dialects-and-normalisation.md)) | done | `test/dialects.test.mjs` |
| GW-DLG-AA-001 .. 010 | table-driven `aa` cases from `test/fixtures/dialects/aa.json` (see [03](03-dialects-and-normalisation.md)) | done | `test/dialects.test.mjs` |

## Argv templates

| ID | Case | Status | File |
|---|---|---|---|
| GW-ARG-001 | template rendering: literals, positionals, flags, switches, repeat, modeMap | done | `test/argv-run.test.mjs` |
| GW-ARG-002 | missing required positional is BAD_INPUT | done | `test/argv-run.test.mjs` |
| GW-ARG-003 | option injection: values starting with "-" are rejected unless join "=" or allowDash | done | `test/argv-run.test.mjs` |
| GW-ARG-004 | NUL bytes, oversize values and bad types are rejected | done | `test/argv-run.test.mjs` |
| GW-ARG-005 | shell metacharacters are passed verbatim, never interpreted | done | `test/argv-run.test.mjs` |

## Process runner

| ID | Case | Status | File |
|---|---|---|---|
| GW-RUN-001 | timeout kills the process and reports timedOut | done | `test/argv-run.test.mjs` |
| GW-RUN-002 | missing program yields spawnError ENOENT, not a throw | done | `test/argv-run.test.mjs` |
| GW-RUN-003 | output cap kills runaway output | done | `test/argv-run.test.mjs` |
| GW-RUN-004 | abort signal cancels | done | `test/argv-run.test.mjs` |
| GW-RUN-005 | scrubEnv passes only the allowlist; secrets only when allowed | done | `test/argv-run.test.mjs` |

## Redaction

| ID | Case | Status | File |
|---|---|---|---|
| GW-SEC-001 | redaction patterns and verbatim env secrets | done | `test/argv-run.test.mjs` |
| GW-SEC-002 | fuzz: oversized, nested and prototype-polluting input JSON never reaches argv or crashes the gateway (input guard; argv count/total caps; seeded fuzz through `gateway.call`, HTTP `/v1/call` `/v1/plan` `/v1/runs` and MCP; 1 MiB cap on HTTP body, MCP line and CLI `--input`; malformed factory documents are 400, not 500) | done | `test/fuzz.test.mjs` |
| GW-SEC-003 | a hostile descriptor in `.gw/services` is skipped by default (end to end through `gw call`, `gw plan`, `gw run`, `gw mcp` and `gw serve`; it cannot take a builtin logical name); with `--trust-project` it still cannot replace a builtin id; control: the same command does run once trusted | done | `test/project-trust.test.mjs` |

## Policy engine

| ID | Case | Status | File |
|---|---|---|---|
| GW-POL-001 | read capability in default mode is allowed | done | `test/policy.test.mjs` |
| GW-POL-002 | unsupported mode is MODE_UNSUPPORTED; capabilities without modes reject a mode | done | `test/policy.test.mjs` |
| GW-POL-003 | policy allowModes restricts modes | done | `test/policy.test.mjs` |
| GW-POL-004 | riskByMode escalates real to net; allowRisks can forbid it | done | `test/policy.test.mjs` |
| GW-POL-005 | http/mcp surfaces only allow read+write by default | done | `test/policy.test.mjs` |
| GW-POL-006 | approval grants: exact, service wildcard, star | done | `test/policy.test.mjs` |
| GW-POL-007 | billable mode needs an explicit cap | done | `test/policy.test.mjs` |
| GW-POL-008 | estimate above the cap is BUDGET_EXCEEDED; below passes and patches the native cap | done | `test/policy.test.mjs` |
| GW-POL-009 | run/factory/day budgets use remaining spend | done | `test/policy.test.mjs` |
| GW-POL-010 | unknown cost reserves the cap, or is denied by policy | done | `test/policy.test.mjs` |
| GW-POL-011 | path confinement: outside root, traversal, symlink escape, NUL | done | `test/policy.test.mjs` |
| GW-POL-012 | array path fields are confined too | done | `test/policy.test.mjs` |
| GW-POL-013 | deny lists and allowServices | done | `test/policy.test.mjs` |
| GW-POL-014 | hop depth limit prevents gateway loops | done | `test/policy.test.mjs` |
| GW-POL-015 | generic game-factory call always needs approval | done | `test/policy.test.mjs` |
| GW-POL-016 | spendFromEvents sums cost events by scope; policy files are validated | done | `test/policy.test.mjs` |
| GW-POL-017 | `tightenOnly`: an untrusted project policy keeps only settings at least as strict as the defaults (per field; roots realpath-inside the project; `budgets.perCallUsd` ignored) | done | `test/policy.test.mjs` |

## End-to-end call pipeline (fake subsystem)

| ID | Case | Status | File |
|---|---|---|---|
| GW-CALL-001 | successful call: wrapped result, canonical envelope, exit 0 | done | `test/call.test.mjs` |
| GW-CALL-002 | invalid input is BAD_INPUT (exit 2) before anything is spawned | done | `test/call.test.mjs` |
| GW-CALL-003 | native NOT_FOUND exit 3 is normalised and keeps native details | done | `test/call.test.mjs` |
| GW-CALL-004 | exit 0 with garbage stdout is NO_ENVELOPE (exit 1) | done | `test/call.test.mjs` |
| GW-CALL-005 | per-capability timeout yields retryable TIMEOUT | done | `test/call.test.mjs` |
| GW-CALL-006 | path confinement blocks traversal before spawn | done | `test/call.test.mjs` |
| GW-CALL-007 | option injection through input is rejected | done | `test/call.test.mjs` |
| GW-CALL-008 | mode maps to flags; unsupported mode is rejected | done | `test/call.test.mjs` |
| GW-CALL-009 | secrets reach the child only in real mode; base env is scrubbed | done | `test/call.test.mjs` |
| GW-CALL-010 | secrets printed by a subsystem are redacted in the result and in events | done | `test/call.test.mjs` |
| GW-CALL-011 | billable call: approval + cap required, estimator preflight blocks over-budget, native cap injected | done | `test/call.test.mjs` |
| GW-CALL-012 | events: started/finished/cost are valid FLX with correlation ids; approval/denial events use the gw vocab types | done | `test/call.test.mjs` |
| GW-CALL-013 | budgets accumulate from emitted cost events (per run) | done | `test/call.test.mjs` |
| GW-CALL-014 | missing program is SERVICE_NOT_FOUND (exit 3); proposed capabilities are UNSUPPORTED | done | `test/call.test.mjs` |
| GW-CALL-015 | unknown service/capability are exit 3; oversized output is cut off | done | `test/call.test.mjs` |
| GW-CALL-016 | health: up for a working service, down for a missing program | done | `test/call.test.mjs` |
| GW-CALL-017 | proposed capability cannot be called | done | `test/call.test.mjs` |

## Plan: topological order and verdicts

| ID | Case | Status | File |
|---|---|---|---|
| GW-PLN-001 | topological order is deterministic and grouped into waves | done | `test/plan.test.mjs` |
| GW-PLN-002 | cycles are detected and named | done | `test/plan.test.mjs` |
| GW-PLN-003 | dependsOn runs the source first (target waits on source done); ports reduce to stations | done | `test/plan.test.mjs` |
| GW-PLN-004 | unknown stations, unknown edge types, duplicates and non-factory docs are BAD_INPUT | done | `test/plan.test.mjs` |
| GW-PLN-005 | policy verdicts per station: allowed, approval needed, path denied, unknown machine, no machine | done | `test/plan.test.mjs` |
| GW-PLN-006 | plan with approvals and a cap clears the run station; bad params are BAD_INPUT | done | `test/plan.test.mjs` |

## FLX events

| ID | Case | Status | File |
|---|---|---|---|
| GW-FLX-001 | ULIDs are 26 Crockford chars, sortable and monotonic within a millisecond | done | `test/flx-emit.test.mjs` |
| GW-FLX-002 | emitter writes one valid JSONL line per event to .flx/events/gateway.jsonl | done | `test/flx-emit.test.mjs` |
| GW-FLX-003 | shape check rejects bad events | done | `test/flx-emit.test.mjs` |
| GW-FLX-004 | invalid events throw instead of being written | done | `test/flx-emit.test.mjs` |
| GW-FLX-005 | secrets are redacted before an event is written | done | `test/flx-emit.test.mjs` |
| GW-FLX-006 | writer ids are validated and disabled emitters write nothing | done | `test/flx-emit.test.mjs` |
| GW-FLX-007 | disk errors are recorded, never thrown | done | `test/flx-emit.test.mjs` |
| GW-FLX-008 | events from real calls pass the vendored canonical FLX validator (skipped until vendor/flx is synced) | done | `test/flx-emit.test.mjs` |

## CLI surface

| ID | Case | Status | File |
|---|---|---|---|
| GW-CLI-001 | every --json result is a full envelope with the four keys | done | `test/cli.test.mjs` |
| GW-CLI-002 | services lists the registry; builtin starter descriptors are all present | done | `test/cli.test.mjs` |
| GW-CLI-003 | describe: service, capability, unknown service and capability (exit 3) | done | `test/cli.test.mjs` |
| GW-CLI-004 | call: success, usage errors (exit 2), unknown service (exit 3) | done | `test/cli.test.mjs` |
| GW-CLI-005 | call --input @file reads JSON from a file relative to cwd | done | `test/cli.test.mjs` |
| GW-CLI-006 | billable call without approval or cap is denied with a hint (exit 1/2), with approval+cap succeeds | done | `test/cli.test.mjs` |
| GW-CLI-007 | health: up exits 0; down exits 1 with SERVICE_DOWN | done | `test/cli.test.mjs` |
| GW-CLI-008 | plan: executes nothing, exit 0 with verdicts; cycle exit 2; missing file exit 3; bad JSON exit 2 | done | `test/cli.test.mjs` |
| GW-CLI-009 | mechanics: index, concept lookup (bare or gm: prefix), unknown (3), malformed (2); services --gm filters | done | `test/cli.test.mjs` |
| GW-CLI-010 | serve and mcp: usage errors exit 2; serve starts on loopback and stops cleanly | done | `test/cli.test.mjs` |
| GW-CLI-011 | usage: no args/--help print usage (exit 0); unknown command and unknown option exit 2 | done | `test/cli.test.mjs` |
| GW-CLI-012 | parseArgs: repeated and comma-separated --approve, inline = values | done | `test/cli.test.mjs` |
| GW-CLI-013 | project descriptors are skipped unless --trust-project; skipped ones produce a warning | done | `test/cli.test.mjs` |
| GW-CLI-014 | events are written under --flx-dir; --no-events writes nothing | done | `test/cli.test.mjs` |
| GW-CLI-015 | bin/gw as a real process: exit code and stdout JSON | done | `test/cli.test.mjs` |
| GW-CLI-018 | a project `gw.policy.json` may only tighten (widening ignored with a warning) unless `--trust-project` or named by `--policy` / `GW_POLICY` | done | `test/cli.test.mjs` |
| GW-CLI-016 | `gw run` / `gw cancel` usage errors: exit 2 for bad usage, 3 for unknown files, runs and resume ids | done | `test/orchestrate.test.mjs` |
| GW-CLI-017 | `gw run` executes a three-station factory end to end; envelope carries run id, per-station state, attempts, totals, cost | done | `test/orchestrate.test.mjs` |

## Vendored FLX sync

| ID | Case | Status | File |
|---|---|---|---|
| GW-SYN-001 | sync copies schemas, vocab and validator and writes a hashed manifest | done | `test/sync-flx.test.mjs` |
| GW-SYN-002 | check detects local modification, upstream change, new and removed files | done | `test/sync-flx.test.mjs` |
| GW-SYN-003 | missing source is exit 3 for sync, and not a failure for check; never-synced passes unless strict | done | `test/sync-flx.test.mjs` |
| GW-SYN-004 | the committed vendor/flx is intact (manifest hashes match the files) | done | `test/sync-flx.test.mjs` |

## Integration against live subsystems

| ID | Case | Status | File |
|---|---|---|---|
| GW-INT-001 | game-factory descriptor capabilities equal the live `game-factory capabilities` listing (drift) | P2 | |
| GW-INT-002 | game-pipeline `plan` and `run` in fake mode through the gateway against the real CLI; envelope, states and cost parsed; a real-mode run over its cap is refused from the priced plan before it starts | done | `test-live/game-pipeline.test.mjs` |
| GW-INT-003 | audio-build `plan` and a free procedural `build` against the real CLI; exit 3 and 4 are not misread; `BUILD_PARTIAL` (with states) on a failing asset; `gen` fake needs the opt-in fake provider; native error classes match the `ab` and descriptor exit tables | done | `test-live/audio-build.test.mjs` |
| GW-INT-004 | ai-audio `generate-music` in fake mode; error JSON on stderr parsed; `EXIT_CODES` match the `aa` and descriptor exit tables | done | `test-live/ai-audio.test.mjs` |
| GW-INT-005 | game-factory primitives (`combat3d.validate`, `fighter.simulate`) through the gateway with the spec fixtures | done | `test-live/game-factory.test.mjs` |
| GW-INT-006 | loop guard: game-factory calling the gateway calling game-factory stops at `maxDepth` | P4 | |
| GW-INT-007 | `mechanics.catalog` live output equals the descriptor `implements[]` index | P3 | |
| GW-INT-008 | `mechanics.check` on `examples/shinobi-rx/game.json` from lines reports expected gaps | P3 | |

## Orchestration (`gw run`)

| ID | Case | Status | File |
|---|---|---|---|
| GW-ORC-001 | independent stations of one wave run concurrently up to the limit | done | `test/orchestrate.test.mjs` |
| GW-ORC-002 | a failed station blocks its transitive dependants and not independent branches | done | `test/orchestrate.test.mjs` |
| GW-ORC-003 | retry with backoff only for `retryable` failures; delays are bounded and jittered | done | `test/orchestrate.test.mjs` |
| GW-ORC-004 | a failure that may have billed on a non-idempotent capability is never retried | done | `test/orchestrate.test.mjs` |
| GW-ORC-005 | idempotency key replays the first result and emits no second cost event | done | `test/orchestrate.test.mjs` |
| GW-ORC-006 | same explicit key with different input is `IDEMPOTENCY_CONFLICT` (exit 4) | done | `test/orchestrate.test.mjs` |
| GW-ORC-007 | cancel terminates in-flight process groups and emits `cancelled` for running stations | done | `test/orchestrate.test.mjs` |
| GW-ORC-008 | resume skips `succeeded` and `cached` stations and re-dispatches the rest under the same run id | done | `test/orchestrate.test.mjs` |
| GW-ORC-009 | orphaned `running` station at resume becomes `failed` with reason `orphaned` | done | `test/orchestrate.test.mjs` |
| GW-ORC-010 | run budget exhausted mid-run skips remaining billable stations and emits `gw:budget.exceeded` | done | `test/orchestrate.test.mjs` |
| GW-ORC-011 | subsystem cache hits surface as `cached` without a second call | done | `test/orchestrate.test.mjs` |
| GW-ORC-012 | every emitted event sequence passes the vendored FLX transition validator | done | `test/orchestrate.test.mjs` |
| GW-ORC-013 | two simultaneous runs on one factory: the second is `LOCKED` (exit 4); a stale lock (dead process) is taken over | done | `test/orchestrate.test.mjs` |
| GW-ORC-014 | `gw cancel` never signals a pid it cannot prove (stale lock, pid reuse, unverifiable identity, pids 0/-1/1/overflow); bystander processes survive | done | `test/orchestrate.test.mjs` |
| GW-ORC-015 | denied stations refuse the run unless `--keep-going`, which blocks them and their dependants and runs the rest | done | `test/orchestrate.test.mjs` |
| GW-ORC-016 | `gw run --dry-run` agrees with `gw plan` (order, waves, verdicts, totals) and executes and writes nothing | done | `test/orchestrate.test.mjs` |
| GW-ORC-017 | `kill -9` mid-run then `--resume`: stale lock taken over, orphan failed, the rest completes, log validates | done | `test/orchestrate.test.mjs` |
| GW-ORC-018 | resumed events sort after the prior run's in the same millisecond (forked gateway and separate gateway, frozen clock) | done | `test/orchestrate.test.mjs` |
| GW-ORC-019 | ULID generator: `advancePast` a foreign id; overflow moves to the next ms instead of wrapping; a fork shares its parent's generator | done | `test/orchestrate.test.mjs` |

## HTTP surface (`gw serve`)

| ID | Case | Status | File |
|---|---|---|---|
| GW-HTTP-001 | `gw serve` binds loopback only and refuses other addresses without a token | done | `test/http.test.mjs` |
| GW-HTTP-002 | requests with a non-loopback `Host` header are rejected (DNS rebinding) | done | `test/http.test.mjs` |
| GW-HTTP-003 | `/openapi.json` validates and lists every available capability with its input schema | done | `test/http.test.mjs` |
| GW-HTTP-004 | `POST /v1/call/...` returns the envelope; status codes follow the mapping table | done | `test/http.test.mjs` |
| GW-HTTP-005 | `exec` and `net` capabilities are refused over HTTP; an approval field in the body is ignored | done | `test/http.test.mjs` |
| GW-HTTP-006 | request body size limit | done | `test/http.test.mjs` |
| GW-HTTP-007 | `/v1/events` streams new events and honours the `run` filter | done | `test/http.test.mjs` |
| GW-HTTP-008 | no CORS headers by default; bearer token enforced when configured | done | `test/http.test.mjs` |
| GW-HTTP-009 | `/v1/runs`: POST starts a background run, GET derives state from events, DELETE cancels; surfaceRisks and the lock apply | done | `test/orchestrate.test.mjs` |

## MCP surface (`gw mcp`)

| ID | Case | Status | File |
|---|---|---|---|
| GW-MCP-001 | `initialize` and `tools/list` produce one tool per capability the mcp surface may call (proposed ones included) plus the discovery tools | done | `test/mcp.test.mjs` |
| GW-MCP-002 | tool results are envelopes with `isError` derived from `ok` | done | `test/mcp.test.mjs` |
| GW-MCP-003 | `exec` and `net` tools are not exposed by default | done | `test/mcp.test.mjs` |
| GW-MCP-004 | an `approve` argument is not accepted by any tool | done | `test/mcp.test.mjs` |
| GW-MCP-005 | `proposed` capabilities are listed as proposed and fail with `UNSUPPORTED` | done | `test/mcp.test.mjs` |
| GW-MCP-006 | malformed JSON-RPC and unknown methods return protocol errors without crashing | done | `test/mcp.test.mjs` |
| GW-MCP-007 | `gw mcp` over real stdio: stdout carries only protocol messages | done | `test/mcp.test.mjs` |

## Capability sync

| ID | Case | Status | File |
|---|---|---|---|
| GW-CAP-001 | `sync-capabilities` reports added, removed and changed capabilities against a recorded listing | done | `test/sync.test.mjs` |
| GW-CAP-002 | `sync-capabilities` never rewrites a descriptor without `--write` (report, `--check`, live) | done | `test/sync.test.mjs` |
| GW-CAP-003 | `--write` applies the listing, keeps gateway-owned fields (`x-path`, `implements`, ...), never lowers a declared risk, leaves a schema alone when argv would break, bumps the descriptor version, and the result validates | done | `test/sync.test.mjs` |
| GW-CAP-004 | `--prune` (only with `--write`) deletes capabilities the listing dropped; excluded and proposed entries stay | done | `test/sync.test.mjs` |
| GW-CAP-005 | without `--from` the listing comes from the descriptor's `sync.capability`, called through the gateway | done | `test/sync.test.mjs` |
| GW-CAP-006 | `sync` block validation (read capability, argv limited to strings and `{"jsonInput":true}`), usage and listing errors | done | `test/sync.test.mjs` |
| GW-CAP-007 | `--write` adds `x-path` to path-like string and string-array inputs it touches (keeps an upstream one, leaves other inputs alone), and policy then denies paths outside the roots | done | `test/sync.test.mjs` |

## Static checks (`scripts/check.mjs`)

Not test ids, but part of `npm run verify`: every `.mjs` passes `node --check`; every JSON file parses; all
starter descriptors validate; every SPEC file exists and every relative link resolves; no home-directory, scratch
or build-host strings in published files; test ids and this document agree; `vendor/flx` matches its manifest and
the `game-factory-lines` checkout when present.

## Gaps accepted in P0

* No test runs the real subsystems (INT cases, P1). Until then the dialect tables are verified against recorded
  fixtures and the descriptors' own `exitCodes` (GW-REG-010), which were derived from the subsystems' error modules.
* Timing-based tests (GW-RUN-001, GW-CALL-005) use generous margins (300 ms sleeps against multi-second limits).

