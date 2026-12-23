# How-to recipes

Back to the [root README](../README.md) · [docs index](README.md) · reference: [running.md](running.md)

Outputs below are real, trimmed. `gw` means `node bin/gw` (or the `npm link` command). Run calls from inside the
project directory whose files you touch: path inputs are confined to the current directory.

## Check what is installed and reachable

```sh
gw services --json | grep '"id"'
gw health
```

```
        "id": "ai-audio",
        "id": "audio-build",
        "id": "game-factory",
        "id": "game-pipeline",
```

`gw health` prints one entry per service: `"status": "up"`, the latency, and `"source"` (`candidate:sibling`, `candidate:path`
or `env:<SERVICE>_CMD`). If a service is down the exit code is 1 (`SERVICE_DOWN`) with the hint `set the command override for <service>`.

## Describe a capability before calling it

```sh
gw describe game-pipeline.plan
```

Shows summary, `risk` (`read`), `approval` (`never`), `modes`, the `inputSchema` and the argv template. Use it to find
required input fields.

## Call a read-only capability and keep the event trail

```sh
cd path/to/a/game-pipeline/project
gw call game-pipeline.plan --input '{"manifest":"pipeline.yaml"}' --factory demo
```

Output starts with `OK`, then `result` (the stages, normalised) and `call` (`mode: "fake"`, `native: {dialect: "gp", exit: 0}`, `correlationId`).
Two events are appended to `.flx/events/gateway.jsonl`:

```json
{"flx":1,"kind":"flx.event","id":"01MAA9M4TQ1D2RJ42ZS7TRB88E","t":"2026-12-20T17:57:35.191Z","factory":"demo","actor":{"kind":"service","id":"gateway"},"type":"gw:job.dispatched","msg":"game-pipeline.plan started","refs":["gw:cap.game-pipeline.plan"],"data":{"correlationId":"01MAA9M4TP60Y6XS1HN1FS4HEA","service":"game-pipeline","capability":"plan","mode":"fake","risk":"read","via":"direct"}}
{"flx":1,"kind":"flx.event","id":"01MAA9M4YTNBG8XZ88M48VFHS8","t":"2026-12-20T17:57:35.322Z","factory":"demo","actor":{"kind":"service","id":"gateway"},"type":"gw:job.completed","msg":"game-pipeline.plan ok","refs":["gw:cap.game-pipeline.plan"],"data":{"correlationId":"01MAA9M4TP60Y6XS1HN1FS4HEA","service":"game-pipeline","capability":"plan","ok":true,"exit":0,"native":{"dialect":"gp","exit":0},"durationMs":116}}
```

Use `--no-events` (or `GW_EVENTS=off`) to write nothing, `--flx-dir DIR` to write elsewhere.

## See why a paid call is refused

```sh
gw call game-pipeline.run --input '{"manifest":"pipeline.yaml"}' --mode real
```

```
FAILED APPROVAL_REQUIRED: game-pipeline.run needs approval (mode real, risk net)
  ... failedChecks: approval (APPROVAL_REQUIRED), cost-cap (BUDGET_REQUIRED: pass --max-cost <usd> or set budgets.perCallUsd)
next: add --approve game-pipeline.run | add --max-cost <usd>
```

Exit 1; nothing ran. To allow it, add exactly what the denial asks for. This **does spend money** when provider keys are set:

```sh
gw call game-pipeline.run --input '{"manifest":"pipeline.yaml"}' --mode real --approve game-pipeline.run --max-cost 2
```

The gateway first runs the free `game-pipeline.plan` as an estimator and refuses with `BUDGET_EXCEEDED` if the
estimate is over the cap or the remaining run/factory/day budget; the same cap is passed to the subsystem
(`nativeCapInput`). Approvals can also come from `GW_APPROVE=game-pipeline.run`.

## Set budgets and approvals for a project

Create `gw.policy.json` in the project root (picked up automatically, or pass `--policy FILE`). Found automatically, it may only tighten the defaults; settings that widen them (for example `roots` outside the project or `budgets.perCallUsd`) apply only with `--trust-project` or when you name the file with `--policy` / `GW_POLICY`:

```json
{
  "gw": 1,
  "roots": ["."],
  "budgets": { "perCallUsd": 1, "perRunUsd": 5, "perDayUsd": 20 },
  "approval": { "capabilities": ["game-pipeline.run"] },
  "routes": { "audio.build": ["audio-build"] }
}
```

Run, factory and day spend is recomputed from `.flx/events/gateway.jsonl` on each call, so keep that file. Day
boundaries are UTC. Do not delete it mid-day: that resets the budget (accepted risk T-15).

## Watch the path guard work

```sh
gw call game-pipeline.plan --input '{"manifest":"../../../../../etc/passwd"}'
```

```
FAILED PATH_DENIED: manifest "../../../../../etc/passwd" is outside the allowed roots
```

Exit 2. Symlinks inside the project cannot point out of it either.

## Find which capability implements a mechanic

```sh
gw mechanics parry
gw mechanics action.defense     # parent concept: block, parry, dodge, armor, evade ...
gw services --gm parry          # only services with such a capability
gw mechanics                    # the whole index
```

