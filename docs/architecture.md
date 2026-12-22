# Architecture

Back to the [root README](../README.md) · [docs index](README.md) · specification: [SPEC/01-architecture.md](../SPEC/01-architecture.md)

The gateway is a library plus a CLI. Each `gw` invocation is one short-lived Node process; there is no daemon, no
shared memory and no database. State that outlives a call (budgets, history) lives in an append-only FLX event file.
Decision record: [ADR-001 and ADR-002](../SPEC/12-decisions.md).

## System context

![System context](diagrams/system/01_system_context.svg)

`gw` sits between callers (a developer, an AI agent, the foreman that reads its events) and four subsystems that keep
their own CLIs. FLX schemas and vocabularies are **vendored** from `game-factory-lines` into `vendor/flx/` and
guarded by a hashed manifest and a drift check.

## Mesh view

![Mesh view](diagrams/system/02_mesh_view.svg)

The hub is a hub-and-spokes local mesh: every service is reached by argv, never over a network. Capability counts
today: game-factory 25, game-pipeline 5, audio-build 7, ai-audio 3. The HTTP (`gw serve`) and MCP (`gw mcp`) front
doors are **built**, alongside the CLI.

## Layers and components

![Components](diagrams/system/03_components.svg)

| Layer | Module (`src/`) | Responsibility |
|---|---|---|
| Surface | `cli.mjs` | parse commands and flags, print text or `--json`, map to exit codes |
| Surface | `plan.mjs` | `gw plan`: Kahn topological order, waves, per-station verdicts; executes nothing |
| Core | `gateway.mjs` | `call`, `health`, `services`: ties everything together for one request |
| Core | `registry.mjs`, `schema.mjs` | load and validate descriptors (`gw/1`), trust levels, logical-name routing |
| Core | `concepts.mjs` | resolve `gm` concepts (CURIE, alias, label, hierarchy) against vendored vocab |
| Core | `policy.mjs` | pure decision function (eight ordered checks) |
| Execution | `argv.mjs` | render an argv array from a template and validated input; option-injection guard |
| Execution | `run.mjs` | spawn without shell, timeout, output cap, scrubbed env, process-group kill, abort |
| Execution | `dialects/` | `gf`, `gp`, `ab`, `aa`, `bare`: raw result to canonical envelope |
| Output | `envelope.mjs`, `redact.mjs` | `{ok,data,error,next}` builders; secret redaction |
| Output | `flx-emit.mjs`, `ulid.mjs` | validated, append-only FLX event writer |

## Request lifecycle

![Request lifecycle](diagrams/flow/04_request_lifecycle.svg)

1. The CLI resolves the target (direct `svc.cap`, or a logical name via `routes` and `priority`) and validates the input against the capability's `inputSchema`.
2. Policy evaluates the request. A denial is returned with **all** failed checks, an FLX denial event is written, and nothing is spawned.
3. On allow, `gw:job.dispatched` is written, argv is rendered and the child is spawned with a scrubbed environment.
4. The dialect adapter maps the raw result (exit, stdout, stderr) to the envelope, canonical exit, FLX state and cost, and redacts secrets.
5. `gw:job.completed` (and `flx:cost.incurred` for billable calls, `flx:station.state` with `--station`) are written; the envelope is returned.

## Policy decision pipeline

![Policy pipeline](diagrams/flow/05_policy_pipeline.svg)

Eight checks run in order: service allow/deny, hop depth, mode, risk class, surface, path confinement, approval, cost
cap and budgets. The first failure decides the error code; all failures are listed in `error.details.failedChecks`.
Details and defaults: [SPEC/04](../SPEC/04-routing-and-policy.md).

## Dialect normalisation

![Dialect normalisation](diagrams/flow/06_dialect_normalisation.svg)

| Dialect | Subsystem | Native convention |
|---|---|---|
| `gf` | game-factory | envelope on stdout, exit 0..4 (identity mapping) |
| `gp` | game-pipeline | envelope plus `CYCLE`, `LOCKED`, `BUDGET` (renamed `BUDGET_EXCEEDED`), `TRANSIENT`, `TASK_FAILED` |
| `ab` | audio-build | bare JSON; error `code` wins over exit number; `build` exit 5 with a report is `BUILD_PARTIAL` |
| `aa` | ai-audio | bare JSON; error JSON on stderr; exits 0..10 |
| `bare` | future services | exit 0 is ok, anything else `FAILED` unless the descriptor maps it |

Native exit 3 and 4 of `ab` and `aa` (credentials, content filtered / backend unavailable) are **not** canonical
not-found or conflict, so they always go through the code tables. Every code is tabulated in
[SPEC/03](../SPEC/03-dialects-and-normalisation.md), and test GW-DLG-008 fails if a code is missing there.

## Planning

![Plan waves](diagrams/flow/07_plan_waves.svg)

`gw plan` takes an `flx.factory` document (see [examples/pawfall.factory.json](examples/pawfall.factory.json)).
Every edge type means the `from` end runs before the `to` end (for `flx:dependsOn` this is the definition in
game-factory-lines). Ports reduce to stations. Waves are independent stations, ids sorted inside a wave, so the
output is deterministic. A cycle is `CYCLE` (exit 2). `gw run` executes the waves with a concurrency limit, retries, resume and a run lock
([SPEC/05](../SPEC/05-orchestration.md), `src/orchestrate.mjs`).

## Routing by mechanic

![Mechanics routing](diagrams/flow/08_mechanics_routing.svg)

Capabilities tag the `gm:` game-mechanics concepts they implement (`implements[]`). `gw mechanics <concept>` resolves
the name against the vendored vocabulary and lists the tagged capabilities. A parent concept (`action.defense`)
includes narrower ones, each marked with `via`. It never auto-calls: validate and simulate have different meaning
and risk, so the caller chooses.

## Data formats

| Format | Where | Notes |
|---|---|---|
| Service descriptor `gw/1` | `services/*.service.json`, schema `schemas/service.v1.json` | capabilities, `risk`, `modes`, `cost`, `argv`, `implements`, `exitCodes`, `env` |
| Policy `gw.policy.json` | project root (untrusted: tighten-only unless `--trust-project`), `$GW_POLICY`, `--policy`; schema `schemas/policy.v1.json` | modes, risks, approvals, roots, budgets, routes |
| Envelope | stdout of every `--json` command | `{ok, data, error:{code,message,details?}\|null, next[]}` |
| Factory graph | input of `gw plan` | `flx.factory`: lines, stations (`machine`, `params`), edges |
| FLX event | `.flx/events/gateway.jsonl` | `flx.event` JSONL, types `gw:*`, `flx:station.state`, `flx:cost.incurred` |
| Vendored FLX | `vendor/flx/` + `MANIFEST.json` | schemas, vocab, validator; never hand-edit |

## Key decisions

| Decision | Why | Record |
|---|---|---|
| Build a small gateway, not Envoy/Kong/Istio | subsystems are CLIs that exit, not network services | ADR-001 |
| Library + CLI first, daemon later | users run short commands; state in files | ADR-002 |
| Descriptors are data, dialects are code | reviewable, trust-levelled, no release to add a service | ADR-003 |
| Budgets derived from the event log | no shared memory between processes | ADR-006 |
| Concept routing returns candidates, never calls | validate vs simulate differ in meaning and risk | [SPEC/04](../SPEC/04-routing-and-policy.md) |

All records: [SPEC/12-decisions.md](../SPEC/12-decisions.md). Risks: [SPEC/13-risks.md](../SPEC/13-risks.md).
