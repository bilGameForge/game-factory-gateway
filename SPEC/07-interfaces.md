# 07 Interfaces

The gateway mirrors game-factory: **one registry, three surfaces** (CLI, local HTTP, MCP), one envelope, one set of
exit codes. Status: **CLI, HTTP and MCP built** (`gw serve`: GW-HTTP-001..009; `gw mcp`: GW-MCP-001..007;
usage errors and a clean serve start/stop: GW-CLI-010; `gw run` / `gw cancel` and `/v1/runs*`: GW-CLI-016/017,
GW-HTTP-009, [05](05-orchestration.md)).

## The envelope

Every surface returns the same object:

```json
{ "ok": true,  "data": { "...": "..." }, "error": null, "next": ["gw describe game-pipeline.plan"] }
{ "ok": false, "data": null, "error": { "code": "BAD_INPUT", "message": "...", "details": { } }, "next": ["..."] }
```

* `next` is a list of concrete follow-up commands or fixes, for agents that act on them.
* `error.details.native` carries the subsystem's own code and exit when the failure came from a subsystem.
* A successful **call** wraps the subsystem's data: `data = { result, call }`, where `call` holds `service`,
  `capability`, `mode`, `via`, `correlationId`, `durationMs`, `native`, `commandSource`, and `costUsd` /
  `reservedUsd` when applicable.

## Exit codes and their other-surface equivalents

| Exit | Meaning | HTTP status | MCP |
|---|---|---|---|
| 0 | ok | 200 | `isError: false` |
| 1 | failed (includes policy denials other than below, `RUN_FAILED`, `CANCELLED`, `CANCEL_REFUSED`) | 500 for subsystem failures, 403 for `FORBIDDEN` / `APPROVAL_REQUIRED` / `LOOP_DETECTED`, 402 for `BUDGET_EXCEEDED`, 504 for `TIMEOUT` | `isError: true` |
| 2 | usage / bad input | 400 (`UNSUPPORTED` 501) | `isError: true` |
| 3 | not found | 404 | `isError: true` |
| 4 | conflict (`LOCKED`, `IDEMPOTENCY_CONFLICT`, `CONFLICT`) | 409 | `isError: true` |

The HTTP body is always the envelope; the status line is a convenience derived from `error.code`.

## CLI (built)

```
gw services [--gm <concept>]
gw mechanics [<concept>]
gw describe <service>[.<capability>]
gw call <service>.<capability> [--input JSON|@file] [--mode fake|offline|real] [--max-cost USD]
        [--approve <svc.cap|svc.*|*>]... [--factory ID] [--run ID] [--station ID] [--line ID]
        [--timeout-ms N] [--no-events]
gw health [<service>] [--timeout-ms N]
gw plan <factory.json> [--mode M] [--max-cost USD] [--approve ...]
gw serve [--port N] [--bind ADDR]                 # default 127.0.0.1:7878; --port 0 = free port
gw mcp                                             # MCP over stdio
gw run <factory.json> [--mode M] [--max-cost USD] [--approve ...] [--concurrency N] [--keep-going] [--dry-run]
        [--resume <run-id>] [--idempotency-key K] [--timeout-ms N]   # execute the graph; run id on stderr; Ctrl-C cancels
gw cancel <run-id> [--timeout-ms N]                # SIGTERM the run's process after proving the lock identity
gw sync-capabilities <service> [--from FILE] [--write [--prune]] [--check]   # descriptor vs subsystem listing (SPEC/02)
Global: --json  --policy FILE  --services-dir DIR  --flx-dir DIR  --trust-project  --help  --version
```

* Every command accepts `--json` (the full envelope on stdout). Without it the output is human readable and
  warnings (skipped or invalid descriptors) go to stderr; with it, stdout is machine-parseable only.
* `--input` is a JSON object or `@path` to a file containing one. Anything else is `BAD_INPUT`.
* Environment: `GW_POLICY`, `GW_SERVICES_DIR`, `GW_TRUST_PROJECT_DESCRIPTORS=1`, `GW_APPROVE`, `GW_FACTORY`,
  `GW_HTTP_TOKEN`, `GW_EVENTS=off`, and one `<SERVICE>_CMD` override per service.
* Option parsing is strict: an unknown option is `BAD_INPUT` (exit 2), never silently ignored.

## Local HTTP (built): `gw serve`

* Binds `127.0.0.1` by default; `--bind ::1` (or any `127.x` / `localhost`) picks another loopback address. Refuses to start on any other address unless `--bind` is given **and**
  a bearer token is configured (`GW_HTTP_TOKEN`, at least 16 characters; refusal is exit 2 `BAD_INPUT`). When it is set,
  every request needs `Authorization: Bearer <token>` (else `UNAUTHORIZED`); rejects requests whose `Host` header is not a loopback name (DNS rebinding
  defence); sends no CORS headers by default.
