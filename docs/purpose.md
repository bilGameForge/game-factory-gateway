# Purpose

Back to the [root README](../README.md) · [docs index](README.md)

## The problem

The game factory is several subsystems that each grew their own CLI: [game-factory](https://github.com/bilGameForge/game-factory)
(capability registry), game-pipeline (content-addressed asset builds), audio-build and ai-audio. They disagree on
output format, error codes and even what exit code 3 and 4 mean. Some of them spend real money. A person or an AI
agent driving all of them needs to learn four dialects, remember four sets of safety flags, and has no single place
to say "no more than $5 today" or to see what happened.

## What the gateway does

* One **registry**: a JSON descriptor per service (`services/*.service.json`) lists capabilities, risk, cost, modes and an argv template.
* One **envelope** and one set of exit codes: `{ok,data,error,next}`, exit 0 ok, 1 failed, 2 bad input, 3 not found, 4 conflict. The native code is never lost (`error.details.native`).
* One **policy engine**: risk classes, approvals, mandatory cost caps, budgets per call/run/factory/day, path confinement, secret scrubbing.
* One **event stream**: FLX `flx.event` JSONL (`gw:job.dispatched`, `gw:job.completed`, `gw:policy.denied`, ...).
* **Planning**: `gw plan` orders an `flx.factory` graph into waves and shows the policy verdict of every station before anything runs.
* **Routing by game mechanic**: `gw mechanics parry` answers which capability implements a `gm:` concept.

## Tenets

1. **Safe by default.** Mode defaults to `fake`; `real` needs `--approve` and `--max-cost`. Unknown cost reserves the cap or refuses.
2. **Subsystems stay sovereign.** Each keeps its own CLI; the gateway wraps, it does not fork them, and never edits sibling repos.
3. **Data over code.** Adding a service is a JSON descriptor; code is only for a new output convention (a dialect).
4. **No shell, ever.** Commands are argv arrays rendered from validated input.
5. **Policy is pure.** `src/policy.mjs` decides and never spawns, writes or reads the network, so `gw plan` can show verdicts before running.
6. **Never lose native information.** The subsystem's own exit and code travel with every result.
7. **Zero runtime dependencies**, Node standard library only.

## Non-goals

* Not a network proxy or a production API gateway. It is a developer-machine tool for a local factory.
* Not a replacement for the subsystems' own orchestration. game-pipeline already runs its DAG; the gateway orchestrates across subsystems.
* Not an authentication system for remote users. Approval is a property of the operator's session.
* Built: `gw serve` (local HTTP + OpenAPI) and `gw mcp` (MCP over stdio); see [SPEC/07](../SPEC/07-interfaces.md).
* Built: `gw run` / `gw cancel` (orchestration across subsystems), specified in [SPEC/05](../SPEC/05-orchestration.md). Built: `gw sync-capabilities` (keeps descriptors in step with each subsystem's own capability listing), specified in [SPEC/02](../SPEC/02-service-registry.md#keeping-descriptors-in-step-sync-capabilities).

## Threat model and trust boundaries

The caller is often an AI agent acting on instructions it did not write, calling programs that write files, run for
minutes and spend money. The model limits what a well-meaning but misled caller, or a hostile input, can make the
gateway do. The attacker is not assumed to have a shell already.

| Boundary | Trusted | Untrusted |
|---|---|---|
| caller to gateway | policy, descriptors | input JSON, `--input`, (future) HTTP bodies, MCP arguments |
| gateway to subsystem | the resolved command | the subsystem's stdout and stderr |
| descriptor to gateway | builtin and user descriptors | `.gw/services/` in a cloned repo (ignored without `--trust-project`) |
| factory graph to gateway | | an `flx.factory` from a repo; every station goes through the same policy |

Main controls (built): argv arrays with no shell, option-injection guard, symlink-aware path confinement, scrubbed
child environment, secret redaction of every output, mandatory caps, loop guard (`GW_DEPTH`), output caps and
timeouts, hashed vendored FLX. Full table of threats T-01..T-20: [SPEC/09-security.md](../SPEC/09-security.md).

Known limit: budgets for run/factory/day are computed from the event log, so someone with write access to it can reset
them (T-15, accepted). Subsystems enforce their own native cap too (`nativeCapInput`).
