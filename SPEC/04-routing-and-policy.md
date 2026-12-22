# 04 Routing and policy

Status: **built** (tests GW-REG-009, GW-MECH-001..006, GW-POL-001..016).

## Routing

A caller names what it wants in one of three ways. The first that matches wins.

| Form | Example | Resolution |
|---|---|---|
| **Direct** | `game-pipeline.plan`, `game-factory.combat3d.validate` | the text before the **first** dot is a service id, the rest is the capability name (which may itself contain dots) |
| **Logical** | `audio.build`, `pipeline.run` | any capability whose `logical[]` contains the name. A logical namespace may not equal a service id (validated at load) |
| **By concept** | `gw mechanics parry` | not a call: a lookup that tells you which capability to call (below) |

### Logical names with several providers

1. one provider: use it (`via: "logical"`);
2. policy `routes["audio.build"] = ["audio-build", "ai-audio"]`: the first listed service that provides it (`via: "route"`);
3. otherwise the highest `priority` strictly above the runner-up (`via: "priority"`);
4. otherwise `AMBIGUOUS_ROUTE` (exit 4) listing the candidates, with a hint to add a `routes` entry.

The chosen route is recorded in the result (`call.via`) and in the events, so a run can always be explained.

### Routing by concept (gameplay mechanics)

Capabilities tag the game-mechanics concepts they implement (`implements[]`, [02](02-service-registry.md)). The
concepts are CURIEs of the `gm` vocabulary pack in FLX. The gateway uses them to answer **"which service and
capability implements `gm:action.defense.parry`?"** from descriptor tags alone, without calling anything:

```
$ gw mechanics parry --json
{ "ok": true,
  "data": { "concept": "gm:action.defense.parry", "label": "Parry",
            "providers": [
              { "service": "game-factory", "capability": "combat3d.validate",  "availability": "available", "risk": "read" },
              { "service": "game-factory", "capability": "combat3d.simulate",  "availability": "available", "risk": "read" } ] },
  "error": null,
  "next": ["gw describe game-factory.combat3d.validate", "gw describe game-factory.combat3d.simulate"] }
```

Resolution rules (module `concepts.mjs`):

* a CURIE (`gm:action.defense.parry`) is used as given;
* a short name (`parry`), a vocabulary alias (`deflect`) or a label is looked up in the vendored `gm` pack; if it
  matches several concepts the result is `AMBIGUOUS_CONCEPT` (exit 4) listing the candidates; if it matches none,
  `NOT_FOUND` (exit 3); malformed text is `BAD_INPUT` (exit 2);
* a **parent concept** includes providers of every narrower concept, each marked with `via`:
  `gw mechanics action.defense` returns block, parry, dodge, armor, evade ... providers;
* a known concept nobody implements is `NOT_FOUND` with the list of narrower concepts and of tagged concepts: a
  coverage gap report for free;
* `gw mechanics` with no argument prints the whole index; `gw services --gm parry` filters the service list.

Concept routing deliberately **does not auto-call**: a concept can have several providers with different
meaning (validate vs simulate) and different risk. The lookup returns the candidates and `next` hints; the caller
(or a future `mechanics.check` capability, [08](08-integration.md)) chooses.

## Policy

Policy is a pure function: `evaluate(request) -> {allow, deny?, checks[], effective}`. It never spawns, writes or
reads the network, so it can be tested exhaustively and reused by `gw plan` to show verdicts **before** anything
runs.

### Policy document (`gw.policy.json`, `$GW_POLICY` or `--policy`)

Validated by [`schemas/policy.v1.json`](../schemas/policy.v1.json). Defaults shown.

A `gw.policy.json` found in the project (not named by `--policy` / `GW_POLICY`) is untrusted like `.gw/services`: it may only tighten the defaults, and widening fields are ignored with a warning unless `--trust-project` (threat T-22 in [09](09-security.md)). "At least as strict": `defaultMode` only `fake`; `allowModes`, `allowRisks`, `surfaceRisks.*` subsets of the default; `approval.*` supersets; `roots` realpath-inside the project; `allowRemoteHttp` only `false`; `maxDepth` at most 3; `budgets.perCallUsd` never (it would waive `--max-cost`); other budgets, `unknownCost`, `allowServices`, the deny lists and `routes` as given.