* Surface restriction: `surfaceRisks.http` applies, so by default only `read` and `write` capabilities are
  callable over HTTP.
* Request bodies are capped (default 1 MiB, the same cap as an MCP message line and CLI `--input`). A malformed
  `flx.factory` body for `/v1/plan` or `/v1/runs` is 400 `BAD_INPUT`. Request approvals are ignored ([04](04-routing-and-policy.md)); approvals come from the server's own `GW_APPROVE` / `--approve`.
* Every response except `/openapi.json` is the envelope. HTTP status comes from `error.code`: `FORBIDDEN`, `APPROVAL_REQUIRED`,
  `LOOP_DETECTED`, `HOST_DENIED` 403; `UNAUTHORIZED` 401; `BUDGET_EXCEEDED` 402; `PAYLOAD_TOO_LARGE` 413;
  `METHOD_NOT_ALLOWED` 405; `TIMEOUT` 504; `UNSUPPORTED` 501; otherwise exit 2 is 400, 3 is 404, 4 is 409, other failures 500.

| Method and path | Purpose | Notes |
|---|---|---|
| `GET /v1/services` | list services (`?gm=parry` filters by concept) | |
| `GET /v1/services/{id}` | service detail | |
| `GET /v1/services/{id}/capabilities/{name}` | capability detail with input schema | |
| `GET /v1/mechanics` and `/v1/mechanics/{concept}` | routing by concept | |
| `POST /v1/call/{service}/{capability}` | body `{input, mode?, maxCostUsd?, run?, station?}` | returns the envelope |
| `POST /v1/plan` | body is an `flx.factory` | verdicts only |
| `POST /v1/runs` | body is an `flx.factory` or `{factory, mode?, maxCostUsd?, concurrency?, keepGoing?, dryRun?}`; starts a run in the background | 200 envelope `{run, factory, state: "running", status, events}`; approvals in the body are ignored; denied stations, `surfaceRisks` and the run lock (409 `LOCKED`) apply as on the CLI |
| `GET /v1/runs/{id}` | run state derived from the event log (`running`, `succeeded`, `failed`, `cancelled`, `interrupted`), per-station state, attempts, cost | 404 for an unknown run |
| `DELETE /v1/runs/{id}` | cancel a run (in this server, else through the lock file) | 404 when not active |
| `GET /v1/events` | server-sent events tailing `gateway.jsonl` (`?run=`) | |
| `GET /v1/health` | `gw health` | |
| `GET /openapi.json` | generated OpenAPI 3.1 | the raw document, not an envelope |

The OpenAPI document is generated from the registry, never hand-written: one `POST /v1/call/{service}/{capability}`
operation per capability with its `inputSchema` as the request schema, the envelope as the response schema, and
`x-gw-risk`, `x-gw-modes`, `x-gw-cost`, `x-gw-implements` extensions. Test case GW-HTTP-003 asserts it validates
and lists every `available` capability.

## MCP (built): `gw mcp`

A stdio JSON-RPC server (MCP protocol, zero dependencies like game-factory's own `mcp/`), serving the same
capabilities as tools.

| Tool | Purpose |
|---|---|
| `gw_services`, `gw_describe`, `gw_mechanics` | discovery, including routing by concept |
| `gw_plan` | verdicts for a factory graph |
| `gw_call` | generic: `{target, input, mode?, maxCostUsd?}` |
| one tool per `available` capability, named `<service>__<capability with dots as underscores>` (override with `tool`) | typed call with the capability's `inputSchema` |
| `gw_health` | health |

Rules: `surfaceRisks.mcp` applies (read and write by default, so an agent cannot run `exec` or `net` capabilities
through MCP unless the operator widens policy); `approve` is not a tool argument; the tool result is the envelope as
JSON text with `isError` set from `ok`; `proposed` capabilities are listed with a `[proposed]` prefix in their
description and fail with `UNSUPPORTED` if called.

## Library

```js
import { loadRegistry, defaultDirs } from 'game-factory-gateway/src/registry.mjs';
import { createGateway } from 'game-factory-gateway/src/gateway.mjs';
const registry = loadRegistry({ dirs: defaultDirs({ cwd }) });
const gw = createGateway({ registry, policyDoc, cwd, surface: 'cli' });
const { envelope, exit } = await gw.call('game-pipeline.plan', { manifest: 'pipeline/manifest.yaml' });
```

`call` never throws for expected failures; it returns `{envelope, exit, retryable, state}`.

## Generated clients

Because the OpenAPI document and the MCP tool list both come from the registry, game-factory's existing client
generator can consume `/openapi.json` and produce the same typed client it produces for its own capabilities (P3).
