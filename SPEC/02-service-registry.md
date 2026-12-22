# 02 Service registry

A **service** is one factory subsystem. It is described by one JSON file, `services/<id>.service.json`, validated
against [`schemas/service.v1.json`](../schemas/service.v1.json) (document marker `"gw": 1`). The file name must be
`<id>.service.json`. Status: **built** for `kind: "cli"`; `http`, `mcp` and `inproc` descriptors validate but cannot
be called yet (`UNSUPPORTED_KIND`, see [11](11-roadmap.md)).

## Where descriptors come from and how far they are trusted

| Trust | Location | Loaded when | May do |
|---|---|---|---|
| `builtin` | `services/` in this repository | always | everything a descriptor can |
| `user` | `$GW_SERVICES_DIR`, or `--services-dir` | always (operator controlled) | same |
| `project` | `<cwd>/.gw/services/` in a game repo | **only** with `--trust-project` or `GW_TRUST_PROJECT_DESCRIPTORS=1`; otherwise listed as `skipped` with a warning | same, once trusted |

A descriptor decides which program gets executed, so a descriptor in a cloned game repo is code. That is why
project descriptors are opt-in ([09](09-security.md) threat T-06). Duplicate ids are errors; the first loaded wins
and later ones are reported, so a project cannot shadow a builtin by accident.

## Service fields

