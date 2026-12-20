# game-factory-gateway: specification

`gw` is the **pipeline manager** for the game factory: an API gateway and a (very small, local) service mesh in
front of the factory's subsystems. Every subsystem keeps its own CLI, language and conventions. The gateway
gives them one registry, one result envelope, one set of exit codes, one policy engine and one event stream.

Status: **P0 is built** (registry, dialect adapters, policy, `gw services|mechanics|describe|call|health|plan`,
FLX event emission). Orchestration, HTTP and MCP surfaces are specified here and scheduled in
[11-roadmap.md](11-roadmap.md). Each document says which parts are built and which are proposed.

## Reading order

| # | Document | Read it for |
|---|---|---|
| 00 | [Vision](00-vision.md) | purpose, users (agents, humans, IDEs, CI), non-goals |
| 01 | [Architecture](01-architecture.md) | components, call flow, diagrams, where files live |
| 02 | [Service registry](02-service-registry.md) | the `gw/1` service descriptor: every field, argv templates, cost model, `implements[]` |
| 03 | [Dialects and normalisation](03-dialects-and-normalisation.md) | exact mapping tables from gf / gp / ab / aa to `{ok,data,error,next}` and exit 0..4 |
| 04 | [Routing and policy](04-routing-and-policy.md) | `svc.cap`, logical names, routing by concept, risk, approvals, budgets, modes, confinement |
| 05 | [Orchestration](05-orchestration.md) | DAG over an `flx.factory`, state machine, retries, caching, budgets, cancel, resume |
| 06 | [Observability](06-observability.md) | FLX events with examples, correlation ids, CloudEvents / OpenTelemetry mapping |
| 07 | [Interfaces](07-interfaces.md) | CLI, local HTTP + OpenAPI, MCP tools, envelopes, status mapping |
| 08 | [Integration](08-integration.md) | what changes (as proposals) in game-factory, game-pipeline, audio-build, ai-audio, tracker, lines, foreman |
| 09 | [Security](09-security.md) | threat model and the control that answers each threat |
| 10 | [Test plan](10-test-plan.md) | every test case id, what it proves, status |
| 11 | [Roadmap](11-roadmap.md) | phases P0..P5 with exit criteria |
| 12 | [Decisions](12-decisions.md) | ADRs with alternatives (build vs Envoy/Kong, in-process vs daemon, ...) |
| 13 | [Risks](13-risks.md) | what could go wrong and what we do about it |

## Shortest useful path

* Using it: `gw services`, `gw describe <svc>.<cap>`, `gw call <svc>.<cap> --input '{...}'`, `gw mechanics parry`.
  See the repository README and [07-interfaces.md](07-interfaces.md).
* Adding a subsystem: write `services/<id>.service.json` ([02](02-service-registry.md)), pick or add a dialect
  ([03](03-dialects-and-normalisation.md)), run `npm run verify`.
* Changing policy: [04](04-routing-and-policy.md) and [09](09-security.md); add a test id in [10](10-test-plan.md).

## Conventions used in these documents

* **Built** means implemented in this repository and covered by a test id. **Proposed** means specified, not built.
* `svc.cap` is a service id plus a capability name, for example `game-pipeline.plan` or `game-factory.combat3d.validate`.
* Terms with a prefix (`flx:`, `gw:`, `gm:`, `gf:`, `gp:`, `ab:`, `aa:`) are FLX CURIEs. The format is owned by
  game-factory-lines; this repository only vendors it (`vendor/flx/`).
* Exit codes are the game-factory contract everywhere: 0 ok, 1 failed, 2 usage / bad input, 3 not found, 4 conflict.