| Field | Default | Meaning |
|---|---|---|
| `defaultMode` | `fake` | mode used when the caller gives none and the capability declares modes |
| `allowModes` | all | modes the policy permits |
| `allowRisks` | all | risk classes the policy permits |
| `surfaceRisks.http` / `.mcp` | `["read","write"]` | risks allowed over those surfaces; `exec` and `net` need the CLI (or an explicit widening) |
| `approval.modes` | `["real"]` | modes that need approval when the capability does not say |
| `approval.risks` | `["net"]` | risks that need approval when the capability does not say |
| `approval.capabilities` | `[]` | `svc.cap` / `svc.*` that always need approval |
| `roots` | `["."]` | directories path inputs must stay inside (relative to cwd, realpath-resolved) |
| `budgets.perCallUsd` / `perRunUsd` / `perFactoryUsd` / `perDayUsd` | `null` | spending limits |
| `unknownCost` | `reserve` | for billable calls whose cost cannot be estimated: `reserve` books the whole cap, `deny` refuses |
| `allowServices` | `null` | allowlist; `null` means all |
| `denyServices`, `denyCapabilities` | `[]` | denylists (`svc`, `svc.cap`) |
| `allowRemoteHttp` | `false` | permit non-loopback `http` descriptors |
| `maxDepth` | `3` | maximum gateway hop depth (loop guard) |
| `routes` | `{}` | logical name to ordered provider list |

### Checks, in order

The first failing check decides the error code; **all** failed checks are returned in
`error.details.failedChecks` so a caller can fix everything in one round trip.

| # | Check id | Fails with | Rule |
|---|---|---|---|
| 1 | `service` | `FORBIDDEN` | in `denyServices` / `denyCapabilities`, or not in `allowServices` |
| 2 | `depth` | `LOOP_DETECTED` | `GW_DEPTH` (hop count) is already `maxDepth` |
| 3 | `mode`, `mode-allowed` | `MODE_UNSUPPORTED` / `FORBIDDEN` | mode is supported by the capability (a capability without `modes` rejects any mode) and allowed by `allowModes` |
| 4 | `risk` | `FORBIDDEN` | effective risk (`riskByMode[mode]` else `risk`) is in `allowRisks` |
| 5 | `surface` | `FORBIDDEN` | for `http` and `mcp`, risk is in `surfaceRisks[surface]` |
| 6 | `path` (per field) | `PATH_DENIED` | every `x-path` input resolves (symlinks followed through the nearest existing ancestor) inside `roots`; NUL bytes denied |
| 7 | `approval` | `APPROVAL_REQUIRED` | see below |
| 8 | `cost-cap`, `cost-known`, `budget-<scope>` | `BUDGET_REQUIRED`, `COST_UNKNOWN`, `BUDGET_EXCEEDED` | see below |

### Risk classes

The game-factory classes, unchanged: `read` (inspects), `write` (changes files in the project), `exec` (runs
programs or simulations that can take time), `net` (reaches the network or a paid provider). A capability can
escalate by mode: `game-pipeline.run` is `exec` in `fake` and `offline`, `net` in `real`.

### Modes

* `fake`: the subsystem's own deterministic stub; free, offline, the **default**.
* `offline`: real local computation, no network (for example procedural audio).
* `real`: providers and money.

The gateway passes the mode through the descriptor's `modeMap`, so each subsystem receives its own flags (for
example `audio-build.gen`: `fake` becomes `--provider fake`, `offline` becomes `--provider procedural`).

### Approvals

A call needs approval when the capability says `approval: "always"`, or `"real"` and the mode is `real`, or (no
capability opinion) the policy's `approval.modes` / `approval.risks` match, or `approval.capabilities` lists it.
Approval is granted by the caller of the CLI: `--approve game-pipeline.run`, `--approve 'game-pipeline.*'`,
`--approve '*'`, or `GW_APPROVE=...` (comma separated). The grant string is the capability's qualified name, which
the denial error prints (`next: ["add --approve game-pipeline.run"]`).

