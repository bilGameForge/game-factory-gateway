# 08 Integration

Everything here is a **proposal** for the existing repositories. None of them is modified by this repository.
Each section says what the gateway needs from the system, what the system could gain, and what to change first.

## game-factory

**Today.** A capability registry (`{name, summary, inputSchema, outputSchema, handler}`) exposed as CLI, HTTP and
MCP, risk classes in `factory-core/risk.mjs`, a zero-dependency schema validator, project and library
capabilities, gameplay primitive families (`combat3d`, `fighter`, `boss3d`, `ai3d`, `locomotion3d`, `dialog`,
`mystery`), and the swarm tracker `.tracker/`.

**As a service behind the gateway (built, descriptor only).** `services/game-factory.service.json` describes it
with dialect `gf`. The 17 primitive capabilities are listed with their real names and tagged with the concepts they
implement:

| Capability family | Example concepts it is tagged with |
|---|---|
| `combat3d.validate`, `combat3d.simulate` | `gm:action.offense.melee_strike`, `gm:action.offense.ranged_shot`, `gm:action.defense.block`, `gm:action.defense.parry`, `gm:action.defense.dodge_iframes`, `gm:action.defense.armor_superarmor`, `gm:action.defense.guard_break_resist`, `gm:effect.damage`, `gm:effect.knockback`, `gm:effect.stagger` |
| `fighter.validate`, `fighter.simulate` | `gm:action.offense.combo`, `gm:action.offense.special_move`, `gm:action.offense.grab_throw`, `gm:effect.hitstun`, `gm:effect.blockstun` |
| `boss3d.validate / fairness / simulate / balance` | `gm:action.offense.area_attack`, `gm:action.offense.heavy_attack`, `gm:action.offense.special_move`, `gm:action.defense.armor_superarmor`, `gm:action.defense.evade`, `gm:effect.damage` |
| `ai3d.validate`, `ai3d.simulate` | `gm:action.stealth.detection_alert`, `gm:action.stealth.distract`, `gm:action.stealth.hide_in_cover` |
| `locomotion3d.validate / simulate / report` | `gm:action.movement.walk`, `.run`, `.jump`, `.dodge_roll`, `gm:effect.stun`, `gm:effect.knockback` |
| `dialog.validate`, `dialog.simulate` | `gm:action.interaction.talk`, `gm:action.narrative.dialog_choice`, `gm:action.narrative.reveal_clue` |
| `mystery.validate`, `mystery.simulate` | `gm:action.narrative.reveal_clue`, `gm:action.narrative.accuse` |

`gw mechanics parry` therefore answers "game-factory `combat3d.validate` and `combat3d.simulate`".

**As a client of the gateway (proposal).** game-factory's `pipeline.*` capabilities (in the
`feat/game-pipeline-capabilities` worktree) shell out to game-pipeline themselves. Better: they call
`gw call game-pipeline.<cap> --json`, inheriting policy, cost accounting and events. The loop guard
(`GW_DEPTH`, [04](04-routing-and-policy.md)) makes mutual calls safe. This is optional and incremental: the old
direct path keeps working.

**As a peer.** game-factory remains the owner of project scaffolding and gameplay primitives; the gateway never
reimplements them. A `game-factory.call` capability (exec, approval always) exists in the descriptor for
anything not listed, so new capabilities are reachable before the descriptor catches up.

**Proposed new capabilities in game-factory** (listed in the descriptor with `availability: "proposed"`):

* `mechanics.catalog`: list `gm` concepts with their implementing primitives (what `implementedBy` in the vocab
  points to, for example `gf:combat3d#block`, `gf:combat3d#parryWindow`, `gf:locomotion3d#dodge`).
* `mechanics.check <game.json>`: read a `flx.game` document and report gaps: an Offense ability with no Defense
  counter, abilities with no tests, primitives used but not declared, concepts with no implementing capability.
* A skill `track-game-mechanics` in `skills/` telling agents to keep `.flx/game.json` in step with the game.

Once those exist the descriptor flips them to `available` and `gw mechanics` shows live coverage. Until then the
descriptor tags are the single source for "who implements what".

