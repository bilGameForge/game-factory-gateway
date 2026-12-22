# 01 Architecture

## Components

```mermaid
flowchart LR
  subgraph Callers
    A[AI agent]:::c
    H[Human CLI]:::c
    I[IDE / tool via HTTP]:::c
    M[MCP client]:::c
    GF[game-factory as client]:::c
  end
  subgraph gw["gw (one Node process per invocation)"]
    CLI[cli.mjs]
    HTTP[HTTP surface: gw serve]
    MCP[MCP surface: gw mcp]
    GWY[gateway.mjs<br/>call / health / services]
    REG[registry.mjs<br/>descriptors + routing]
    CON[concepts.mjs<br/>gm concept resolution]
    POL[policy.mjs<br/>risk, approval, budget, paths]
    ARG[argv.mjs<br/>template to argv]
    RUN[run.mjs<br/>spawn, timeout, caps, env scrub]
    DLG[dialects/*<br/>gf gp ab aa bare]
    EMIT[flx-emit.mjs<br/>FLX events]
    PLAN[plan.mjs<br/>topo order + verdicts]
    ORC[orchestrate.mjs<br/>gw run, cancel, lock]
  end
  subgraph Subsystems
    S1[game-factory CLI]
    S2[game-pipeline CLI]
    S3[audio-build CLI]
    S4[ai-audio CLI]
  end
  FLX[(.flx/events/gateway.jsonl)]
  A --> CLI
  H --> CLI
  I --> HTTP
  M --> MCP
  GF --> CLI
  CLI --> GWY
  HTTP --> GWY
  MCP --> GWY
  ORC --> GWY
  CLI --> ORC
  HTTP --> ORC
  PLAN --> REG
  PLAN --> POL
  GWY --> REG
  REG --> CON
  GWY --> POL
  GWY --> ARG --> RUN
  RUN --> S1
  RUN --> S2
  RUN --> S3
  RUN --> S4
  RUN --> DLG --> GWY
  GWY --> EMIT --> FLX
  classDef p stroke-dasharray: 5 5,fill:#f6f6f6;
  classDef c fill:#eef;
```

Dashed boxes are specified but not built yet (none at present; the orchestrator is built).

### Responsibilities

| Module | Does | Does not |
|---|---|---|
| `registry.mjs` | load and validate descriptors, resolve `svc.cap` / logical / concept routes, resolve the command to run | execute anything |
| `concepts.mjs` | resolve `parry`, `deflect`, `action.defense` to `gm:` CURIEs using the vendored `gm` vocabulary; expand a parent to its descendants | define the taxonomy (lines owns it) |
| `policy.mjs` | pure decision function `evaluate(request) -> {allow, deny, checks, effective}` | spawn, write files, read the network |
| `argv.mjs` | render the descriptor's argv template with validated input; reject option injection, NUL and oversize values | quote for a shell (there is no shell) |
| `run.mjs` | spawn with `shell:false`, process group, timeout, output cap, abort signal, scrubbed env | interpret output |
| `dialects/*` | turn raw `{exitCode, stdout, stderr, signal, ...}` into envelope + exit + retry/billing hints + canonical state | know about policy |
| `gateway.mjs` | the call pipeline (below), `services`, `health` | orchestrate many calls |
| `plan.mjs` | topological order, waves, per-station policy verdicts for an `flx.factory` | execute |
| `flx-emit.mjs` | validate and append FLX events | read events (policy reads cost events itself) |
| `cli.mjs` | argument parsing, human and `--json` output, exit codes | business logic |

## Call pipeline

```mermaid
sequenceDiagram
  participant C as Caller
  participant G as gateway.call
  participant R as registry
  participant P as policy
  participant X as run.mjs
  participant S as subsystem
  participant D as dialect
  participant E as FLX emitter
  C->>G: call("game-pipeline.run", input, {mode, maxCostUsd})
  G->>R: resolve name (direct, logical, route)
  R-->>G: service, capability
  G->>G: proposed? validate input against inputSchema
  G->>P: evaluate(service, cap, input, mode, surface, approvals, spend)
  alt estimator declared and billable
    G->>G: call estimator capability (read-only, e.g. game-pipeline.plan)
    G->>P: evaluate again with estimatedUsd
  end
  P-->>G: allow | deny(code, failedChecks, effective)
  opt denied
    G->>E: gw:policy.denied / gw:approval.requested / gw:budget.exceeded
    G-->>C: envelope(ok=false, code), exit 1..4
  end
  G->>E: gw:approval.granted (if needed) + gw:job.dispatched
  G->>X: argv = command + rendered template, scrubbed env, timeout
  X->>S: spawn (no shell)
  S-->>X: exit code, stdout, stderr
  X-->>G: raw result
  G->>D: normalise(dialect, raw)
  D-->>G: envelope, exit, retryable, mayBill, state
  G->>E: gw:job.completed, flx:cost.incurred
  G-->>C: envelope {result, call{...}} + exit
```

## Data at rest

| Path | Written by | Content |
|---|---|---|
| `services/*.service.json` | maintainers | builtin descriptors (trust `builtin`) |
| `$GW_SERVICES_DIR/*.service.json` | the user | user descriptors (trust `user`) |
| `<cwd>/.gw/services/*.service.json` | a project | project descriptors (trust `project`, **ignored** unless `--trust-project`) |
| `$GW_POLICY` / `--policy FILE` | the user | policy document ([04](04-routing-and-policy.md)) |
| `<cwd>/gw.policy.json` | a project | policy document; untrusted: may only tighten the defaults unless `--trust-project` |
| `.flx/events/gateway.jsonl` | gateway | FLX events, append-only, one writer (`gateway`) |
| `vendor/flx/` | `scripts/sync-flx.mjs` | pinned copy of lines' schemas, vocab packs and validator |

Spend is **derived** from the `flx:cost.incurred` events in `gateway.jsonl`; there is no separate ledger to
corrupt ([12](12-decisions.md) ADR-006).

## Which service-mesh ideas apply locally

See the comparison table in [00-vision.md](00-vision.md). In architecture terms: the gateway is a **control plane
and data plane in one process**. The control plane is the registry, concepts and policy; the data plane is
`run.mjs` plus the dialects. There is no network hop between them, which removes most of the failure modes a mesh
exists to manage.

## Deployment shapes

1. **CLI per call (built).** `gw call ...` is a short-lived process; state lives in files. Works from any agent
   or script.
2. **Library (built).** `createGateway()` can be imported by another Node program (game-factory's CLI could embed it).
3. **Local daemon (built, optional).** `gw serve` binds `127.0.0.1` for IDEs and for `gw run` jobs that outlive a
   terminal. It uses the same library and the same policy; see [07](07-interfaces.md).
