# 5. Planning factories

[Root README](../../README.md) · [Manual index](README.md) · prev: [4](04-safety-policy-and-budgets.md) · next: [6. Mechanics and events](06-mechanics-and-events.md)

## The input

A factory graph is an FLX `flx.factory` document: **lines**, **stations** and **edges**. A station can bind a gateway capability with
`machine: {service, capability}` and `params`. A station without a `machine` is manual: scheduled around, never run. A
complete example is [pawfall.factory.json](../examples/pawfall.factory.json).

## `gw plan`

```sh
gw plan pawfall.factory.json [--mode M] [--max-cost USD] [--approve ...]
```

`plan` reads the graph, validates it, and reports; it **executes nothing and writes nothing**.

![Plan waves](../diagrams/flow/07_plan_waves.svg)

* `order` and `waves`: Kahn's algorithm, ids sorted within a wave. Stations in a wave are independent.
* **Every edge type means `from` runs before `to`** (`flx:dataflow`, `flx:feeds`, `flx:dependsOn`, ...). For `flx:dependsOn` the target waits for the source's `done`.
* Ports (`station.port`) reduce to stations.
* Per station: resolved `service.capability` and how (`via`), `wave`, `risk`, `mode`, `billable`, `approvalRequired`, `estimatedUsd` and a **verdict** (allowed, or a policy code).
* `totals`: stations, runnable, denied, estimated USD, billable stations with no estimate.
* `next` lists `fix <station>: <CODE>` for each denied station.

Errors: a cycle is `CYCLE` (exit 2, names the stations), an unknown station or edge type, a duplicate id or a non-factory document is `BAD_INPUT` (exit 2).

Real result for the example (default mode): five stations in four waves; `bgm_build` is denied with `MODE_UNSUPPORTED`
because `audio-build.build` supports only `real`; `playtest` is manual.

## Reading verdicts

| Verdict code | Meaning | Fix |
|---|---|---|
| `APPROVAL_REQUIRED` | station needs an approval | pass `--approve svc.cap` |
| `BUDGET_REQUIRED` / `BUDGET_EXCEEDED` | billable without a cap, or estimate over budget | `--max-cost`, raise budgets |
| `PATH_DENIED` | a `params` path leaves the project | fix the graph |
| `MODE_UNSUPPORTED` | capability does not support the plan's mode | change `--mode` or the station |
| `UNKNOWN_SERVICE` / `UNKNOWN_CAPABILITY` | machine does not exist | fix `machine` or register the service |
| `BAD_INPUT` | `params` fail the input schema | fix `params` |

## `gw run`

```sh
gw run pawfall.factory.json [--mode M] [--max-cost USD] [--approve ...] [--concurrency N] [--keep-going] [--dry-run]
                            [--resume <run-id>] [--idempotency-key K] [--timeout-ms N]
gw cancel <run-id>
```

`run` validates the graph like `plan`, then dispatches each station through the same pipeline as `gw call` (policy,
redaction, cost accounting, events), at most `--concurrency` at a time (default 2; a descriptor can also cap one service
with `defaults.maxConcurrent`). A station starts only when every station it depends on is `succeeded` or `cached`.
Each subsystem still runs its own DAG internally (game-pipeline does); the gateway sees one station per call.

A real run of a three-station fake factory (`plan` -> `build` -> `verify`, all `fake.echo`), abridged:

```
$ gw run factory.json --json
gw: run run-01maavrqw26tn871m393azx8z5 started (cancel with: gw cancel run-01maavrqw26tn871m393azx8z5)
{ "ok": true, "data": { "run": "run-01maavrqw26tn871m393azx8z5", "factory": "smoke", "state": "succeeded",
    "stations": [ { "id": "plan", "state": "succeeded", "attempts": 1, "costUsd": 0 }, ... ],
    "totals": { "stations": 3, "succeeded": 3 }, "costUsd": 0 }, "error": null, "next": [] }
```

* **Refuse or block.** If a station is denied by policy (`gw plan` shows which), the run refuses to start with that
  code. `--keep-going` blocks the denied stations and everything downstream of them and runs the rest; the run then
  exits 1.
* **`--dry-run`** returns exactly what `gw plan` returns (plus `dryRun: true`) and runs nothing, writes no events.
* **Failures** block the transitive dependants (state `blocked`, `data.blockedBy` names the failed station); independent
  branches keep running. The result is `RUN_FAILED` (exit 1) with the same object in `error.details`.
* **Retries.** A failure is retried (up to 2 extra attempts, `retry.max` on a station or the factory) only if it is
  transient **and** either the capability is `idempotent` or the call cannot have billed. The wait is exponential with
  full jitter (base 2 s, cap 60 s). Every attempt is its own `gw:job.dispatched` / `gw:job.completed` pair with `data.attempt`.
* **Identical stations run once.** Two stations with the same service, capability, mode and params share one call; the
  second reports `replayed: true` and costs nothing. `--idempotency-key K` names the whole request: the same key with a
  different factory, mode or cap is `IDEMPOTENCY_CONFLICT` (exit 4), the same request returns the finished run.
* **Cached** work (a game-pipeline stage `CACHED`, an audio-build `skip`) makes the station `cached`, at no cost.
* **Budgets** are re-checked before every dispatch from the event log. When the remaining budget cannot cover a station
  it is `skipped` (`reason: budget`), a `gw:budget.exceeded` event is written, dependants are `blocked` and the run
  exits 1 with `BUDGET_EXCEEDED` naming the first starved station. With a budget configured, billable stations run one at a time.
* **Cancel.** Ctrl-C (or `gw cancel <run-id>` from another terminal) stops dispatching, terminates the running children
  (SIGTERM to the process group, SIGKILL after 2 s), marks the running stations `cancelled`, leaves queued ones `queued`
  and exits 1 with `CANCELLED` and `mayBill: true`: a provider call may have completed, check before re-running.
* **Resume.** `gw run factory.json --resume <run-id>` reads the event log, treats a station left `running` by a dead
  process as `failed` (`reason: orphaned`), skips `succeeded` and `cached` stations and re-runs the rest under the same
  run id with the next attempt number; money already spent in that run still counts against its budget.
* **One run per factory.** A lock file `.flx/run-<factory>.lock` makes a second `gw run` on the same factory `LOCKED`
  (exit 4). A lock left by a crashed run is detected (the process is gone) and taken over. Add `.flx/*.lock` to your `.gitignore`.

Every station state change is an `flx:station.state` event following the canonical FLX transitions, so the lines
dashboard shows the run live; `GET /v1/runs/{id}` (with `gw serve`) reports the same state from the log.