**`gw sync-capabilities game-factory` (built).** game-factory's `capabilities` command lists names, summaries,
risks and schemas; the descriptor's `sync` block points at it, and the command reports added, removed and changed
capabilities ([02](02-service-registry.md#keeping-descriptors-in-step-sync-capabilities)). First live run
(2026-12-20, game-factory `main`): 139 listed, 118 not in the descriptor, all 20 listed descriptor entries
changed. Among them, `combat3d.validate/simulate` and `fighter.validate/simulate` take `input`/`fighters` with
`additionalProperties: false` where the descriptor still declares `file`, so calls through those entries with
`file` are rejected by game-factory until the descriptor is synced. `--write` was not run on the builtin descriptor: the new path inputs need `x-path` review
first.

## game-pipeline

**Today.** Python CLI, manifest-driven DAG, content-addressed cache, ledger, modes `fake|offline|real`, the same
envelope and exit codes as game-factory, plus `CYCLE`, `UNKNOWN_TYPE`, `LOCKED`, `BUDGET`, `TRANSIENT`,
`TASK_FAILED`.

**Gateway use.** Dialect `gp`, descriptor `game-pipeline` (`nodes`, `validate`, `plan`, `inventory`, `run`).
`run` in real mode is `net`, needs approval and a cap, uses `plan` as the cost estimator
(`data.estimated_usd` is expected) and reads `data.spent_usd`. The gateway injects `maxCost` (`nativeCapInput`) so the
pipeline's own budget enforcement matches.

**Proposals.**
1. Stable `error.code` spelling: `BUDGET` is renamed by the adapter; a `BUDGET_EXCEEDED` code would remove the rename.
2. `plan` returning `estimated_usd` as a number at a documented path.
3. A `--events-file` option so the gateway can ingest `build/events.jsonl` rows (epoch float times) via the lines
   adapter into the same event log, for per-stage progress instead of one station state at the end.
4. Report `run_id` in the result so the gateway can link its `correlationId` to the pipeline run.

## audio-build-subsys

**Today.** Python, TOML manifest, bare JSON payloads, error objects `{code,message,hint,provider}`, exits 0..7
and 130, `audio.lock.json`, sidecar provenance.

**Gateway use.** Dialect `ab`. Capabilities: `providers`, `doctor`, `usage`, `probe`, `plan`, `build`, `gen`.
Two details the adapter handles: exit 3 and 4 do **not** mean not-found / conflict, and exit 5 with a report is
`BUILD_PARTIAL`, not a provider failure ([03](03-dialects-and-normalisation.md)).

**Proposals.**
1. `build` currently supports only real mode in the descriptor. A `--provider` override for `build` (as `gen`
   already has) would let the gateway run `build` in `fake` and `offline` modes, making whole-factory dry runs free.
2. Emit `estimated_usd` from `plan` at a documented path (the descriptor assumes `data.estimated_usd`).
3. A native `--max-cost` for `build` would allow `nativeCapInput` defence in depth, as game-pipeline has.
4. Optionally an `--envelope` flag that wraps results in `{ok,data,error,next}`, which would let the dialect
   become `gf` and delete the special cases.

## ai-audio-pipeline

**Today.** Python dispatcher with 9 commands, bare result JSON, errors as `{"error":{...}}` on stderr, UPPER_CASE
codes, exits 0..10.

**Gateway use.** Dialect `aa`. Capabilities: `generate-music`, `verify-sync`, `crossfade-loop`. It reports no cost,
so `generate-music` declares `cost.model: "unknown"` and relies on `unknownCost: reserve` plus the per-call cap.

**Proposals.** Report `usd` (or tokens) in the result of generation commands; add `--fake` consistently; print
the error object on stdout under `--json` (stderr parsing works but is fragile).

## gantt-swarm-tracker and `.tracker/`

The tracker's `events/<agent>.jsonl` lines `{t, agent, state: start|progress|done|blocked|failed|note, pct, msg}`
are the ancestor of `flx.event`. The lines repo owns the adapter in both directions. For the gateway:

* a gateway call made by an agent can carry `--station` so the tracker dashboard sees `running` then `succeeded`;
* the gateway never writes into `.tracker/`; the bridge (lines) reads `.flx/events/gateway.jsonl`.

## plane-sync

Plane work items (`external_id` like `<repo>:agent-task:<key>`) can be created from `gw:budget.exceeded` and
repeated `gw:job.completed` failures through foreman records; the gateway itself has no Plane dependency.

## game-factory-lines (FLX owner)

The gateway **consumes**: `flx.event` and `flx.factory` schemas, the `gw` vocabulary pack (event types, station
type `gw:capability_call`, classes `gw:Service`, `gw:Route`, `gw:Policy`, `gw:Job`, `gw:Approval`, state mappings
for gateway exits and job states), and the `gm` pack for routing by concept. It **vendors** them
(`vendor/flx/`, `scripts/sync-flx.mjs`, drift-checked in `npm run verify`).

**Asks of lines.**
1. ~~Confirm the `flx:dependsOn` edge direction~~ Resolved: source runs first, target waits on source `done` ([05](05-orchestration.md)).
2. Keep `gw` event types stable; announce additions (the gateway's tests fail when a type is unknown to the pack).
3. Add `implementedBy` entries in `gm` that point at `gf:` primitives, matching the descriptor tags
   (the gateway's `implements[]` is the inverse index of the same relation).
4. An `flx.game` document example per game is what `mechanics.check` will read.

## game-factory-foreman

The foreman's register records decisions, pitfalls and learnings as `flx.record`s. The gateway feeds it
indirectly (events are the evidence) and could be queried by the Machinery catalog: `gw services --json` is a
ready-made inventory of subsystems, capabilities, risks and costs. Proposed: the foreman's catalog imports
`services/*.service.json` instead of maintaining a parallel description of the same machines; the Designer
persona uses `gw mechanics <concept>` to find which primitive validates a mechanic; the Analyst reads cost events
for spend trends.

## ontology-graph-visualizer and OntoLogic

No direct integration. They consume FLX exports from lines (Scene IR, `.logic`). The gateway's relevant output is
the event log and the descriptors, which the lines exporter can render (services as `gw:Service` nodes).

## Order of work

1. (done) descriptors for the four subsystems; dialect tests against fixtures.
2. (done) Contract tests against the **live** subsystems in `fake` mode (P1, `npm run verify:live`).
3. (done) `sync-capabilities`; `mechanics.catalog` (P3).
4. game-factory calls the gateway for `pipeline.*` (P4).
