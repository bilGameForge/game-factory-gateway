# Running the gateway

Back to the [root README](../README.md) · [docs index](README.md)

Everything here was taken from `gw --help` and from running the commands. Invoke as `node bin/gw ...`, or `gw ...` after `npm link`.

## Command reference

```
gw <command> [args] [--json]
  services                          list registered services
  services --gm <concept>           only services with a capability implementing the gm concept
  mechanics [<concept>]             which service/capability implements a gm concept (parry, deflect, action.defense, gm:action.defense.parry); no arg = full index
  describe <svc>[.<cap>]            service or capability detail (schemas, risk, cost, argv template)
  call <svc>.<cap> [--input JSON|@file] [--mode fake|offline|real] [--max-cost USD] [--approve <svc.cap|svc.*|*>]...
       [--factory ID] [--run ID] [--station ID] [--line ID] [--timeout-ms N] [--no-events]
  health [svc] [--timeout-ms N]     run each service's health check
  plan <factory.json> [--mode M] [--max-cost USD] [--approve ..]   topological order + policy verdicts; executes nothing
  serve [--port N] [--bind ADDR]    local HTTP surface (default 127.0.0.1:7878; --port 0 picks a free port)
  mcp                               MCP over stdio (newline-delimited JSON-RPC)
Global: --json  --policy FILE  --services-dir DIR  --flx-dir DIR  --trust-project  --help
Env: GW_HTTP_TOKEN, GW_POLICY, GW_SERVICES_DIR, GW_TRUST_PROJECT_DESCRIPTORS=1, GW_APPROVE=<grants>, GW_FACTORY, <SERVICE>_CMD overrides.
Exit codes: 0 ok, 1 failed, 2 bad usage/input, 3 not found, 4 conflict.
```

`gw version` prints the version and `gw help` is the same as `--help`; `--services-dir DIR` *replaces* the default descriptor directories (use `GW_SERVICES_DIR` to add to them).

Every command prints human text by default (`OK` or `FAILED <CODE>: <message>`, then the data, then a `next:` hint line) and the
raw envelope with `--json`.

