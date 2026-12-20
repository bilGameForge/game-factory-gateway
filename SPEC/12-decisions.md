# 12 Decisions

ADR format: context, decision, alternatives considered, consequences. Status is `accepted` unless noted.

## ADR-001: build a small gateway instead of adopting Envoy, Kong or Istio

**Context.** The problem looks like API-gateway territory: registry, routing, policy, retries, observability.
Mature products exist (Envoy, Kong, Istio, plus lighter ones such as Traefik or Tyk).

**Decision.** Build a small zero-dependency Node gateway.

**Alternatives.**
1. *Envoy or Kong in front of HTTP wrappers.* Both route HTTP between network services. The subsystems here are
   **CLIs** that exit; they have no ports. We would first have to build an HTTP wrapper around each, then run a
   proxy, then write plugins (Lua for Kong, WASM or filters for Envoy) for the parts that matter: dialect
   normalisation, cost caps, path confinement, FLX events. The product would supply only the part we need least.
2. *Istio / a service mesh.* Its value is mTLS, discovery, traffic shifting across many replicas. None exists
   here; it needs Kubernetes.
3. *A workflow engine (Temporal, Airflow).* Strong on orchestration, heavy to run locally, and does not address
   normalisation, risk classes or the existing envelope contract.
4. *Extend game-factory's own CLI.* Possible, but it would tie every subsystem to one repository's release cycle,
   and the orchestrating role needs to sit outside any one subsystem.

**Consequences.** We own the code, but it is small, has no dependencies, and shares conventions (envelope, exit
codes, risk classes, zero-dependency schema validator) with the repos it fronts. If the factory ever grows
network services, Envoy or Kong can sit in front of `gw serve` without changing the descriptors.

## ADR-002: in-process library and CLI first, daemon later

**Context.** A real gateway is a long-running proxy. The factory's users are agents and scripts that run short
commands in a repository.

**Decision.** `gw` is a library plus a CLI; each `gw call` is a short-lived process. State (events) lives in files.
A daemon (`gw serve`) is an optional later surface over the same library.

**Alternatives.** Daemon first (central rate limiting and a warm cache; but a process to start, monitor and
secure, and it fights the "every agent just runs a command" model). Sidecar per subsystem (nothing to attach to).

**Consequences.** No shared in-memory state between calls: budgets and idempotency must be derived from the event
log (ADR-006). Concurrent `gw` processes are possible, so the event log is append-only with one writer name per
process type, and `gw run` takes a lock.

## ADR-003: descriptors are JSON data; dialects are code

**Decision.** Everything declarative about a subsystem (command, capabilities, schemas, risk, cost, concept
tags) lives in a JSON descriptor. Only the translation of a subsystem's output convention lives in code, in a
dialect module, and several subsystems may share one.

**Alternatives.** Descriptors with embedded mapping rules or scripts (turns data into code; harder to review and to
trust, T-06). Pure code per subsystem (adding a service needs a release).

**Consequences.** Adding a subsystem that speaks `{ok,data,error,next}` is a JSON file. A new output convention
needs one small module plus fixtures, and its table is documented and drift-guarded.

## ADR-004: the canonical envelope and exit codes are game-factory's

**Decision.** `{ok,data,error,next}` with exit codes 0..4 everywhere, with native detail kept in
`error.details.native`.

**Alternatives.** A richer error model (problem+json); gRPC-style status codes. Both would add a fourth
convention instead of unifying three. The envelope is already what agents and game-factory clients parse.

**Consequences.** Native exit 3 and 4 collisions are resolved by mapping through code tables (never passthrough).
Anything finer than five exit codes lives in `error.code`.

## ADR-005: descriptor `kind` is a transport; it is not an FLX document kind

**Context.** FLX documents carry `kind: "flx.event"` etc. A service descriptor also has a `kind` (`cli`, `http`,
`mcp`, `inproc`).

**Decision.** Keep the field name `kind` in the descriptor but treat it as the transport, in a different
namespace from FLX document kinds. Descriptors are `gw/1` documents, marked with `"gw": 1`, not `flx: 1`.

**Alternatives.** Rename to `transport` (clearer, but diverges from game-factory's descriptors where `kind`
already means this); make descriptors FLX documents (couples a local config format to the FLX release cycle).

**Consequences.** Documented in [02](02-service-registry.md); the descriptor schema is the gateway's own
(`schemas/service.v1.json`) and does not live in lines.

## ADR-006: spend is derived from events, not stored in a ledger

**Decision.** Run, factory and day spend are the sum of `flx:cost.incurred` events in `gateway.jsonl` that match
the scope.

**Alternatives.** A separate ledger file or SQLite (a second source of truth that can disagree with the events the
visualizer shows); asking subsystems for their ledgers (inconsistent formats; they only know their own spend).

**Consequences.** One log serves budgets, visualization and audit. Cost is recorded after the call; concurrent
stations therefore see each other's spend only after completion, which is why estimates are checked **before**
dispatch against remaining budget and why the orchestrator re-reads before each dispatch. Deleting the log resets
budgets (T-15, R-04); subsystem-side caps are the second line.

## ADR-007: approvals belong to the operator's session

**Decision.** `--approve` / `GW_APPROVE` are set by whoever starts the process. HTTP and MCP requests cannot carry
approvals, and by default cannot reach `exec` or `net` capabilities.

