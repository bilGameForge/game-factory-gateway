# Getting started

Back to the [root README](../README.md) · [docs index](README.md) · next: [user manual](usermanual/README.md)

## Prerequisites

| Need | Check | Notes |
|---|---|---|
| Node.js 20 or newer | `node --version` (prints `v20.x` or higher) | the gateway has zero runtime dependencies |
| git | `git --version` | to clone |
| Sibling checkouts (optional) | `ls ..` | `game-factory`, `game-pipeline`, `audio-build-subsys`, `ai-audio-pipeline` next to this repo make `gw health` report `up`; without them everything except real calls still works |
| Python + `uv` (optional) | `uv --version` | only the Python subsystems need it |

Tests need no network, no Python and no money.

## Install

```sh
git clone https://github.com/bilGameForge/game-factory-gateway
cd game-factory-gateway
```

There is nothing to `npm install`. Optionally put `gw` on your `PATH`: `npm link`. The examples below use `node bin/gw`.

## Verify

```sh
npm run verify
```

Expected (trimmed): the static check line, then the node test runner, all green.

```
check: ok (41 modules, 4 descriptors, 101 test ids, vendor synced (23 files, source compared))
...
ℹ tests 143
ℹ pass 143
ℹ fail 0
```

`npm run verify` also compares `vendor/flx/` with `../game-factory-lines` when that checkout exists. If it fails
because lines changed, run `node scripts/sync-flx.mjs` and verify again.

## First run

```sh
node bin/gw services
```

Prints `OK`, then a JSON block listing `ai-audio`, `audio-build`, `game-factory` (25 capabilities) and `game-pipeline`,
and a `next:` hint. Add `--json` for the raw `{ok,data,error,next}` envelope.

```sh
node bin/gw mechanics parry
```

Names the capabilities that implement `gm:action.defense.parry`:
`game-factory.combat3d.validate` and `game-factory.combat3d.simulate`.

```sh
node bin/gw health
```

Runs each service's health check. With sibling checkouts you see `"status": "up"` and where each command was found
(`"source": "candidate:sibling"`). A missing sibling shows `"status": "down"`, the command exits 1 with `SERVICE_DOWN` and the hint `set the command override for <service>` (see `GAME_PIPELINE_CMD` and friends).

## A first real call

Run from inside a project directory (policy confines path inputs to the current directory):

```sh
cd ../game-pipeline/examples/canyon
node ../../../game-factory-gateway/bin/gw call game-pipeline.plan --input '{"manifest":"pipeline.yaml"}' --no-events
```

You get `OK` and the stage list from game-pipeline, normalised. Drop `--no-events` and the call appends
`gw:job.dispatched` and `gw:job.completed` to `./.flx/events/gateway.jsonl`.

## Next steps

* [User manual](usermanual/README.md) for the guided tour.
* [how-to.md](how-to.md) for recipes: a budgeted real call, a factory plan, adding a service.
* [running.md](running.md) for every flag.
* `gw run <factory.json>` executes a factory graph; see [chapter 5](usermanual/05-planning-factories.md#gw-run).
