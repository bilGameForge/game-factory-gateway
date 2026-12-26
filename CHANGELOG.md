# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Added
- Refresh the vendored gm and gf vocabularies to 1.2.0 (scenes, backdrops, hazards, forges).
- Register `game-factory.design.validate` and refresh the Console vocabulary packs from Lines.
- `npm run verify:live` (P1, `test-live/`): contract tests that call the real game-pipeline, audio-build, ai-audio
  and game-factory CLIs through the gateway in free modes, and skip each service that is not checked out or whose
  launcher is missing. They cover envelopes, exit codes, station states, cost parsing and budget preflight, the
  audio-build `BUILD_PARTIAL` and exit-3/4 mappings, ai-audio's stderr error JSON, and compare both Python CLIs'
  native error tables with the dialect and descriptor exit tables. Children get a scratch `HOME` and no provider
  keys, so nothing can bill. GW-INT-002..005.
- `gw sync-capabilities <svc> [--from FILE] [--write [--prune]] [--check]` (P2, `src/sync.mjs`): diffs a descriptor
  against the subsystem's own capability listing (live through the descriptor's new optional `sync` block, or a
  recorded listing with `--from`) and reports added, removed, changed, newly available and still-proposed
  capabilities, path-like inputs without `x-path`, and schema keywords the gateway does not enforce. Report only by
  default; `--check` exits 1 (`DRIFT`); `--write` keeps gateway-owned fields, never lowers a declared risk, refuses a
  result that would not validate and bumps the descriptor version; `--prune` deletes dropped capabilities.
  `--write` also adds `x-path` to every path-like input it touches, so synced capabilities are confined to the policy
  roots (threat T-21). The game-factory descriptor declares `sync` (listing via `factory capabilities --json`).
  GW-CAP-001..007.
- `gw run <factory.json>` and `gw cancel <run-id>` (P2, `src/orchestrate.mjs`): schedule an `flx.factory` graph through
  `gateway.call` with `--concurrency` (and per-service `defaults.maxConcurrent`), retries with full-jitter backoff under
  the billing-safety rule, run-scoped idempotency (replay of identical dispatches, `--idempotency-key` with
  `IDEMPOTENCY_CONFLICT`), delegated `cached` states, budgets re-checked before every dispatch, `--keep-going`,
  `--dry-run` (same verdicts as `gw plan`), `--resume <run-id>` with orphan recovery, and a per-factory run lock
  (`.flx/run-<factory>.lock`, `LOCKED` exit 4). Station states follow the FLX transition table exactly; run ids are
  `run-<lowercase ulid>`. New codes `RUN_FAILED`, `CANCELLED`, `CANCEL_REFUSED`. GW-ORC-001..017, GW-CLI-016/017.
- `POST /v1/runs`, `GET /v1/runs/{id}`, `DELETE /v1/runs/{id}` (replacing the 501): background runs over HTTP, state derived from
  events, `surfaceRisks` and the run lock apply. GW-HTTP-009.
- Optional descriptor field `defaults.maxConcurrent` in `schemas/service.v1.json`.
- `gw serve [--port N] [--bind ADDR]`: local HTTP surface (loopback by default, bearer token via `GW_HTTP_TOKEN`), a generated
  OpenAPI 3.1 document at `/openapi.json`, and a server-sent events stream at `/v1/events`. GW-HTTP-001..008.
- `gw mcp`: MCP over stdio (newline-delimited JSON-RPC 2.0), one tool per capability the `mcp` surface allows plus
  `gw_services`, `gw_describe`, `gw_mechanics`, `gw_plan`, `gw_call`, `gw_health`. GW-MCP-001..007.
- Optional capability field `tool` (MCP tool name override) in `schemas/service.v1.json`.
- Shared surface operations module `src/surface.mjs` used by both servers.
- New env var `GW_HTTP_TOKEN`; new flags `--port`, `--bind`.

### Security
- GW-SEC-003 (`test/project-trust.test.mjs`): hostile `.gw/services` descriptors (a new service claiming builtin
  logical names at priority 1000, and a `game-factory` impostor) are shown to be skipped end to end through `gw call`,
  `gw plan`, `gw run`, `gw mcp` and `gw serve`, and the impostor cannot replace the builtin even with `--trust-project`.
- A `gw.policy.json` found in the project is now untrusted like `.gw/services` (threat T-22): it may only tighten
  the defaults (`tightenOnly` in `src/policy.mjs`); widening fields (`roots` outside the project, dropped approvals,
  `exec`/`net` on HTTP/MCP, `defaultMode` other than `fake`, `maxDepth` > 3, `allowRemoteHttp`, `budgets.perCallUsd`)
  are ignored with a warning unless `--trust-project`, `--policy` or `GW_POLICY`. GW-POL-017, GW-CLI-018.
- Hostile-input guard (`src/input-guard.mjs`, threat T-17): every capability input, and every `gw plan` station's
  params, is refused with `BAD_INPUT` when it holds a `__proto__` or `constructor.prototype` key, nests deeper than 64
  levels or has more than 100 000 values. Before, `{jsonInput}`/`{json}` argv passed `__proto__` keys to the subsystem.