| Command | Does | Risk | Notes |
|---|---|---|---|
| `services` | lists services with dialect, trust and capability count | none | `--gm <concept>` filters by implemented mechanic |
| `mechanics [concept]` | concept to providers lookup | none | never calls anything; no argument prints the whole index |
| `describe <svc>[.<cap>]` | service or capability detail: schemas, risk, cost, argv | none | unknown service is exit 3 and lists the known ones |
| `call <svc>.<cap>` | policy, spawn, normalise, emit events | per capability | logical names such as `audio.build` also work |
| `health [svc]` | runs the health check of one or all services | spawns a harmless probe | exit 1 `SERVICE_DOWN` if any is down |
| `plan <factory.json>` | order, waves, verdicts, estimated cost | none | `--mode`, `--max-cost`, `--approve` apply to every station |
| `run <factory.json>` | execute the factory graph: schedule, dispatch through the same pipeline as `call`, retry, resume | whatever its stations do; policy, caps and budgets apply per station | `--mode`, `--max-cost`, `--approve`, `--concurrency N` (2), `--keep-going`, `--dry-run`, `--resume <run-id>`, `--idempotency-key K`, `--timeout-ms N`; prints the run id on stderr; Ctrl-C cancels |
| `cancel <run-id>` | stop a running `gw run` (SIGTERM to its process, after proving the run lock's identity) | none | `--timeout-ms N` = how long to wait for it to stop (10 s) |
| `sync-capabilities <svc>` | diff the descriptor against the subsystem's own capability listing: added, removed, changed, risk escalations, unconfined path inputs | calls the descriptor's `sync.capability` (a read capability) unless `--from FILE` | report only; `--check` exits 1 on drift; `--write` updates the descriptor (never lowers a risk), `--prune` also deletes dropped entries. CLI only |
| `serve [--port N] [--bind ADDR]` | local HTTP + generated OpenAPI + SSE events | surface `http`: read/write only by default | non-loopback `--bind` needs `GW_HTTP_TOKEN` |
| `mcp` | MCP over stdio | surface `mcp`: read/write only by default | stdout carries protocol messages only |

`gw run` is specified in [SPEC/05](../SPEC/05-orchestration.md) and walked through in
[chapter 5](usermanual/05-planning-factories.md#gw-run). Its envelope carries the run id, per-station state and attempts,
totals and cost; exit 0 only if every machine-bound station is `succeeded` or `cached`. A run holds
`.flx/run-<factory>.lock` (add `.flx/*.lock` to `.gitignore`); a second run on the same factory is `LOCKED` (exit 4).
Failure codes: `RUN_FAILED`, `BUDGET_EXCEEDED` (names the starved station), `CANCELLED` (exit 1, `mayBill` set when a
provider call may have completed), `CANCEL_REFUSED`, `IDEMPOTENCY_CONFLICT` (exit 4).

## HTTP and MCP surfaces

```
gw serve --port 7878                    # prints: gw serve listening on http://127.0.0.1:7878
curl -s localhost:7878/v1/services
curl -s -X POST localhost:7878/v1/call/<svc>/<cap> -d '{"input":{},"mode":"fake"}'
curl -s localhost:7878/openapi.json     # raw OpenAPI 3.1 document, not an envelope
```

Other routes: `/v1/services/{id}`, `/v1/mechanics`, `POST /v1/plan`, `/v1/health`, `/v1/events` (SSE, `?run=`), and the run routes
`POST /v1/runs` (body: an `flx.factory`, or `{factory, mode?, maxCostUsd?, concurrency?, keepGoing?, dryRun?}`; returns the run id and
runs in the background), `GET /v1/runs/{id}` (state derived from events) and `DELETE /v1/runs/{id}` (cancel). Every response
except `/openapi.json` is the envelope; runs over HTTP obey `surfaceRisks` like any call. Approvals come from the server's own
`GW_APPROVE` / `--approve`; an `approval` field in a body is ignored. A non-loopback `--bind` is refused (exit 2) unless
`GW_HTTP_TOKEN` is set (16+ characters), and then every request needs `Authorization: Bearer <token>`. Requests with a
non-loopback `Host` header get `HOST_DENIED` (403). There are no CORS headers and bodies are capped at 1 MiB.

MCP client config: `{"command": "gw", "args": ["mcp"]}`. Tools: `gw_services`, `gw_describe`, `gw_mechanics`, `gw_plan`,
`gw_call`, `gw_health`, plus one tool per capability the `mcp` surface allows (`<service>__<capability>`, or the
descriptor's `tool` field). An `approve` argument is rejected with `BAD_INPUT`.

## Flags

| Flag | Applies to | Meaning |
|---|---|---|
| `--json` | all | print the envelope instead of text |
| `--input JSON\|@file` | `call` | capability input as a JSON object or `@path` to a file |
| `--mode fake\|offline\|real` | `call`, `plan` | default `fake`; `real` spends money |
| `--max-cost USD` | `call`, `plan` | per-call cap; mandatory for billable calls |
| `--approve GRANT` | `call`, `plan` | repeatable; `svc.cap`, `svc.*` or `*` |
| `--factory ID`, `--run ID`, `--station ID`, `--line ID` | `call` | tag events; `--station` adds `flx:station.state` and a `state` to events |
| `--timeout-ms N` | `call`, `health` | override the capability or health timeout |
| `--no-events` | `call` | write no FLX events (same as `GW_EVENTS=off`) |
| `--policy FILE` | all | policy file (else `$GW_POLICY`, else `gw.policy.json` in the project, which may only tighten the defaults unless `--trust-project`) |
| `--services-dir DIR` | all | extra descriptor directory (else `$GW_SERVICES_DIR`) |
| `--flx-dir DIR` | `call` | where `events/gateway.jsonl` goes (default `./.flx`) |
| `--trust-project` | all | also load `.gw/services/` descriptors from the project |
| `--help` | all | print the usage above |

## Environment variables

| Variable | Effect |
|---|---|
| `GW_HTTP_TOKEN` | bearer token for `gw serve` (16+ characters); required for a non-loopback `--bind` |
| `GW_POLICY` | path to the policy file |
| `GW_SERVICES_DIR` | extra descriptors directory |
| `GW_TRUST_PROJECT_DESCRIPTORS=1` | same as `--trust-project` |
| `GW_APPROVE` | comma-separated approval grants (the operator's session) |
| `GW_FACTORY` | default factory id for events |
| `GW_EVENTS=off` | disable event writing |
| `GAME_FACTORY_CMD`, `GAME_PIPELINE_CMD`, `AUDIO_BUILD_CMD`, `AI_AUDIO_CMD` | override how a service is launched: a JSON array (`'["uv","run","game-pipeline"]'`) or plain words |

Set by the gateway on every child: `GW_CORRELATION_ID`, `GW_DEPTH`, `GW_FACTORY` and (orchestrated runs, planned) `GW_RUN`.
The child otherwise sees a scrubbed environment: a base allowlist, the descriptor's `env.pass`, and provider keys only in `real` mode.

## Config files

| File | Purpose | Schema |
|---|---|---|
| `services/<id>.service.json` | starter descriptors (file name equals id) | `schemas/service.v1.json` |
| `$GW_SERVICES_DIR/*.service.json` | user descriptors | same |
| `.gw/services/*.service.json` | project descriptors, **ignored** unless `--trust-project` | same |
| `gw.policy.json` | policy | `schemas/policy.v1.json` |
| `.flx/events/gateway.jsonl` | append-only event log; budgets are computed from it | `vendor/flx/schemas` |

Policy fields and defaults are in [SPEC/04](../SPEC/04-routing-and-policy.md#policy-document-gwpolicyjson-gw_policy-or---policy). Example:

```json
{
  "gw": 1,
  "roots": ["."],
  "budgets": { "perCallUsd": 1, "perRunUsd": 5, "perDayUsd": 20 },
  "approval": { "capabilities": ["game-pipeline.run"] },
  "routes": { "audio.build": ["audio-build"] }
}
```

## Exit codes

| Exit | Meaning | Typical codes |
|---|---|---|
| 0 | ok | |
| 1 | failed | `RUN_FAILED`, `CANCELLED`, `CANCEL_REFUSED`, `APPROVAL_REQUIRED`, `BUDGET_EXCEEDED`, `FORBIDDEN`, `SERVICE_DOWN`, `TIMEOUT`, `UNAUTHORIZED`, `HOST_DENIED`, `TASK_FAILED` |
| 2 | usage or bad input | `BAD_INPUT`, `UNKNOWN_COMMAND`, `PATH_DENIED`, `BUDGET_REQUIRED`, `MODE_UNSUPPORTED`, `CYCLE` |
| 3 | not found | `UNKNOWN_SERVICE`, `UNKNOWN_CAPABILITY`, `NOT_FOUND`, `SERVICE_NOT_FOUND` |
| 4 | conflict | `AMBIGUOUS_ROUTE`, `AMBIGUOUS_CONCEPT`, `CONFLICT`, `EXISTS`, `LOCKED`, `IDEMPOTENCY_CONFLICT` |

A subsystem's own exit code is never passed through blindly: `error.details.native` keeps `{dialect, exit, code}`.
The full code table is [SPEC/03](../SPEC/03-dialects-and-normalisation.md).

## The JSON envelope

```json
{ "ok": true,  "data": { "result": { } , "call": { "service": "game-pipeline", "capability": "plan", "mode": "fake",
                                                    "via": "direct", "correlationId": "01MAA9M4...", "durationMs": 116,
                                                    "native": { "dialect": "gp", "exit": 0 } } },
  "error": null,
  "next": ["game-pipeline run pipeline.yaml"] }
```

On failure `ok` is `false`, `data` is `null` and `error` is `{code, message, details?}`. Denials carry
`error.details.failedChecks` and `error.details.effective`; failed subsystem calls carry `error.details.native` and a
short redacted `stderrTail`. `next` is a list of suggested follow-up commands.

## FLX events

One JSON object per line in `.flx/events/gateway.jsonl`: `gw:job.dispatched`, `gw:job.completed`, `gw:approval.requested`,
`gw:approval.granted`, `gw:budget.exceeded`, `gw:policy.denied`, `flx:station.state`, `flx:cost.incurred`. Field
reference and examples: [SPEC/06](../SPEC/06-observability.md).
