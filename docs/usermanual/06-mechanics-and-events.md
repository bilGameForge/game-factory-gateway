# 6. Mechanics and events

[Root README](../../README.md) · [Manual index](README.md) · prev: [5](05-planning-factories.md) · next: [7. Troubleshooting and FAQ](07-troubleshooting-and-faq.md)

## Routing by game mechanic

Capabilities declare the game-mechanics concepts they implement (`implements: ["gm:action.defense.parry"]`). The
concepts come from the `gm` vocabulary of FLX, vendored into `vendor/flx/vocab/`.

```sh
gw mechanics parry
```

![Mechanics routing](../diagrams/flow/08_mechanics_routing.svg)

You may give a CURIE (`gm:action.defense.parry`), a short name (`parry`), an alias (`deflect`) or a label.

| Input | Result |
|---|---|
| unique match | providers: `game-factory.combat3d.validate` and `.simulate` (both `read`, `available`) |
| parent concept (`action.defense`) | providers of every narrower concept, each with `via` |
| known concept nobody implements | `NOT_FOUND` (exit 3) with narrower and tagged concepts, a coverage gap report |
| ambiguous name | `AMBIGUOUS_CONCEPT` (exit 4) with candidates |
| malformed text | `BAD_INPUT` (exit 2) |
| no argument | the whole concept index |

It is a **lookup, not a call**: validating and simulating have different meaning and risk, so you pick and then use `gw call`.
`gw services --gm parry` filters the service list the same way. Capabilities marked `proposed` (for example the planned
`mechanics.catalog`) show as not yet available.

## FLX events

Each call appends FLX events to `.flx/events/gateway.jsonl` (one writer, append-only):

| Type | When |
|---|---|
| `gw:job.dispatched` | before the child is spawned |
| `gw:job.completed` | after it finished and was normalised (`data.ok`, `exit`, `native`, `durationMs`) |
| `gw:approval.requested` / `gw:approval.granted` | denied for approval / approved call |
| `gw:budget.exceeded` | denied for budget (`data.checks` has scope and amounts) |
| `gw:policy.denied` | any other denial |
| `flx:station.state` | when you pass `--station ID`; carries per-stage native and canonical states |
| `flx:cost.incurred` | a billable call finished (`cost.usd`; `data.source` is `reported` or `reserved`) |

Every event has `correlationId`, `service`, `capability` and refs like `gw:cap.game-pipeline.plan`. The same
correlation id is exported to the child as `GW_CORRELATION_ID`. Because they are ordinary `flx.event`s, the FLX
visualizer and the foreman can read them without a gateway-specific adapter. Events are validated before writing;
a disk error never fails the call. Details: [SPEC/06](../../SPEC/06-observability.md).

Disable with `--no-events` or `GW_EVENTS=off`; relocate with `--flx-dir`.