- Rendered argv is capped at 4096 arguments and 1 MiB total, so oversized input is `BAD_INPUT` before spawn instead of
  `SPAWN_FAILED` (`E2BIG`).
- One 1 MiB input cap (`MAX_INPUT_BYTES`) for HTTP bodies, MCP stdin lines (an oversized line gets JSON-RPC -32600
  and is discarded without being buffered whole) and CLI `--input`/`@file`.
- A malformed `flx.factory` (null station, non-object `machine`/`params`/edges) is 400 `BAD_INPUT` on `/v1/plan` and
  `/v1/runs` instead of 500 `INTERNAL`. GW-SEC-002 (`test/fuzz.test.mjs`, seeded fuzz over the gateway, HTTP and MCP).

### Changed
- Builtin `services/game-factory.service.json` synced from game-factory's own listing (`gw sync-capabilities
  game-factory --write`, descriptor 0.1.1): 139 capabilities (118 added, 21 updated), 146 path-like inputs confined with
  `x-path`, still-proposed `mechanics.catalog`/`mechanics.check` kept. Fixes `combat3d.*`/`fighter.*` calls, which
  upstream renamed from `file` to `input`/`fighters`.
- Input validation (`src/schema.mjs`) now enforces `exclusiveMinimum`/`exclusiveMaximum` (GW-REG-014); seven synced
  game-factory capabilities use them, so the gateway no longer validates less than upstream.
- `gateway.call` accepts `stationState: false`, `onStart` and `eventData` (used by the orchestrator), returns `mayBill` and `states`,
  and books no `flx:cost.incurred` when the subsystem reports a cache hit (`cached`). `createGateway` gains `fork()` and `flxDir`.
- `gw plan` `next` now reads `gw run <factory.json> executes this plan`.

### Fixed
- `gw run --resume` could record the resumed run's first events before the earlier run's last ones when both fell in
  the same millisecond: each forked gateway had its own ULID generator, and readers break `t` ties by id. The event
  log then broke the canonical state rules (`station "b": failed -> succeeded`); GW-ORC-008 failed this way about one
  run in ten. Forks now share one generator, a resume advances it past the run's existing ids, and the generator moves
  to the next millisecond on overflow instead of wrapping. GW-ORC-018, GW-ORC-019.
- The `ab` dialect reported no station states for audio-build `build`: it looked for an `outcomes` key, but the
  build report lists `assets[].status`. Plan and build states (and `BUILD_PARTIAL`'s `failed` state) now come from
  `assets`. The dialect fixtures used the same wrong shape and are corrected (GW-DLG-AB-002, GW-DLG-AB-008).
- audio-build descriptor 0.1.1: `gen` documents that mode `fake` needs audio-build's fake provider enabled in the
  user's audio-build config; without it the CLI answers `UNSUPPORTED`.

### Removed
- The `NOT_IMPLEMENTED` error code is no longer produced.

### Docs
- User and system documentation suite under `docs/`: getting started, purpose, architecture, CLI reference, how-to recipes,
  a seven-chapter user manual, and a diagram gallery.
- Diagrams as code (`docs/diagrams/`, `render.sh`): system context, mesh view, components, request lifecycle sequence,
  policy pipeline, dialect normalisation, plan waves, mechanics routing.
- Brand kit (`tools/brand/gen.mjs`, `docs/assets/`, `assets/`): sky-blue mesh-router emblem, hero, icon, social card, subsystem icons.
- Example factory graph `docs/examples/pawfall.factory.json`.

## [0.1.0] - 2026-12-20

First release: **P0**, the registry, dialects, policy and single calls.

### Added
- Specification in `SPEC/` (vision, architecture, registry, dialect mappings, routing and policy, orchestration,
  observability, interfaces, per-repository integration proposals, security, test plan, roadmap, decisions, risks).
- Service descriptor format `gw/1` (`schemas/service.v1.json`) and policy format (`schemas/policy.v1.json`).
- Starter descriptors: game-factory (project/library/guide capabilities, 17 gameplay primitive capabilities tagged
  with `gm:` concepts, proposed `mechanics.catalog` / `mechanics.check`), game-pipeline, audio-build, ai-audio.
- Dialect adapters `gf`, `gp`, `ab`, `aa`, `bare` normalising to `{ok,data,error,next}` and exit codes 0..4, with the
  native code and exit preserved.
- Policy engine: modes, risk classes, approvals, mandatory cost caps, call/run/factory/day budgets derived from
  events, path confinement, loop guard, surface restrictions.
- CLI `gw`: `services`, `mechanics`, `describe`, `call`, `health`, `plan`; all with `--json`.
- Routing by gameplay concept: capability `implements[]` tags, `gw mechanics <concept>`, `gw services --gm`,
  alias and hierarchy resolution through the vendored `gm` vocabulary.
- FLX event emission (`.flx/events/gateway.jsonl`) using the `gw` vocabulary event types.
- `vendor/flx` (pinned copy of game-factory-lines schemas, vocab and validator) and `scripts/sync-flx.mjs` with drift check.
- `npm run verify`: static checks plus the `node --test` suite.

### Not yet built
- `sync-capabilities`; non-CLI service kinds. See `SPEC/11-roadmap.md`.