| Field | Type | Req | Meaning |
|---|---|---|---|
| `gw` | `1` | yes | descriptor format version |
| `id` | `^[a-z][a-z0-9-]{0,63}$` | yes | service id; equals the file name stem |
| `title`, `description` | string | no | human text (max 200 / 2000) |
| `version` | semver | yes | descriptor version (not the subsystem's version) |
| `kind` | `cli` \| `http` \| `mcp` \| `inproc` | yes | transport. **Not** an FLX document `kind` ([12](12-decisions.md) ADR-005) |
| `prefix` | `^[a-z][a-z0-9_]{0,15}$` | no | the service's FLX vocabulary prefix (`gf`, `gp`, `ab`, `aa`) |
| `dialect` | `gf` \| `gp` \| `ab` \| `aa` \| `bare` | yes | which adapter normalises its output ([03](03-dialects-and-normalisation.md)) |
| `command` | object | `cli` | how to find the program, see below |
| `endpoint` | object | `http` | `baseUrl` (loopback only unless policy `allowRemoteHttp`), `path`, `method`, `tokenEnv` |
| `module` | object | `inproc` | `{path, export}` |
| `env.pass` | string[] | no | environment variable names the child may see (in addition to the base allowlist) |
| `env.secrets` | string[] | no | names that carry credentials, passed **only** in the modes listed in `secretsModes` |
| `env.secretsModes` | mode[] | no | default `["real"]`; secrets never reach a `fake` or `offline` call |
| `exitCodes` | map | no | per-service overrides of the dialect's exit/code table: key `exit:N` or `code:NATIVE_CODE`, value `{code, exit?, retryable?, mayBill?}` |
| `health` | object | no | `{argv, expectExit (default 0), timeoutMs}` appended to the resolved command for `gw health` |
| `defaults.timeoutMs` | int | no | default 600000 |
| `defaults.maxOutputBytes` | int | no | default 16 MiB; the child is killed beyond it (`OUTPUT_TRUNCATED`) |
| `priority` | 0..1000 | no | the higher value wins when a logical name has several providers and no `routes` entry decides (equal priorities are `AMBIGUOUS_ROUTE`) |
| `sync` | object | no | how `gw sync-capabilities` reads the subsystem's own listing, see [below](#keeping-descriptors-in-step-sync-capabilities) |
| `capabilities` | array | yes | see below |

### `command`

```json
"command": {
  "env": "GAME_PIPELINE_CMD",
  "candidates": [
    { "label": "sibling", "when": { "exists": "{root}/../game-pipeline/pyproject.toml" },
      "argv": ["uv", "run", "--quiet", "--project", "{root}/../game-pipeline", "game-pipeline"] },
    { "label": "path", "argv": ["game-pipeline"] }
  ]
}
```

Resolution order: (1) the environment variable named by `command.env`, as a JSON array or whitespace-separated
words; (2) the first candidate whose `when` holds (`exists`: a path relative to the gateway root; `onPath`: a
program found on `PATH`); (3) none, which is `SERVICE_NOT_FOUND` (exit 3) with a hint naming the override variable.
`{root}` is the gateway checkout, so `../<sibling>` finds a neighbouring repository. Descriptors never contain
absolute or home-directory paths (test GW-REG-011).

## Capability fields

| Field | Type | Req | Meaning |
|---|---|---|---|
| `name` | `^[a-z][a-z0-9_.-]{0,63}$` | yes | capability name; may contain dots (`combat3d.validate`), unique per service |
| `summary` | string | yes | one line, shown by `gw describe` and used as the MCP tool description |
| `risk` | `read`\|`write`\|`exec`\|`net` | yes | the game-factory risk class ([04](04-routing-and-policy.md)) |
| `riskByMode` | map mode to risk | no | escalation, e.g. `{"real": "net"}` for a call that is `exec` offline but reaches a provider when real |
| `modes` | mode[] | no | which of `fake`, `offline`, `real` the capability supports. Absent means "takes no mode"; passing `--mode` is then `MODE_UNSUPPORTED` |
| `approval` | `never`\|`real`\|`always` | no | `real`: approval needed in real mode; `always`: every call; `never`: never; absent: policy decides by mode/risk |
| `idempotent` | bool | no | safe to repeat with the same input (orchestrator may retry/replay) |
| `cache` | `none`\|`delegated` | no | `delegated`: the subsystem caches by content hash, the gateway never caches ([05](05-orchestration.md)) |
| `inputSchema` | JSON Schema subset | yes | validated before anything runs; `x-path: "dir"\|"file"` marks a field as a filesystem path to confine |
| `argv` | template[] | yes | how input becomes arguments, see below |
| `timeoutMs` | int | no | overrides the service default |
| `cost` | object | no | cost model, see below |
| `logical` | `ns.name`[] | no | logical names this capability serves (`audio.build`) |
| `implements` | CURIE[] | no | `gm:` concepts this capability implements, for routing by concept (below) |
| `availability` | `available`\|`proposed` | no | `proposed` capabilities are listed and searchable but calling one returns `UNSUPPORTED` (exit 2) |
| `tool` | string | no | override the MCP tool name |

### `inputSchema`

The same JSON Schema subset game-factory uses (`type`, `enum`, `const`, string length/pattern, number bounds,
`items`, `required`, `properties`, `additionalProperties`, `anyOf`, local `$ref` to `#/$defs/...`). Input that does
not validate is `BAD_INPUT` (exit 2) and **nothing is spawned**. The extension keyword `x-path` (`"dir"` or
`"file"`) marks fields that name filesystem locations; policy confines them (realpath, symlink-aware, NUL rejected).
It also works on array items.

### `argv` templates

The capability's argv is the service command followed by the rendered template. Elements:

| Element | Renders |
|---|---|
| `"literal"` | the literal |
| `{"pos":"name", "optional":true, "spread":true}` | `input.name` as a positional; `spread` expands an array |
| `{"flag":"--x","from":"name","repeat":true,"join":"=","json":true}` | `--x value`, or `--x=value` with `join:"="`; omitted if the field is absent; `repeat` repeats per array item; `json` JSON-encodes the value |
| `{"switch":"--x","from":"name"}` | `--x` when `input.name === true` |
| `{"modeMap":{"fake":[...],"offline":[...],"real":[...]}}` | arguments chosen by the effective mode (requires the capability to declare `modes`) |
| `{"json":"name"}` | `JSON.stringify(input.name)` as one argument |
| `{"jsonInput":true}` | `JSON.stringify(input)` as one argument |

Safety rules (tests GW-ARG-001..005): a string value beginning with `-` is rejected unless the element sets
`allowDash` or uses `join:"="` (so a value can never become an option); NUL bytes and values over 32 KiB are
rejected; shell metacharacters are passed verbatim because no shell is involved. The rendered argv may hold at most
4096 arguments and 1 MiB in total (else `BAD_INPUT` before spawn). Before validation every input passes the hostile
input guard (no `__proto__` or `constructor.prototype` keys, at most 64 levels deep and 100 000 values; GW-SEC-002).

### `cost`

```json
"cost": {
  "model": "estimated",
  "estimator": { "capability": "plan", "input": {"manifest": "manifest"}, "usdPath": "data.estimated_usd" },
  "reportedUsdPath": "data.spent_usd",
  "nativeCapInput": "maxCost",
  "billableModes": ["real"]
}
```

| Field | Meaning |
|---|---|
| `model` | `none` (free), `fixed` (`fixedUsd`), `estimated` (a read capability of the same service computes it), `unknown` |
| `fixedUsd` | price of a `fixed` call |
| `estimator` | `{capability, input, usdPath}`: a **read-only capability of the same service** that returns the estimate; the gateway calls it before the real call (validated at load time) |
| `reportedUsdPath` | where the result reports what was actually spent; becomes a `flx:cost.incurred` event with `source: "reported"` |
| `nativeCapInput` | name of an input number the subsystem itself uses as a cap; the gateway **injects** the effective cap so the subsystem enforces it too (defence in depth) |
| `billableModes` | modes in which the call spends money; default `["real"]` |

A call is **billable** when `model != none` and the effective mode is in `billableModes`. Billable calls need an
explicit cap (`--max-cost` or policy `budgets.perCallUsd`) or they fail with `BUDGET_REQUIRED`. Details in
[04](04-routing-and-policy.md).

## `implements[]`: routing by gameplay concept

A capability may declare which game-mechanics concepts it implements, as CURIEs from the `gm` vocabulary pack
(owned by game-factory-lines, vendored in `vendor/flx/vocab/gm.vocab.json`):

```json
{ "name": "combat3d.validate", "risk": "read",
  "implements": ["gm:action.offense.melee_strike", "gm:action.defense.block", "gm:action.defense.parry",
                 "gm:effect.damage", "gm:effect.knockback"] }
```

The real tags in `services/game-factory.service.json` look like `gm:action.defense.parry`,
`gm:action.defense.block`, `gm:action.defense.dodge_iframes`, `gm:effect.knockback`, `gm:effect.stagger`. Rules:

* a tag must match `^[a-z][a-z0-9_]*:[a-z][a-z0-9_.]{0,95}$` (test GW-MECH-003);
* every tag in a builtin descriptor must exist in the vendored `gm` pack (test GW-MECH-005; skipped until synced);
* the tag says "this capability **checks or simulates** this concept", not "this concept is correct in a given
  game". Whether a game uses the concept is the `flx.game` document's business;
* `proposed` capabilities may carry tags so that `gw mechanics` shows planned coverage, flagged as proposed.

Lookup: `gw mechanics parry` (short name), `gw mechanics deflect` (alias from the vocabulary),
`gw mechanics action.defense` (a parent: providers of every narrower concept are included and carry `via`),
`gw services --gm parry` (only services with a matching capability). See [04](04-routing-and-policy.md) and
[07](07-interfaces.md).

## Validation performed at load

Schema conformance; kind-specific fields (`command` for `cli`, ...); loopback-only `endpoint.baseUrl` unless
policy allows remote; unique capability names; every argv element well formed and referencing a declared input;
`riskByMode` keys are valid modes; `modeMap` only with declared `modes`; an `estimator` that names a read
capability of the same service; `nativeCapInput` naming a numeric input; billable capabilities declaring `modes`;
`exitCodes` keys of the form `exit:N` or `code:X`; logical names that do not collide with a service id.
Problems are reported per file and the file is not loaded; other descriptors still load.

## Starter descriptors

| Service | Dialect | Command override | Notes |
|---|---|---|---|
| `game-factory` | `gf` | `GAME_FACTORY_CMD` | project/library/guide capabilities, 17 gameplay primitive capabilities (combat3d, fighter, boss3d, ai3d, locomotion3d, dialog, mystery) tagged with `gm:` concepts, proposed `mechanics.catalog` / `mechanics.check`, and a generic `call` (exec, approval always) |
| `game-pipeline` | `gp` | `GAME_PIPELINE_CMD` | `nodes`, `validate`, `plan`, `inventory`, `run` (real mode `net`, approval, estimator = `plan`) |
| `audio-build` | `ab` | `AUDIO_BUILD_CMD` | `providers`, `doctor`, `usage`, `probe`, `plan`, `build` (real only; estimator = `plan`), `gen` |
| `ai-audio` | `aa` | `AI_AUDIO_CMD` | `generate-music`, `verify-sync`, `crossfade-loop` |

The capability lists are hand-maintained snapshots. Keeping them in step with the subsystems is the job of
`gw sync-capabilities` (below).

## Keeping descriptors in step: `sync-capabilities`

`gw sync-capabilities <svc> [--from FILE] [--write [--prune]] [--check]` diffs a descriptor against the
subsystem's own capability listing (built, GW-CAP-001..007, `src/sync.mjs`).

The listing comes from `--from FILE` (a recorded listing: an envelope, a data object or a bare array) or, without
it, from calling the capability named in the descriptor's optional `sync` block through the gateway (policy,
approvals and events apply as for any call):

