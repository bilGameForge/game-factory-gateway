# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Added
- `gw serve [--port N] [--bind ADDR]`: local HTTP surface (loopback by default, bearer token via `GW_HTTP_TOKEN`), a generated
  OpenAPI 3.1 document at `/openapi.json`, and a server-sent events stream at `/v1/events`. GW-HTTP-001..008.
- `gw mcp`: MCP over stdio (newline-delimited JSON-RPC 2.0), one tool per capability the `mcp` surface allows plus
  `gw_services`, `gw_describe`, `gw_mechanics`, `gw_plan`, `gw_call`, `gw_health`. GW-MCP-001..007.
- Optional capability field `tool` (MCP tool name override) in `schemas/service.v1.json`.
- Shared surface operations module `src/surface.mjs` used by both servers.
- New env var `GW_HTTP_TOKEN`; new flags `--port`, `--bind`.

### Removed
- The `NOT_IMPLEMENTED` error code is no longer produced.

### Docs
- User and system documentation suite under `docs/`: getting started, purpose, architecture, CLI reference, how-to recipes,
  a seven-chapter user manual, and a diagram gallery. `gw run` is documented as planned.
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
- `gw run` orchestration; non-CLI service kinds. See `SPEC/11-roadmap.md`.