```
OK
{
  "concept": "gm:action.defense.parry",
  "label": "Parry",
  "providers": [
    { "service": "game-factory", "capability": "combat3d.validate", "availability": "available", "risk": "read" },
    { "service": "game-factory", "capability": "combat3d.simulate", "availability": "available", "risk": "read" }
  ]
}
next: gw describe game-factory.combat3d.validate | gw describe game-factory.combat3d.simulate
```

A concept nobody implements, or a typo, is exit 3 (`NOT_FOUND`) and lists the tagged concepts (a coverage report).
An alias matching several concepts is exit 4 (`AMBIGUOUS_CONCEPT`).

## Plan a factory graph

Use the example in [examples/pawfall.factory.json](examples/pawfall.factory.json) (five stations, four edges). From a
directory that contains the manifests it names:

```sh
gw plan path/to/pawfall.factory.json
```

```
OK
{ "factory": "pawfall",
  "order": ["bgm_plan", "sfx_plan", "bgm_build", "art_run", "playtest"],
  "waves": [["bgm_plan", "sfx_plan"], ["bgm_build"], ["art_run"], ["playtest"]],
  ... per station: resolved, via, wave, risk, mode, billable, approvalRequired, verdict ...
  "totals": { "stations": 5, "runnable": 3, "denied": 1, "estimatedUsd": 0, "unestimated": 0 } }
next: fix bgm_build: MODE_UNSUPPORTED
```

`bgm_build` is `audio-build.build`, which only supports mode `real`, so in the default `fake` plan it is denied
(`MODE_UNSUPPORTED`). `playtest` has no `machine`, so it is scheduled around but never run (`runnable: false`). The mode
applies to every station in one plan; with `--mode real --max-cost 5` the two `plan` stations become `MODE_UNSUPPORTED`
instead (they are read-only, mode `n/a`), and the build and run stations need `--approve audio-build.build --approve game-pipeline.run`.
`gw plan` executes nothing and writes nothing. A cycle is `CYCLE` (exit 2); an unknown station or edge type is `BAD_INPUT`.

## Add a service

Save as `hello.service.json` in a directory and point `GW_SERVICES_DIR` at it. File name equals the `id`.

```json
{
  "gw": 1, "id": "hello", "title": "hello: a toy service", "version": "0.1.0",
  "kind": "cli", "prefix": "hl", "dialect": "bare",
  "command": { "candidates": [ { "label": "path", "argv": ["echo"] } ] },
  "health": { "argv": ["ok"], "expectExit": 0 },
  "capabilities": [
    { "name": "say", "summary": "Echo a word.", "risk": "read", "idempotent": true,
      "inputSchema": { "type": "object", "additionalProperties": false, "required": ["word"],
                       "properties": { "word": { "type": "string", "maxLength": 40 } } },
      "argv": [ { "pos": "word" } ] }
  ]
}
```

```sh
GW_SERVICES_DIR=./my-services gw call hello.say --input '{"word":"hi"}' --no-events
GW_SERVICES_DIR=./my-services gw call hello.say --input '{"word":"--evil"}' --no-events
```

```
OK   { "result": { "text": "hi" }, "call": { "service": "hello", "capability": "say", "native": { "dialect": "bare", "exit": 0 } } }

FAILED BAD_INPUT: word: value may not start with "-" (option injection guard)       (exit 2)
```

For a real subsystem copy `services/ai-audio.service.json`, pick or write the dialect, give billable capabilities
`cost` and `modes`, and tag gameplay capabilities with `implements: ["gm:..."]`. Rules: [SPEC/02](../SPEC/02-service-registry.md).

## Run the live contract tests

`npm run verify:live` runs `test-live/` (GW-INT-002..005): the real game-pipeline, audio-build, ai-audio and
game-factory CLIs, called through the gateway in free modes. Each service is found the same way `gw` finds it
(`<SERVICE>_CMD`, then a sibling checkout, then `PATH`); a service that is not found is skipped with the reason, so
the script exits 0 on a machine with no siblings. The children get a scratch `HOME` and no provider keys: billable
paths either use a free provider or fail on the missing credential, which is what the tests expect.

```sh
npm run verify:live
GAME_PIPELINE_CMD='["uv","run","--project","/path/to/game-pipeline","game-pipeline"]' npm run verify:live
```

Fixtures come from the siblings (game-pipeline `examples/canyon`, game-factory `spec/v4/examples`); uv projects reuse
your uv cache.

## Refresh the vendored FLX copy

```sh
node scripts/sync-flx.mjs --check     # drift check; exit 0 when in sync
node scripts/sync-flx.mjs             # re-vendor from ../game-factory-lines, rewrite vendor/flx/MANIFEST.json
npm run verify
```

```
sync-flx: ok {"synced":true,"sourceChecked":true,"files":23,"version":"0.1.0"}
```

Never edit `vendor/flx/` by hand; fix it in game-factory-lines and re-sync.

## Regenerate figures and brand assets

```sh
export DIAGRAMS_AS_CODE=/path/to/diagrams-as-code     # a checkout of bsommers/diagrams-as-code
docs/diagrams/render.sh               # all figures (SVG + PNG)
docs/diagrams/render.sh --lint        # must report 0 findings per figure
node tools/brand/gen.mjs              # logo, icon, social card, subsystem icons (PNG needs inkscape)
```