```json
"sync": { "capability": "capabilities", "listPath": "capabilities",
          "argv": ["call", "{name}", {"jsonInput": true}, "--json"], "exclude": ["capabilities", "call"] }
```

| Field | Meaning |
|---|---|
| `capability` | a **read** capability of the same service whose result lists the subsystem's capabilities (load-time check) |
| `listPath` | dotted path to the array inside the result data (default `capabilities`) |
| `argv` | template for capabilities added by `--write`; `"{name}"` becomes the name. Only strings and `{"jsonInput":true}` are allowed, because a new capability's inputs are unknown |
| `exclude` | gateway-only entries with no counterpart in the listing (the listing capability itself, a generic `call`) |

Listing entries are `{name, summary, risk, inputSchema}`; a risk outside `read|write|exec|net` is treated as `exec`.
The report lists `added`, `removed`, `changed` (per field: `summary`, `risk` with `escalated`/`lowered`, `inputs`
added/removed/changed, `required`, other `inputSchema` details; `description` and `x-path` are not drift),
`becameAvailable` (a `proposed` entry the subsystem now ships), `stillProposed`, `unchanged`, `confined` (the
`x-path` that `--write` adds, or would add), `review` (path-like string inputs such as `project`, `file`, `out` that
stay without `x-path` after `--write`, which policy does not confine) and `notes` (schema keywords `src/schema.mjs`
does not enforce, kept risks).

