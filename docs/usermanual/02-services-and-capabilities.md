# 2. Services and capabilities

[Root README](../../README.md) · [Manual index](README.md) · prev: [1](01-getting-started.md) · next: [3. Calling and results](03-calling-and-results.md)

## The registry

Each service is one JSON file, `services/<id>.service.json`, validated against `schemas/service.v1.json`. Four ship with the gateway:

| Service | Dialect | Capabilities | What it is |
|---|---|---|---|
| `game-factory` | `gf` | 25 | capability registry: project/library/guide, 17 gameplay primitives tagged with `gm:` concepts |
| `game-pipeline` | `gp` | 5 | manifest-driven, content-addressed asset builds (`plan`, `run`, ...) |
| `audio-build` | `ab` | 7 | multi-provider audio toolkit (manifest builds) |
| `ai-audio` | `aa` | 3 | Lyria music/stems for Godot 4 |

```sh
gw services
gw describe audio-build          # service detail
gw describe game-pipeline.run    # one capability
```

`describe` shows the summary, **risk** (`read`, `write`, `exec`, `net`), supported **modes**, whether **approval** is
needed, the **cost** model, the JSON `inputSchema` and the argv template. For `game-pipeline.run`: risk `exec` in
`fake`/`offline`, `net` in `real`, approval `real`, billable in `real`, estimator `game-pipeline.plan`.

## How a service is found

Each descriptor lists command candidates, tried in order: the override variable (for example `GAME_PIPELINE_CMD`), a
sibling checkout (`../game-pipeline`), then the command on `PATH`. `gw health` shows which one won:

```
"service": "game-pipeline", "status": "up", "source": "candidate:sibling"
```

Override example: `GAME_PIPELINE_CMD='["uv","run","game-pipeline"]'`. A bad override is reported as `"status": "down"`,
`"reason": "spawn ENOENT"`.

## Names you can call

* **Direct:** `game-pipeline.plan`. The text before the first dot is the service, the rest the capability (which may contain dots, as in `game-factory.combat3d.validate`).
* **Logical:** `audio.build`, `pipeline.run`: any capability whose `logical` list contains the name. With several providers, the policy `routes` entry decides, then `priority`; otherwise `AMBIGUOUS_ROUTE` (exit 4).

## Trust levels

| Level | Where from | Loaded |
|---|---|---|
| builtin | `services/` in this repo | always |
| user | `$GW_SERVICES_DIR` | always |
| project | `.gw/services/` in the current project | only with `--trust-project` or `GW_TRUST_PROJECT_DESCRIPTORS=1` |

A descriptor is a command definition, so a descriptor from a cloned repository is ignored by default and reported as skipped.
A project descriptor cannot replace a builtin id.

## Adding a service

See the recipe in [how-to.md](../how-to.md#add-a-service) and the format in [SPEC/02](../../SPEC/02-service-registry.md).
Adding a service is only data unless the service has a new output convention, in which case you add a dialect.
