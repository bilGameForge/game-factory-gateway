# 05 Orchestration

Status: **`gw plan` is built** (topological order, waves, per-station policy verdicts, no execution; tests
GW-PLN-001..006). **`gw run` is proposed** (roadmap P2). This document is the contract the P2 implementation must
meet; where it says "must" it is a requirement, not a description of existing code.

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

`next` lists a `fix <station>: <CODE>` line per denied station; with none denied it says `gw run (P2)`.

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

## Execution (proposed)

1. **Validate** the factory and every station (as `plan` does). Refuse to start if any runnable station is denied,
   unless `--keep-going` marks denied stations `blocked` and runs the rest.
2. **Run id.** A ULID, written to every event (`run`), exported to children as `GW_RUN`.
3. **Schedule** waves with a concurrency limit (`--concurrency N`, default 2) and an optional per-service limit
   (`defaults.maxConcurrent` in the descriptor, proposed) to protect rate-limited providers.
4. **Dispatch** each ready station through the normal `gateway.call` pipeline, so policy, redaction, cost
   accounting and events are identical to a single call.
5. **Propagate**: a failed station marks its transitive dependants `blocked` (not `failed`), independent branches
   continue.
6. **Finish** with a run summary event and exit 0 only if every runnable station is `succeeded`, `cached` or
   `skipped`.

### Retries and backoff

A station is retried only when **all** hold: the normalised failure has `retryable: true` (`TIMEOUT`,
`TRANSIENT`, `PROVIDER_ERROR`, `STREAM_STALLED`), the attempt count is below `retry.max` (default 2 extra
attempts), and **either** the capability is `idempotent` **or** the failure cannot have billed (`mayBill` false).
Delay is exponential with full jitter: `min(cap, base * 2^n) * rand()`, base 2 s, cap 60 s. A failure that may
have billed on a non-idempotent capability is never retried automatically; the station fails and the operator
decides. Each attempt is its own `gw:job.dispatched` / `gw:job.completed` pair with `data.attempt`.

### Idempotency keys

Each dispatch computes `key = sha256(service, capability, mode, canonical-JSON(input))`. Within a run, a second
dispatch with the same key returns the first result instead of running (`data.replayed: true`). The same key with
a different run is allowed (a new run is a new decision). An explicit `--idempotency-key` that was already used
with **different** input is `IDEMPOTENCY_CONFLICT` (exit 4). Replays never create a `flx:cost.incurred` event.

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

### Resume

State lives in the events, not in memory. `gw run --resume <run-id>` must: read `.flx/events/gateway.jsonl`,
derive each station's last state, treat `running` with no later terminal event as `failed` (`reason:
"orphaned"`, the previous process died), skip stations already `succeeded` / `cached`, and re-dispatch the rest
under the **same run id** with the next attempt number. Budgets already spent in that run count against the
remaining budget. Resuming never re-runs a `succeeded` station.

## Concurrency and ordering guarantees

* Events from one run are written by one process in causal order; the FLX validator's per-station transition check
  is the test oracle.
* Two simultaneous `gw run` processes on one factory are serialised by a lock file in `.flx/` (`LOCKED`, exit 4).
* A station never starts before every `from` end of its incoming dataflow edges is `succeeded` or `cached`.

## What is not orchestrated

Fan-out inside a subsystem (`foreach` in game-pipeline), provider selection (audio-build), and artifact
content-hashing stay inside their owners. The gateway sees one station per call.