Rules:

* Without `--write` nothing is written (GW-CAP-002). `--check` turns drift into `DRIFT`, exit 1, for CI.
* `--write` takes summaries and input schemas from the listing and keeps every gateway-owned field (`x-path`
  carried over by property name, `implements`, `modes`, `cost`, `approval`, `idempotent`, `argv`, ...).
* A declared risk is **never lowered**: an escalation is applied, a lower upstream risk is kept as is and noted
  (threat T-18 in [09](09-security.md)).
* If a capability's `argv` reads an input the listing dropped, its schema is left alone and it is reported under
  `skipped`; the argv needs a human.
* New capabilities are rendered from `sync.argv`. Every path-like string input (or string array) on a capability
  `--write` adds or updates gets `x-path` if it has none: `dir` for `project`, `dir`, `directory`, `root`,
  `outDir`, otherwise `file` (threat T-21, GW-CAP-007). A path the caller needs outside the roots is then denied
  (`PATH_DENIED`) instead of passing unchecked; widen `roots` in policy or edit the descriptor by hand.
* `--prune` (only with `--write`) deletes capabilities the listing no longer has; `proposed` and excluded entries
  are never pruned.
* The rewritten descriptor must pass the same validation as at load, or nothing is written (`INVALID_DESCRIPTOR`);
  a successful write bumps the descriptor's patch version.