**Alternatives.** Interactive confirmation prompts (breaks non-interactive use); signed approval tokens (reasonable
later if remote use appears).

**Consequences.** An agent can only do what the human who launched it allowed; the denial message tells the agent
exactly what to ask for.

## ADR-008: cost cap is mandatory for billable calls; unknown cost reserves the cap

**Decision.** No cap, no billable call. When the cost cannot be estimated, the whole cap is booked as reserved
spend (or the call is denied by policy).

**Alternatives.** Allow uncapped calls with a warning (the failure mode this tool exists to prevent); estimate
from history (needs data we do not have yet).

**Consequences.** Slightly more typing for real runs; an overestimating reservation can starve a later station
in one run, which is visible in the event log (`source: "reserved"`).

## ADR-009: caching is delegated

**Decision.** The gateway never caches subsystem results. It forwards `cached` states reported by the owner of
the artifact (game-pipeline content hashes, audio-build lock file).

**Alternatives.** A gateway-level cache keyed on input (would have to understand each subsystem's inputs, files
and provider nondeterminism; two caches that can disagree).

**Consequences.** Idempotency keys only de-duplicate within a run; cross-run reuse comes from the subsystem.

## ADR-010: routing by concept returns candidates; it does not auto-call

**Decision.** `gw mechanics <concept>` resolves concepts through the vendored `gm` vocabulary and lists
providers; it never picks one and calls it.

**Alternatives.** `gw call concept:parry` that dispatches to "the" implementation. A concept (parry) maps to both
a validator and a simulator with different effects, risk and cost, and different games need different
primitives, so an automatic choice would be a guess.

**Consequences.** An agent or `mechanics.check` makes the choice with the candidates in front of it. Hierarchy
expansion (a parent returns its children's providers) is automatic because it is only a query.

## ADR-011: vendor FLX, do not depend on lines at runtime

**Decision.** `vendor/flx` holds a pinned, hashed copy of lines' schemas, vocab packs and validator;
`scripts/sync-flx.mjs --check` is part of `npm run verify`.

**Alternatives.** A git submodule or npm dependency (breaks the zero-dependency, single-checkout workflow);
referencing the sibling directory at runtime (fragile outside the monorepo layout); copying by hand (drifts).

**Consequences.** Format changes arrive through an explicit sync commit with a diff to review. The gateway runs
without lines present; drift is only checked when lines is.

## ADR-012: one writer per events file, named `gateway`

**Decision.** The gateway appends only to `.flx/events/gateway.jsonl`, never into another tool's file, and never
into `.tracker/`.

**Alternatives.** Share one events file with locking (contention across processes and languages).

**Consequences.** Readers merge files; two gateway processes in one repository append to the same file with
single `write` calls per line (atomic enough on local filesystems for lines under the pipe buffer size; the
orchestrator holds a lock anyway).

## ADR-013: no shell, no strings: argv arrays only

**Decision.** Descriptors define commands as arrays and argv as templates; there is no field that is a shell
string.

**Alternatives.** Command strings with placeholders (the classic injection bug).

**Consequences.** Some one-off pipelines need a wrapper script on the subsystem side. That is acceptable.

## ADR-014: `fake` is the default mode

**Decision.** If the caller does not choose a mode, the capability runs in `fake` (or, for capabilities that
declare no modes, as is).

**Alternatives.** `offline` default (can still be slow or write files); no default (annoying for read calls).

**Consequences.** Agents must opt in to spending, and policy can pin the default.

## ADR-015: the orchestrator owns station states; the run lock proves identity, not just liveness

**Context.** `gw run` ([05](05-orchestration.md)) must produce per-station state sequences that pass the canonical FLX
transition check, survive `kill -9`, and be cancellable from another process, with zero runtime dependencies.

**Decision.**
* During a run the orchestrator is the only writer of `flx:station.state` (`gateway.call` gets `stationState: false`
  and an `onStart` hook). `running` is written when the call is actually dispatched, after policy passed, so a policy
  denial is `queued -> blocked` and a budget denial `queued -> skipped`. A cache hit is `running -> queued -> cached`
  because the canonical table has no `running -> cached`. Run ids are `run-<lowercase ulid>` because the schema's
  entity-id pattern rejects a bare ULID.
* State is derived from the event log (resume, `GET /v1/runs/{id}`, explicit idempotency keys). An explicit
  `--idempotency-key` is stored in `flx:run.started` with a hash of the request; there is no separate key store.
* The lock is `.flx/run-<factory>.lock`, created with `O_EXCL`, holding `{run, pid, start}`. `start` is the process
  start identity (Linux boot id and start tick, else `ps` start time). A lock is stale only when its pid is gone or its
  identity differs. `gw cancel` signals only a verified pid (SIGTERM; the foreground run turns it into the abort of
  SPEC/05) and refuses otherwise.

**Alternatives.** `flock` (not available from Node without a native addon or a child process, and not portable);
trusting `kill(pid, 0)` (kills a stranger after pid reuse); a pid file plus a control socket (more moving parts, a
listener to secure); keeping station states in the gateway (the orchestrator then cannot express retries, cache hits
and blocked propagation as legal transitions).

**Consequences.** The lock-takeover race between two processes that both see the same stale lock is narrowed (the file
content is re-checked before removal) but not closed. The lock file should be git-ignored in game repositories.
Billable stations are serialised when any budget is configured, because budgets are read from events and concurrent
calls would otherwise all pass the same check.
