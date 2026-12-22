# 05 Orchestration

Status: **`gw plan` is built** (topological order, waves, per-station policy verdicts, no execution; tests
GW-PLN-001..006). **`gw run` and `gw cancel` are built** (roadmap P2, `src/orchestrate.mjs`; tests GW-ORC-001..017,
GW-CLI-016/017, GW-HTTP-009). This document is the contract; where it says "must" it is a requirement. Deliberately
deferred: a `when:` condition on stations (so `skipped` only ever means budget), a `cached` verdict from a `plan`
call before dispatching `build` (a station is one call), and replaying a station result across a `--resume` (the
replay memo is per process; resume already skips `succeeded`/`cached` stations).

## Scope: across subsystems, not inside them

game-pipeline already runs a DAG of stages with content-addressed caching, a cost ledger and resume. The gateway
does not redo that. It orchestrates the **factory graph**: an `flx.factory` document for one game, whose
stations are bound to gateway capabilities (`machine: {service, capability}`) and grouped into lines (art,
audio, levels, code, build/release, QA). One station may be a single call (`audio-build.build`) or a whole
game-pipeline run. Caching is **delegated** to whichever subsystem owns the artifact; the gateway only records
what it was told (`cached`).

## The input: an `flx.factory` graph

```json
{ "flx": 1, "kind": "flx.factory", "id": "pawfall", "title": "Pawfall",
  "lines": [{ "id": "audio", "label": "Audio", "type": "flx:Line" }],
  "stations": [
    { "id": "bgm_plan",  "line": "audio", "type": "gw:capability_call",
      "machine": { "service": "audio-build", "capability": "plan" },
      "params": { "manifest": "audio/audio.toml" } },
    { "id": "bgm_build", "line": "audio", "type": "gw:capability_call",
      "machine": { "service": "audio-build", "capability": "build" },
      "params": { "manifest": "audio/audio.toml" } } ],
  "edges": [{ "id": "e1", "from": "bgm_plan.out", "to": "bgm_build.in", "type": "flx:dataflow" }] }
```

* `machine` binds a station to `svc.cap` (or a logical name). A station without a machine is manual or planned:
  it is scheduled around but never run.
* `params` is the capability input, validated against its `inputSchema` like any call.
* The station type `gw:capability_call` and the classes `gw:Service`, `gw:Route`, `gw:Policy`, `gw:Job`,
  `gw:Approval` come from the `gw` vocabulary pack owned by lines.

### Edge semantics

Every edge type means the `from` end runs **before** the `to` end. For `flx:dependsOn` this is the lines definition
(SPEC/02 of game-factory-lines): the target needs the source's `done`, and control edges run `x.done` to `y.start`. Ports (`station.port`) are reduced to stations for
scheduling. Unknown stations or edge types are `BAD_INPUT`; a cycle is `CYCLE` (exit 2) naming the stations
involved. (Confirmed against lines, [13](13-risks.md) R-12.)

## Plan (built)

`gw plan factory.json` returns, without executing or writing anything:

* `order` and `waves`: Kahn's algorithm with ids sorted inside each wave, so the output is deterministic;
  stations in one wave are independent and may run concurrently;
* per station: resolved `svc.cap` and how it was resolved (`via`), effective mode and risk, whether it is billable,
  whether approval is still missing, the fixed estimate if there is one, and a **verdict** (`allow` or a policy
  code such as `APPROVAL_REQUIRED`, `PATH_DENIED`, `BAD_INPUT`, `UNKNOWN_SERVICE`);
* `totals`: stations, runnable, denied, estimated USD, count of billable stations with no estimate.

`next` lists a `fix <station>: <CODE>` line per denied station; with none denied it says `gw run <factory.json> executes this plan`.

## Station state machine

Station states are exactly the FLX canonical states: `planned, queued, blocked, running, succeeded, cached,
skipped, failed, cancelled`. Transitions the orchestrator may emit (the canonical validator in `vendor/flx`
rejects the others):

```mermaid
stateDiagram-v2
  [*] --> planned
  planned --> queued: run accepted
  queued --> blocked: dependency failed, denied by policy, or waiting for approval
  blocked --> queued: approval granted, dependency recovered
  queued --> running: dispatched
  queued --> cached: subsystem reports a cache hit
  queued --> skipped: when-condition false, budget exhausted, disabled
  running --> succeeded
  running --> failed
  running --> cancelled: cancel requested
  failed --> queued: retry (attempt n+1)
  succeeded --> [*]
  cached --> [*]
  skipped --> [*]
  failed --> [*]
  cancelled --> [*]
```

