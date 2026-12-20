# 00 Vision

## The problem

The game factory is a set of independent subsystems, each good at one thing:

| Subsystem | Language | What it does | How it answers |
|---|---|---|---|
| game-factory | Node | capability registry (gameplay primitives, project scaffolding, guides) | `{ok,data,error,next}`, exit 0..4 |
| game-pipeline | Python | YAML-manifest DAG of generation stages (images, 3D, ...) with cache and cost ledger | same envelope, extra error codes |
| audio-build-subsys | Python | TOML-manifest audio asset builds across providers | bare JSON payload, `{code,message,hint,provider}` errors, exit 0..7 and 130 |
| ai-audio-pipeline | Python | music / stem / crossfade generation and checks | bare JSON, `{"error":{...}}` on stderr, exit 0..10 |

An agent or a human who wants "build the audio for this game, but never spend more than $2" must today know four
CLIs, four error conventions and four ideas of "dry run", and must police cost and file access by hand.
Each subsystem also reinvented the same cross-cutting pieces: risk classes, budgets, redaction, exit codes.

## The idea

A gateway in front of the subsystems, the same idea as an API gateway in front of microservices, scaled down to a
single developer machine:

* **Registry:** one descriptor per subsystem says what it can do, how to call it, how risky and how expensive each
  capability is. Nothing is discovered by guessing.
* **Normalisation:** a dialect adapter turns each subsystem's native answer into the canonical envelope and exit
  code, keeping the native code in `error.details.native` so nothing is lost.
* **Routing:** callers name `service.capability`, a logical name (`audio.build`) or a **gameplay concept**
  (`gw mechanics parry`), and the gateway finds the implementation.
* **Policy:** one engine decides, before anything runs, whether a call is allowed: risk class, approvals, mode
  (`fake|offline|real`), cost caps and budgets, path confinement, secret handling.
* **Orchestration** (proposed, P2): run an FLX factory graph across subsystems with concurrency, retries, resume
  and cancel, and state names taken from the FLX canonical vocabulary.
* **Observability:** every call emits FLX events (`flx.event` JSONL), so the visualizer, the tracker and the
  foreman's register all see the same story.

## Users

| User | What they need from the gateway |
|---|---|
| **AI agents** | one tool surface (CLI and later MCP), machine-readable errors with `next` hints, hard cost and path limits they cannot talk their way past |
| **Humans** | `gw plan` to see order, cost and approvals before anything runs; readable output without `--json` |
| **IDEs** | a stable local HTTP API with an OpenAPI document (P3) |
| **CI** | exit codes 0..4, `fake` mode by default, deterministic event logs |
| **Other factory repos** | game-factory-lines reads the events, foreman records decisions about services, game-factory can act as a client or a peer |

## Principles

1. **Safe by default.** Default mode is `fake`. `real` needs an explicit approval and a cost cap. HTTP and MCP
   surfaces expose only `read` and `write` risk unless policy widens it.
2. **Never lose information.** Normalising must not discard the native error code, native exit code or the raw
   result of a failed run.
3. **No shell, ever.** Commands are argv arrays rendered from validated input.
4. **Zero runtime dependencies.** Node >= 20 ESM, like the other repos.
5. **Descriptors, not code, add a subsystem.** A new subsystem should need a JSON file and, only if its output
   convention is new, one small dialect module.
6. **FLX is the shared language.** Names for states, event types and mechanics come from FLX (owned by
   game-factory-lines); the gateway never invents a parallel vocabulary.

## Non-goals

* Not a network service mesh: no mTLS, sidecars, service discovery, load balancing ([01](01-architecture.md) and
  [12](12-decisions.md) say which gateway/mesh concepts apply and which do not).
* Not a replacement for game-pipeline's own DAG engine: the gateway orchestrates **across** subsystems and
  delegates caching and stage execution to the subsystem that owns them.
* Not a package manager or deployer for the subsystems.
* Not an authentication system for remote users. The HTTP surface binds to loopback and is for local tools.
* Not a source of truth for the game's mechanics model. That is the `flx.game` document owned by lines; the gateway
  only routes by the concept tags in descriptors.

## Comparison with Kong, Envoy and Istio

| Concept | Kong / Envoy / Istio | Here | Applies locally? |
|---|---|---|---|
| Service registry | Kong services/routes, Istio ServiceEntry, Envoy clusters | `services/*.service.json` | **yes**, central to the design |
| Routing | route matching on host/path/header | `svc.cap`, logical names, concept routing | **yes**, name-based instead of URL-based |
| Request/response transformation | Kong transformers, Envoy filters | dialect adapters | **yes**, the main value |
| Timeouts | per-route timeouts | per-capability `timeoutMs`, process-group kill | **yes** |
| Retries with backoff | Envoy retry policy | orchestrator retries only `retryable` failures (P2) | **yes**, with a safety rule: never retry a call that may have billed unless idempotent |
| Rate limiting / quotas | Kong rate-limiting | cost budgets per call/run/factory/day | **yes**, money is the scarce resource, not requests per second |
| AuthN/AuthZ | Kong auth plugins, Istio AuthorizationPolicy | approvals, risk classes, surface restrictions | **yes**, in a local form: "may this caller do this risky thing?" |
| Observability | access logs, traces, metrics | FLX events, correlation ids, CloudEvents/OTel mapping | **yes** |
| Health checks | active health checks | `gw health` | **yes**, passive and on demand |
| Circuit breaking | Envoy outlier detection | possible later for repeatedly failing real-mode providers | **mostly no**, calls are minutes-long batch jobs by one user |
| Load balancing | many algorithms | none (one instance per subsystem); `priority` only breaks ties | **no** |
| mTLS / service identity | Istio | none; processes are local children, trust comes from descriptor provenance | **no**, replaced by descriptor trust levels and env scrubbing |
| Service discovery | DNS / xDS | fixed command candidates (env override, sibling dir, PATH) | **no**, only a tiny local equivalent |
| Sidecars / data plane split | Istio sidecars | none; library plus CLI in one process | **no** ([12](12-decisions.md) ADR-002) |
| Traffic shifting, canaries | Istio VirtualService | `routes` may pin which implementation a logical name uses | **barely**: pinning is all that is needed |
