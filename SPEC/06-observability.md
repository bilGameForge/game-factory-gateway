# 06 Observability

Status: **built** (tests GW-FLX-001..008, GW-CALL-010..013, GW-CLI-014). One signal format everywhere: **FLX events**.

## Where events go

Each call appends to `<flx dir>/events/gateway.jsonl` (default `./.flx/`, override `--flx-dir`; disable with
`--no-events` or `GW_EVENTS=off`). The gateway is one **writer** with id `gateway`; each file has exactly one
writer and is append-only, the same rule as `.tracker/` and every other FLX writer. Readers (the visualizer,
foreman, the tracker bridge) merge files by `t` and `id`.

Events are validated before writing (`checkEventShape`): an invalid event is a programming error and throws.
Disk errors never fail a call; they are collected in `emitter.errors`. The vendored canonical validator checks
every event type the gateway emits in test GW-FLX-008.

## Event types

| Type | When | `state` (only with `--station`) | Notes |
|---|---|---|---|
| `gw:job.dispatched` | the child is about to be spawned | `running` | `data`: mode, risk, via |
| `gw:job.completed` | the child finished and was normalised | the dialect's state | `data`: ok, exit, native, durationMs, code, retryable |
| `gw:approval.requested` | denied with `APPROVAL_REQUIRED` | `blocked` | `data.checks` lists failures |
| `gw:approval.granted` | a call that needed approval was approved | | |
| `gw:budget.exceeded` | denied with `BUDGET_EXCEEDED` | `blocked` | `data.checks` has scope and amounts |
| `gw:policy.denied` | any other denial | `blocked` | `data.code` |
| `flx:station.state` | the call is bound to a station | derived | `data.states[]` carries per-stage native and canonical states |
| `flx:cost.incurred` | a billable call finished | | `cost.usd`; `data.source` is `reported` or `reserved` |

The `gw:*` types are those defined by the `gw` vocabulary pack in game-factory-lines
(`job.dispatched`, `job.completed`, `policy.denied`, `budget.exceeded`, `approval.requested`, `approval.granted`).
The gateway adds none of its own; a new event type must be added to that pack first.

Common fields: `flx: 1`, `kind: "flx.event"`, `id` (ULID, monotonic within a process), `t` (ISO-8601 UTC, ms,
`Z`), `factory`, optional `run`, `line`, `station`, `actor {kind:"service", id:"gateway"}`, `refs`
(`gw:cap.<service>.<capability>`), and `data` with `correlationId`, `service`, `capability`.

## Examples

A real-mode billable call bound to station `bgm` of run `run1` (one JSON object per line in the file, shown
formatted):

```json
{ "flx": 1, "kind": "flx.event", "id": "01MAA93AS1CZBXE4NJHCG210ZF", "t": "2026-12-20T17:48:24.225Z",
  "factory": "pawfall", "run": "run1", "line": "audio", "station": "bgm",
  "actor": { "kind": "service", "id": "gateway" },
  "type": "gw:approval.granted", "msg": "game-pipeline.run approved",
  "refs": ["gw:cap.game-pipeline.run"],
  "data": { "correlationId": "01MAA93AR80Z0N0EW4ZBVQJPCG", "service": "game-pipeline", "capability": "run", "mode": "real" } }

{ "...": "same envelope fields", "type": "gw:job.dispatched", "state": "running", "msg": "game-pipeline.run started",
  "data": { "correlationId": "01MAA93AR80Z0N0EW4ZBVQJPCG", "mode": "real", "risk": "net", "via": "direct" } }

{ "...": "same envelope fields", "type": "gw:job.completed", "state": "succeeded", "msg": "game-pipeline.run ok",
  "data": { "correlationId": "01MAA93AR80Z0N0EW4ZBVQJPCG", "ok": true, "exit": 0,
            "native": { "dialect": "gp", "exit": 0 }, "durationMs": 25 } }

{ "...": "same envelope fields", "type": "flx:station.state", "state": "succeeded",
  "data": { "states": [ { "station": "a", "native": "BUILT",  "state": "succeeded" },
                        { "station": "b", "native": "CACHED", "state": "cached" } ] } }

{ "...": "same envelope fields", "type": "flx:cost.incurred", "msg": "game-pipeline.run reported $0.75",
  "cost": { "usd": 0.75 }, "data": { "source": "reported", "mode": "real" } }
```

A denial (nothing ran, so there is no dispatched/completed pair):

```json
{ "flx": 1, "kind": "flx.event", "id": "01MAA93B1K...", "t": "2026-12-20T17:49:02.011Z", "factory": "pawfall",
  "actor": { "kind": "service", "id": "gateway" }, "type": "gw:budget.exceeded",
  "msg": "estimated $3.2 exceeds the run budget remaining ($1.5)", "refs": ["gw:cap.audio-build.build"],
  "data": { "code": "BUDGET_EXCEEDED", "correlationId": "01MAA93B1H...",
            "checks": [ { "id": "budget-run", "ok": false, "code": "BUDGET_EXCEEDED" } ] } }
```

## Correlation

* `correlationId` (a ULID) is created per call, put on every event of that call, returned in the result
  (`data.call.correlationId`) and exported to the child as `GW_CORRELATION_ID`, so a subsystem's own log lines can
  be tied back to the gateway call.
* `run` groups the calls of one orchestrated run (`GW_RUN`); `station` and `line` tie events to the factory graph.
* `GW_DEPTH` marks nested calls; the depth is included in denials.

## What visualizers and registers get for free

* **Visualizer (lines):** the events are ordinary `flx.event`s, so station state, progress and cost totals show up
  without a gateway-specific adapter. `data.states[]` gives per-stage colours for a game-pipeline or audio-build run.
* **Foreman:** denied calls, budget breaches and retries are the raw material for pitfall and learning records.
* **Tracker:** the gateway's `flx:station.state` events can be bridged to `.tracker/events/*.jsonl` lines by the
  lines adapter (`start/progress` map to `running`, `done` to `succeeded`).

## Mapping to other telemetry standards

Not emitted today; the mapping is defined so a later exporter (P4) is mechanical.

| FLX event field | CloudEvents 1.0 | OpenTelemetry |
|---|---|---|
| `id` | `id` | log record `event.id` / span event attribute |
| `t` | `time` | `Timestamp` |
| `type` (`gw:job.dispatched`) | `type` (`org.gamefactory.gw.job.dispatched`) | event name |
| `factory` | `source` (`/factory/<id>`) | resource attribute `service.namespace` |
| `actor.id` | | `service.name` |
| `correlationId` | `correlationid` extension | `trace_id` (derived) or attribute `gw.correlation_id` |
| `gw:job.dispatched` + `gw:job.completed` pair | | one **span** `gw.call <svc>.<cap>`, `status` from `ok`, duration from timestamps |
| `run` | `subject` | parent span (`gw.run`) |
| `cost.usd` | `data.cost.usd` | metric counter `gw.cost.usd` with attributes service, capability, mode |
| `data.durationMs` | | histogram `gw.call.duration` |
| `data.code` | | attribute `error.type` |

The correlation id is a ULID (128 bit), which maps directly onto a 16-byte trace id.

## Retention and size

Events are small (about 400 bytes). The log is rotated by the operator; budgets for the **day** scope read the
whole file, so a retention job must not delete the current UTC day's events. A future `gw events compact` (P4) will
write daily summaries.