Gateway-side meaning of the exit codes, from the `gw` vocabulary's state mappings: exit 0 is `succeeded`, exits 1,
2 and 3 are `failed`, exit 4 (conflict, for example a locked state directory) is `blocked`, and a job awaiting
approval or denied by policy is `blocked`. Events carry both the state and the native detail.

## Execution (built)

1. **Validate** the factory and every station (as `plan` does). Refuse to start if any runnable station is denied,
   unless `--keep-going` marks denied stations `blocked` and runs the rest.
2. **Run id.** `run-` plus a lowercase ULID (`run-01k...`), written to every event (`run`), exported to children as
   `GW_RUN`. The prefix and lowercase are required: the canonical FLX event schema types `run` as an entity id
   (`^[a-z][a-z0-9_.-]*$`), which a bare ULID (upper case, may start with a digit) would fail.
3. **Schedule** waves with a concurrency limit (`--concurrency N`, default 2) and an optional per-service limit
   (`defaults.maxConcurrent` in the descriptor) to protect rate-limited providers. When any budget is configured,
   billable stations run one at a time, so each sees the previous one's spend.
4. **Dispatch** each ready station through the normal `gateway.call` pipeline, so policy, redaction, cost
   accounting and events are identical to a single call.
5. **Propagate**: a failed station marks its transitive dependants `blocked` (not `failed`), independent branches
   continue.
6. **Finish** with a `flx:run.finished` event (state `succeeded`, `failed` or `cancelled`) and exit 0 only if every
   machine-bound station is `succeeded` or `cached`. Denied stations run with `--keep-going` are `blocked`, so a
   partial run exits 1. The envelope carries the run id, per-station final state, attempts and cost, and totals; on
   failure the same object is in `error.details` (`RUN_FAILED`, `BUDGET_EXCEEDED`, `CANCELLED`).

### Who emits which station state

`gateway.call` is told `stationState: false` by the orchestrator, so the orchestrator is the only writer of
`flx:station.state` during a run (the gateway still writes `gw:job.dispatched` / `gw:job.completed` with
`data.attempt`, cost and policy events; a plain `gw call --station X` keeps its old behaviour). Per station, a fresh
run writes `planned`, `queued`, then `running` (from a gateway hook that fires only after policy passed, so a policy
denial is `queued -> blocked` and a budget denial is `queued -> skipped`), then the terminal state. A failed attempt
that will be retried writes `failed` (with `willRetry`, `delayMs`) then `queued` (attempt n+1). A cache hit is
only known after the call, so it is written `running -> queued -> cached` (`data.reason: "cache-hit"`); both steps
are canonical, and `running -> cached` is not. Stations with no `machine` get no events. Dependants of a failed,
denied or starved station are `blocked` (`data.reason: "dependency"`, `data.blockedBy` the root cause) the moment it
ends; on cancel, queued stations are left `queued`.

### Retries and backoff

