# 4. Safety, policy and budgets

[Root README](../../README.md) · [Manual index](README.md) · prev: [3](03-calling-and-results.md) · next: [5. Planning factories](05-planning-factories.md)

## Risk classes

| Risk | Meaning |
|---|---|
| `read` | inspects only |
| `write` | changes files in the project |
| `exec` | runs programs or simulations that take time |
| `net` | reaches the network or a paid provider |

A capability can escalate by mode: `game-pipeline.run` is `exec` in `fake` and `offline`, `net` in `real`.

## The decision pipeline

![Policy pipeline](../diagrams/flow/05_policy_pipeline.svg)

Before every call (and for every station in `gw plan`) policy runs eight checks in order. The first failure decides the
error code; **all** failures are returned in `error.details.failedChecks` so you can fix everything in one round trip.
Nothing is spawned unless every check passes.

| Check | Fails with | Fix |
|---|---|---|
| service allow/deny | `FORBIDDEN` | edit `allowServices`, `denyServices`, `denyCapabilities` |
| depth | `LOOP_DETECTED` | a subsystem is calling the gateway recursively; raise `maxDepth` only if intended (default 3) |
| mode | `MODE_UNSUPPORTED`, `FORBIDDEN` | use a mode the capability supports and `allowModes` permits |
| risk | `FORBIDDEN` | `allowRisks` |
| surface | `FORBIDDEN` | applies to the HTTP and MCP surfaces |
| path | `PATH_DENIED` | keep path inputs inside `roots` (default: the current directory) |
| approval | `APPROVAL_REQUIRED` | `--approve <svc.cap>` or `GW_APPROVE` |
| cost | `BUDGET_REQUIRED`, `COST_UNKNOWN`, `BUDGET_EXCEEDED` | `--max-cost`, raise a budget, or choose a cheaper call |

## Approvals

Needed when the capability says so (`approval: "real"` means in `real` mode), or the policy's `approval.modes`,
`approval.risks` or `approval.capabilities` match. You grant it as the operator: `--approve game-pipeline.run`,
`--approve 'game-pipeline.*'`, `--approve '*'`, or `GW_APPROVE=a,b`. The denial prints the exact grant string.
Approval is a property of your session, never of the request body.

## Cost caps and budgets

1. A call is *billable* if its cost model is not `none` and the mode is one of its billable modes (default `real`).
2. Billable calls need `--max-cost <usd>` (or `budgets.perCallUsd`); otherwise `BUDGET_REQUIRED`.
3. The estimate comes from a fixed price or an estimator capability (`game-pipeline.plan`), run first.
4. It must fit the call cap and the **remaining** run, factory and day budgets (spend recorded in `.flx/events/gateway.jsonl`; days are UTC).
5. Unknown cost: `unknownCost: "reserve"` (default) books the whole cap; `"deny"` refuses (`COST_UNKNOWN`).
6. The cap is also passed to the subsystem so it enforces the same ceiling.
7. After the call, spend is recorded as `flx:cost.incurred` (reported amount if the result has one, else the reserved amount).

## Paths and environment

Path inputs are resolved with symlinks followed through the nearest existing ancestor and must lie inside one of `roots`.
The child process gets a scrubbed environment; provider keys are passed only in modes listed in `secretsModes` (default
`real`), so `fake` and `offline` calls never see a key.

## Policy file

`gw.policy.json` in the project root (or `--policy`, `GW_POLICY`). A `gw.policy.json` found in the project (not named by `--policy` / `GW_POLICY`) is untrusted like `.gw/services`: it may only tighten the defaults, and widening fields are ignored with a warning unless `--trust-project`, the same as project descriptors: a repo you cloned cannot unconfine paths, drop approvals or open `exec`/`net` to HTTP and MCP. `gw services` lists every ignored field. Example and all fields:
[running.md](../running.md#config-files) and [SPEC/04](../../SPEC/04-routing-and-policy.md).

## Threat model in one paragraph

The caller may be an AI agent following instructions it did not write. The controls above (no shell, option-injection guard, path
confinement, scrubbed env, redaction, mandatory caps, loop guard, hashed vendored FLX) limit what a misled caller can do.
Not covered: someone who already has your shell and can edit the event log. See [purpose.md](../purpose.md#threat-model-and-trust-boundaries).
