<p align="center"><img src="docs/assets/logo.svg" alt="game-factory-gateway: mesh router hub with six spokes" width="900"></p>

# game-factory-gateway

> **Bootstrap first.** Before using Game Factory tools in any game, read the [Game Factory Handbook](https://github.com/bilGameForge/game-factory-handbook#readme) and its [agent instructions](https://github.com/bilGameForge/game-factory-handbook/blob/main/AGENTS.md). Use its catalog to select tools, then follow the local setup instructions.

The **pipeline manager** for the game factory: an API gateway (and a very small, local service mesh) in front of
the factory's subsystems: [game-factory](https://github.com/bilGameForge/game-factory),
[game-pipeline](https://github.com/bilGameForge/game-pipeline), audio-build-subsys and ai-audio-pipeline.

Each subsystem keeps its own CLI. `gw` gives them one registry, one result envelope, one set of exit codes, one
policy engine (risk classes, approvals, cost caps and budgets, path confinement, secret handling) and one event
stream ([FLX](https://github.com/bilGameForge/game-factory-lines) `flx.event` JSONL).

```
$ gw services
$ gw describe game-pipeline.run
$ gw call game-pipeline.plan --input '{"manifest":"pipeline/manifest.yaml"}'
$ gw call game-pipeline.run  --input '{"manifest":"pipeline/manifest.yaml"}' --mode real --max-cost 2 --approve game-pipeline.run
$ gw mechanics parry            # which service/capability implements gm:action.defense.parry?
$ gw plan .flx/factory.json     # order, waves, policy verdicts, estimated cost; runs nothing
```

Zero runtime dependencies, Node >= 20 (ESM).

![Mesh view: the gateway hub in front of four services](docs/diagrams/system/02_mesh_view.svg)

## Status

**P0 is built:** descriptor registry, dialect adapters (`gf`, `gp`, `ab`, `aa`, `bare`), policy engine, single calls,
health checks, `gw plan`, FLX event emission, routing by gameplay concept. The local HTTP surface (`gw serve`, with generated OpenAPI) and MCP over stdio (`gw mcp`) are built.
`gw run` / `gw cancel` (orchestration: concurrency, retries, idempotency, budgets, resume, run lock) and `/v1/runs` are built.
`gw sync-capabilities <svc>` diffs a descriptor against the subsystem's own capability listing (report only unless
`--write`). Hostile-input fuzz tests are in (GW-SEC-002). Still open: non-CLI service kinds. See [SPEC/11-roadmap.md](SPEC/11-roadmap.md).

## Getting Started

```sh
git clone https://github.com/bilGameForge/game-factory-gateway && cd game-factory-gateway
npm run verify                 # static checks + node --test (no network, no Python, no money)
npm run verify:live            # also run the real sibling CLIs in free modes; skips those not checked out
node bin/gw services           # or: npm link   to get `gw` on your PATH
```

The starter descriptors find sibling checkouts as `../game-pipeline`, `../game-factory`, ... or take an override:

| Service | Override variable |
|---|---|
| game-factory | `GAME_FACTORY_CMD` |
| game-pipeline | `GAME_PIPELINE_CMD` |
| audio-build | `AUDIO_BUILD_CMD` |
| ai-audio | `AI_AUDIO_CMD` |

An override is a JSON array (`'["uv","run","game-pipeline"]'`) or plain words. `gw health` tells you which services
are reachable and how each was found.

## The contract

Every command takes `--json` and prints `{ "ok", "data", "error": {code, message, details?} | null, "next": [] }`.
Exit codes: **0** ok, **1** failed, **2** usage or bad input, **3** not found, **4** conflict. A subsystem's native
exit code and error code are always kept in `error.details.native`.

## Safety defaults

* Mode defaults to **`fake`**. `real` needs `--approve <svc.cap>` and `--max-cost <usd>`.
* Commands are argv arrays; there is no shell. Values that look like options are rejected.
* Path inputs are confined to the project (symlink-aware); the child sees a scrubbed environment; keys are passed
  only in `real` mode and redacted from everything that comes back.
* Descriptors found in a game repo (`.gw/services/`) are ignored unless you pass `--trust-project`, and a repo's `gw.policy.json` may only tighten the defaults.

## Layout

```
bin/gw                  entry point
src/                    registry, concepts, policy, argv, run, dialects/, gateway, plan, flx-emit, cli
services/               starter service descriptors (gw/1)
schemas/                service.v1.json, policy.v1.json
vendor/flx/             pinned copy of game-factory-lines' FLX schemas, vocab and validator (scripts/sync-flx.mjs)
SPEC/                   the specification, start at SPEC/README.md
test/                   node --test suites, fake service, dialect fixtures
scripts/                check.mjs (static checks), sync-flx.mjs
docs/                   user and system documentation, diagrams (as code), brand assets
tools/brand/            brand kit generator (node tools/brand/gen.mjs)
```

Step by step, with expected output: [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md).

## Documentation

| Read | For |
|---|---|
| [docs/README.md](docs/README.md) | index and reading order |
| [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md) | prerequisites, install, verify, first run |
| [docs/purpose.md](docs/purpose.md) | problem, tenets, non-goals, trust boundaries |
| [docs/architecture.md](docs/architecture.md) | layers, components, data formats, decisions, all system diagrams |
| [docs/running.md](docs/running.md) | every command and flag, env vars, config files, exit codes, envelope |
| [docs/how-to.md](docs/how-to.md) | copy-pasteable recipes with real output |
| [docs/usermanual/](docs/usermanual/README.md) | seven-chapter user manual |
| [docs/diagrams/](docs/diagrams/README.md) | gallery of every figure (diagrams as code) |
| [SPEC/README.md](SPEC/README.md) | the full specification |

Part of the game-factory family: handbook [game-factory-handbook](https://github.com/bilGameForge/game-factory-handbook),
siblings [game-factory](https://github.com/bilGameForge/game-factory), [game-factory-lines](https://github.com/bilGameForge/game-factory-lines),
[game-factory-foreman](https://github.com/bilGameForge/game-factory-foreman).

## License

Apache-2.0. Copyright 2026 Bill Sommers.

## Check a game design

With the sibling game-factory checkout available, run the read-only plan validator on the sample. Inspect `data.result.valid` as well as the outer call result. A successful call can return design errors.

```sh
bin/gw call game-factory.design.validate --input "$(jq -c '{plan:.}' ../game-factory/examples/console/design/project.json)" --no-events --json
```

For large plans use the factory's file-based `bin/gf design validate --project GAME`. Gateway CLI arguments have a 32 KiB limit.
