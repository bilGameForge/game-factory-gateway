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

## `gw run` (planned)

Executing the waves (scheduler, retries that never double-bill, budgets re-checked before each dispatch, run lock,
resume, cancel) is **specified but not built**: [SPEC/05](../../SPEC/05-orchestration.md), roadmap phase P2. Until then,
use `gw plan` to see the order and verdicts and run the stations yourself with `gw call`. Each subsystem still runs its own
DAG internally (game-pipeline does).