Approval is a property of **the caller's session**, not of the request. Over HTTP and MCP an approval field in the
request body is ignored (self-approval would defeat the point, [09](09-security.md) T-09); those surfaces take
grants from the server's own configuration.

### Cost, caps and budgets

1. A call is **billable** if its cost model is not `none` and the mode is in `billableModes` (default `real`).
2. Billable calls need an explicit per-call cap: `--max-cost <usd>` or `budgets.perCallUsd`; otherwise
   `BUDGET_REQUIRED` (exit 2). Nothing spends money implicitly.
3. The **estimate** comes from `cost.fixedUsd`, or from the declared estimator capability (for example
   `game-pipeline.plan`), which the gateway runs first (it is read-only and its own events are suppressed).
4. The estimate must fit every scope that has a limit: `call` (the cap), `run`, `factory`, `day`. For run, factory
   and day the limit is the **remaining** budget = limit minus spend already recorded.
5. If the estimate does not fit: `BUDGET_EXCEEDED` with `details.scope`, `estimatedUsd`, `remainingUsd`. Nothing ran.
6. If no estimate is possible: `unknownCost: "reserve"` books the whole call cap as the reserved spend; `"deny"`
   refuses (`COST_UNKNOWN`).
7. If the descriptor has `nativeCapInput`, the effective cap is injected into that input, so the subsystem
   enforces the same ceiling (`min` of what the caller passed and the cap).
8. After the call, spend is recorded as a `flx:cost.incurred` event: the **reported** amount when the result
   carries one (`reportedUsdPath`), else the **reserved** amount (`data.source` says which).

Spend for the run/factory/day scopes is recomputed from `.flx/events/gateway.jsonl` on every call
(`spendFromEvents`). Day boundaries are UTC.

### Path confinement

`x-path` fields are resolved against the working directory, symlinks are followed through the nearest existing
ancestor (so a link inside the project cannot point out of it, and a not-yet-created output path is judged by its
real parent), and the result must lie inside one of `roots`. `..` traversal, absolute paths elsewhere and NUL
bytes are `PATH_DENIED`. Subsystems that confine paths themselves (audio-build `path_escape`, ai-audio
`PATH_BOUNDARY_ERROR`) still do; the gateway check is an extra layer, not a replacement.

### Secrets and environment

The child process gets a **scrubbed environment**: a base allowlist (`PATH`, `HOME`, locale, `TMPDIR`, `XDG_*`,
terminal basics), the descriptor's `env.pass`, and, only in the modes listed in `secretsModes`, `env.secrets`.
Anything else in the caller's environment (other tools' tokens, unrelated credentials) never reaches the child.
The gateway sets `GW_CORRELATION_ID`, `GW_DEPTH`, `GW_FACTORY` and, in orchestrated runs, `GW_RUN`.

### What a denial looks like

```json
{ "ok": false, "data": null,
  "error": { "code": "APPROVAL_REQUIRED",
             "message": "game-pipeline.run needs approval (mode real, risk net)",
             "details": { "grant": "game-pipeline.run",
                          "failedChecks": [ { "id": "approval", "ok": false, "code": "APPROVAL_REQUIRED" },
                                            { "id": "cost-cap", "ok": false, "code": "BUDGET_REQUIRED" } ],
                          "effective": { "service": "game-pipeline", "capability": "run", "mode": "real",
                                         "risk": "net", "billable": true, "approvalRequired": true,
                                         "approved": false } } },
  "next": ["add --approve game-pipeline.run", "add --max-cost <usd>"] }
```

## Loop guard

When a subsystem (for example game-factory) calls the gateway, which calls the subsystem again, a loop is
possible. Every child gets `GW_DEPTH = parent depth + 1`; a gateway that starts with `GW_DEPTH >= maxDepth`
(default 3) denies with `LOOP_DETECTED` (test GW-POL-014).
