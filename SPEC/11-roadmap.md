# 11 Roadmap

Each phase is small and verifiable: its exit criteria are commands or tests that can be run, not intentions.
Phases build on each other; P0 is done.

## P0: registry, dialects, policy, single calls (done)

Delivered: descriptor schema and loader with trust levels; starter descriptors for game-factory (including the 17
gameplay primitive capabilities tagged with `gm:` concepts and the proposed `mechanics.*`), game-pipeline,
audio-build and ai-audio; dialect adapters `gf`, `gp`, `ab`, `aa`, `bare` with fixtures; argv templates with
injection guards; process runner (timeout, caps, env scrub, abort); policy engine (modes, risks, approvals,
caps, budgets from events, path confinement, loop guard); `gw services|mechanics|describe|call|health|plan`;
FLX event emission using the `gw` vocabulary types; vendored FLX (`vendor/flx`, `scripts/sync-flx.mjs`,
drift check); concept resolution against the vendored `gm` pack including hierarchy expansion.

Exit criteria (all true now):
* `npm run verify` exits 0.
* `gw mechanics parry` names `game-factory.combat3d.validate` and `.simulate` (GW-CLI-009).
* A billable fake call is refused without an approval and a cap, and succeeds with both (GW-CLI-006).
* Events from real calls validate against the vendored canonical validator (GW-FLX-008).

## P1: contract tests against the real subsystems

Status: **`npm run verify:live` and GW-INT-002..005 delivered** (`test-live/`). They disproved two details, both
fixed: the `ab` dialect read build station states from an `outcomes` key audio-build never emits (the report lists
`assets[].status`), and audio-build `gen` mode `fake` needs the fake provider enabled in the user's audio-build
config. Still open: the FLX validator in `emit()`, the schema module, and the proposals as issues.

* Integration tests (GW-INT-002..005) that start the **real** subsystem CLIs in `fake` mode (skipped when the
  sibling repo or its toolchain is missing) and assert the normalised envelope, exit code and states.
* Run the canonical FLX validator inside `emit()` when `vendor/flx` is present (today only tests use it) and drop the
  local shape check; replace `src/schema.mjs` with the vendored schema module if it covers the descriptor
  schema's keywords.
* Fix the descriptor details the real CLIs disprove (estimator paths, flag spellings).
* Add `GW-SEC-003`: end-to-end test for untrusted project descriptors (delivered, `test/project-trust.test.mjs`).
* Write the audio-build and game-pipeline proposals from [08](08-integration.md) as issues in those repos.

Exit criteria: `npm run verify:live` (new script) passes on a machine with the siblings checked out and is skipped
cleanly elsewhere; every GW-INT-00x P1 case is `done`.

## P2: orchestration (`gw run`)

Status: **`gw run` / `gw cancel` delivered** (GW-ORC-001..017, GW-CLI-016/017, GW-HTTP-009), including `/v1/runs*` and
`defaults.maxConcurrent`. **`sync-capabilities` delivered** (GW-CAP-001..007). **Hostile-input fuzz tests delivered**
(GW-SEC-002). P2 is complete.

* `gw run <factory.json>`, `gw cancel <run>`, `--resume`, `--concurrency`, `--keep-going` as specified in
  [05](05-orchestration.md): DAG scheduler over waves, FLX state machine, retries with backoff and the
  billing-safety rule, idempotency keys, budgets re-evaluated before each dispatch, run lock, orphan recovery.
* `sync-capabilities`: diff a descriptor against a subsystem's own capability listing; report only, `--write`
  to update (GW-CAP-001..007, delivered; rules in [02](02-service-registry.md#keeping-descriptors-in-step-sync-capabilities)).
* Descriptor field `defaults.maxConcurrent` (delivered).
* Fuzz tests for hostile input (GW-SEC-002, delivered).

Exit criteria (met for `gw run`: GW-ORC-001..013 `done`; GW-ORC-017 runs a three-station fake factory (plan, build,
verify) with a `kill -9` and `--resume` in the middle and validates the whole log with the transition check on;
GW-ORC-016 shows `gw plan` and `gw run --dry-run` agree). Met for P2 as a whole: GW-SEC-002 and GW-CAP-001..007 are `done`.

## P3: surfaces and mechanics routing

* `gw serve` (loopback HTTP, OpenAPI 3.1 generated from the registry, SSE event stream) and `gw mcp` (stdio),
  both honouring `surfaceRisks`; **delivered**, GW-HTTP-001..008 and GW-MCP-001..007 pass.
* game-factory ships `mechanics.catalog` and `mechanics.check` (a proposal in game-factory, [08](08-integration.md));
  the gateway flips the two descriptor entries from `proposed` to `available`; GW-INT-007 and GW-INT-008.
* `gw mechanics` hierarchy expansion driven by the vendored `gm` vocabulary is already built; P3 adds coverage
  output: for a `flx.game` document, list concepts with no implementing capability (a read-only report, no calls).
* Generated typed client from `/openapi.json` through game-factory's client generator.

Exit criteria: an IDE-style client lists services and calls a `read` capability over HTTP with no gateway-specific
code; an MCP client can discover and call the same capability; an `exec` capability is refused on both by default.

## P4: integration into the other repositories

* game-factory `pipeline.*` capabilities call `gw` instead of shelling to game-pipeline directly; loop guard
  verified (GW-INT-006).
* Foreman's machinery catalog ingests `services/*.service.json`.
* Event exporters: CloudEvents / OpenTelemetry mapping from [06](06-observability.md); `gw events compact`.
* Subsystem-side improvements from [08](08-integration.md) (audio-build `--provider` for build, `estimated_usd`
  paths, a native cost cap) tracked to completion.

Exit criteria: a game repository's CI runs `gw plan` and `gw run` in fake mode as a check.

## P5: stretch

* `http`, `mcp` and `inproc` service kinds callable (remote subsystems, a Python worker kept warm, an in-process
  JavaScript module).
* Circuit breaking for repeatedly failing real-mode providers (only if observed failures justify it).
* Optional daemon with a shared event bus when several agents work on one factory concurrently.
* A policy **simulator**: replay an event log under a changed policy to show what would have been denied.

Exit criteria for each stretch item: a written case from real use that the current design cannot meet, plus a
spec change here before code.

## Cross-phase rules

* A phase is not done until `npm run verify` is green and [10](10-test-plan.md) marks its cases `done`.
* A change to FLX goes through game-factory-lines first; then `node scripts/sync-flx.mjs`.
* No phase adds a runtime dependency without an ADR in [12](12-decisions.md).
