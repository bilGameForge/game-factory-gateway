# docs

Operator notes. The specification lives in [`../SPEC/`](../SPEC/README.md).

## First run

```sh
npm run verify
node bin/gw services
node bin/gw health          # which subsystems can be reached, and how they were found
node bin/gw mechanics parry # which capability implements the parry mechanic
```

## A typical policy file (`gw.policy.json` in the project root)

```json
{
  "gw": 1,
  "roots": ["."],
  "budgets": { "perCallUsd": 1, "perRunUsd": 5, "perDayUsd": 20 },
  "approval": { "capabilities": ["game-pipeline.run"] },
  "routes": { "audio.build": ["audio-build"] }
}
```

Without a policy file the defaults apply: mode `fake`, approval for `real` and `net`, no budgets (billable calls
still need `--max-cost`), paths confined to the current directory.

## Where things are written

| Path | What |
|---|---|
| `.flx/events/gateway.jsonl` | one FLX event per line; budgets are computed from the cost events in it |

Pass `--no-events` (or `GW_EVENTS=off`) to write nothing, `--flx-dir DIR` to write elsewhere.

## Adding a subsystem

Copy `services/ai-audio.service.json`, change the id, command candidates, capabilities and dialect, save it as
`<id>.service.json` in `$GW_SERVICES_DIR` (or `services/` to contribute it), then `gw describe <id>`.
Details: [SPEC/02-service-registry.md](../SPEC/02-service-registry.md).

## Refreshing the vendored FLX copy

```sh
node scripts/sync-flx.mjs        # copies from ../game-factory-lines, rewrites vendor/flx/MANIFEST.json
npm run verify
```