A station is retried only when **all** hold: the normalised failure has `retryable: true` (`TIMEOUT`,
`TRANSIENT`, `PROVIDER_ERROR`, `STREAM_STALLED`), the attempt count is below `retry.max` (default 2 extra
attempts; `station.retry.max`, else the factory's `retry.max`), and **either** the capability is `idempotent` **or** the failure cannot have billed (`mayBill` false).
Delay is exponential with full jitter: `min(cap, base * 2^n) * rand()`, base 2 s, cap 60 s. A failure that may
have billed on a non-idempotent capability is never retried automatically; the station fails and the operator
decides. Each attempt is its own `gw:job.dispatched` / `gw:job.completed` pair with `data.attempt`.

### Idempotency keys

Each dispatch computes `key = sha256(service, capability, mode, canonical-JSON(input))` (written to
`gw:job.dispatched` as `data.idempotencyKey`). Within a run, a second dispatch with the same key (another station
with identical capability, mode and params, even in the same wave) waits for the first and returns its result
instead of running (`data.replayed: true` on its `gw:job.completed` and terminal `flx:station.state`, attempts 0).
Only `succeeded`, `cached` and `failed` outcomes are replayed. The same key in a different run is allowed (a new run
is a new decision). Replays never create a `flx:cost.incurred` event.

An explicit `gw run --idempotency-key K` names the **run request**. It is recorded in that run's `flx:run.started`
event (`data.idempotencyKey`, `data.requestHash` = sha256 of the canonical factory document, mode and `--max-cost`),
so the event log is the only store. Reusing `K` with a different request is `IDEMPOTENCY_CONFLICT` (exit 4); with the
same request it returns the earlier run's result (`replayed: true`, no new run), or `CONFLICT` (exit 4, resume hint)
when that run never finished. Concurrency, retries and resume options are not part of the request.

### Caching delegation

The gateway does not cache results. It forwards the subsystem's own verdict:

| Subsystem signal | Station state |
|---|---|
| game-pipeline stage `CACHED` | `cached` |
| audio-build asset `skip` / `skipped` | `cached` |
| a capability with `cache: "none"` | never `cached` |

When a whole station is a `plan`-then-`build` pair, the plan's `skip` rows let the station finish as `cached`
without a build call when nothing is stale. Cost for cached work is zero by construction.

### Budgets during a run

Run, factory and day budgets are re-evaluated **before every dispatch** from the event log, so concurrent
stations see each other's spend. When the remaining budget cannot cover a station's estimate the station becomes
`skipped` with `data.reason = "budget"`, a `gw:budget.exceeded` event is emitted, and dependants become
`blocked`. The run exits 1 with `BUDGET_EXCEEDED` details naming the first station that was starved.

### Cancel

`gw cancel <run>` (or SIGINT/SIGTERM on the foreground `gw run`) must: stop dispatching, send SIGTERM to every
running child's process group, wait `killGraceMs` (2 s), then SIGKILL; emit `flx:station.state cancelled` for
running stations and leave queued ones as `queued`; and set `mayBill` so the operator knows a provider call may
have completed. Exit code 1 with code `CANCELLED`. The mechanism for single calls is built (abort signal in
`run.mjs`, tests GW-RUN-001, GW-RUN-004).

Mechanism: a run holds `.flx/run-<factory>.lock` (JSON `{run, factory, pid, start, startedAt}`; `start` is the
process start identity: Linux boot id plus start tick from `/proc`, else `ps` start time). `gw cancel` finds the
lock naming the run and signals its pid with SIGTERM **only after proving the pid is still that process**; the
foreground run turns SIGTERM into the abort above. A pid in a file is untrusted: pids <= 1 or beyond `pid_t` are
never signalled, a dead or reused pid (identity differs) is a stale lock (removed, nothing signalled,
`outcome: "stale-cleaned"`, exit 3), and an unprovable identity is refused (`CANCEL_REFUSED`, exit 1). A run in the
same process (HTTP, tests) is cancelled through its handle. Node has no `flock`, so ownership is proven by identity
rather than by a held file lock.

### Resume

State lives in the events, not in memory (`deriveRun` folds them; `GET /v1/runs/{id}` uses the same fold). `gw run
<factory.json> --resume <run-id>` must: read `.flx/events/gateway.jsonl`,
derive each station's last state, treat `running` with no later terminal event as `failed` (`reason:
"orphaned"`, the previous process died), skip stations already `succeeded` / `cached`, and re-dispatch the rest
under the **same run id** with the next attempt number. Budgets already spent in that run count against the
remaining budget. Resuming never re-runs a `succeeded` station.

## Concurrency and ordering guarantees

* Events from one run are written by one process in causal order; the FLX validator's per-station transition check
  is the test oracle.
* Readers order events by `(t, id)`, and `t` has millisecond resolution, so ids must agree with write order inside a
  millisecond. One ULID generator serves every emitter of a log (`createGateway`'s `fork` shares it), and a resume
  first advances the generator past every id the run already has (`advancePast`), so the resumed run's events sort
  after the earlier ones even when that run was written by another process in the same millisecond (GW-ORC-018).
* Two simultaneous `gw run` processes on one factory are serialised by a lock file in `.flx/` (`LOCKED`, exit 4).
  The lock is created exclusively (`O_EXCL`); a lock whose process is gone or was reused is taken over; one that
  cannot be verified is left alone (`LOCKED`, with the lock path to remove by hand). Add `.flx/*.lock` to the
  game repository's `.gitignore`.
* A station never starts before every `from` end of its incoming dataflow edges is `succeeded` or `cached`.

## What is not orchestrated

Fan-out inside a subsystem (`foreach` in game-pipeline), provider selection (audio-build), and artifact
content-hashing stay inside their owners. The gateway sees one station per call.
