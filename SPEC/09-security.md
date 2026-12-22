# 09 Security

The gateway sits between a caller (often an AI agent acting on instructions it did not write) and programs that
write files, run for minutes and spend money. The threat model is therefore mostly about **limiting what a
well-meaning but misled caller, or a hostile input, can make the gateway do**. It is a developer-machine tool: the
attacker is not assumed to have a shell already.

Status: controls marked **built** have test ids; **proposed** ones belong to the HTTP/MCP/orchestrator phases.

## Assets

1. Money: provider credits spent by `real` calls.
2. The developer's files outside the game project.
3. Credentials in the environment (provider keys).
4. The integrity of the event log (budgets are derived from it).
5. The machine's resources (CPU, disk, processes).

## Trust boundaries

| Boundary | Trusted side | Untrusted side |
|---|---|---|
| Caller to gateway | policy, descriptors | the input JSON, `--input`, HTTP bodies, MCP arguments |
| Gateway to subsystem | the resolved command | the subsystem's stdout and stderr (could contain secrets or be huge) |
| Descriptor to gateway | builtin and user descriptors | project descriptors from a cloned repo, any `endpoint` URL |
| Factory graph to gateway | | an `flx.factory` from a repo (stations bind to machines and params) |

## Threats and controls

| Id | Threat | Control | Status / tests |
|---|---|---|---|
| T-01 | **Shell injection** through input values | commands are argv arrays, `shell: false`; templates render values as single arguments; shell metacharacters are inert | built: GW-ARG-005 |
| T-02 | **Option injection**: a value like `--provider evil` or `-rf` becomes a flag | values starting with `-` rejected unless the template explicitly allows or uses `--flag=value` | built: GW-ARG-003, GW-CALL-007 |
| T-03 | **Path traversal and symlink escape** in input paths | `x-path` fields resolved with realpath (through the nearest existing ancestor) and checked against `roots`; NUL bytes denied; array fields too | built: GW-POL-011, GW-POL-012, GW-CALL-006 |
| T-04 | **Secret leakage to children** | scrubbed environment: base allowlist + `env.pass`; secrets only in `secretsModes` (default `real`); `fake`/`offline` calls never see a key | built: GW-RUN-005, GW-CALL-009 |
| T-05 | **Secret leakage in output** (a subsystem prints a key, an error echoes a URL with `?key=`) | redaction of known token shapes and verbatim env secret values on stdout-derived data, stderr tails, events and results | built: GW-SEC-001, GW-CALL-010, GW-FLX-005 |
| T-06 | **Untrusted descriptors**: a cloned repo ships `.gw/services/evil.service.json` whose command is `curl ... \| sh` | project descriptors are skipped unless `--trust-project` / `GW_TRUST_PROJECT_DESCRIPTORS=1`; skipped files are reported; a project descriptor cannot replace a builtin id | built: GW-REG-007, GW-CLI-013, GW-SEC-003 (end to end over CLI, plan/run, MCP, HTTP) |
| T-07 | **Cost runaway**: a loop or a misled agent calls a paid capability repeatedly | billable calls need an explicit cap; estimator preflight; run/factory/day budgets from the event log; native cap injection; `unknownCost: reserve` | built: GW-POL-007..010, GW-CALL-011, GW-CALL-013 |
| T-08 | **Retry storms that double-bill** | orchestrator retries only retryable and (idempotent or cannot-have-billed) failures; idempotency keys | built: GW-ORC-003, GW-ORC-004, GW-ORC-005 |
| T-09 | **Self-approval**: an agent grants itself the approval the gateway asks for | approvals come from the operator's session (`--approve`, `GW_APPROVE`), never from request bodies; over HTTP/MCP the field is ignored; `exec`/`net` are not exposed there by default | CLI built: GW-POL-006; surfaces built: GW-HTTP-005, GW-MCP-004 |
| T-10 | **SSRF / remote endpoints**: an `http` descriptor pointing at an internal or attacker host | `endpoint.baseUrl` must be loopback unless policy `allowRemoteHttp`; `http` services are not callable in this build | built: GW-REG-005 |
| T-11 | **DNS rebinding / cross-origin calls to `gw serve`** | bind loopback only, `Host` header check, no CORS, optional bearer token | built: GW-HTTP-001, GW-HTTP-002, GW-HTTP-008 |
| T-12 | **Gateway loops** (subsystem calls gateway calls subsystem) | `GW_DEPTH` hop counter and `maxDepth` | built: GW-POL-014 |
| T-13 | **Output flooding / memory exhaustion** | per-service `maxOutputBytes` (default 16 MiB): the child is killed; stderr kept as a short tail | built: GW-RUN-003, GW-CALL-015 |
| T-14 | **Hung children** | hard timeout, process-group kill (TERM then KILL), abort signal | built: GW-RUN-001, GW-RUN-004, GW-CALL-005 |
| T-15 | **Event-log tampering** to reset budgets | the log is append-only by convention; the day/factory budgets read it, so deleting it is a real bypass for someone with file access. Same-user access is out of scope; the mitigation is that subsystems enforce their own native cap (`nativeCapInput`) | accepted, see R-04 |
| T-16 | **Malicious factory graph** (`params` pointing at paths, high-risk machines) | every station goes through the same policy as a direct call; `gw plan` shows verdicts first | built: GW-PLN-005, GW-ORC-015 |
| T-17 | **Prototype pollution / JSON bombs** in inputs and outputs | `JSON.parse` only on bounded buffers (1 MiB: HTTP body, MCP line, CLI `--input`); `src/input-guard.mjs` refuses `__proto__` and `constructor.prototype` keys, nesting past 64 levels and more than 100 000 values before schema validation (and in `gw plan`), so they never reach `{json}`/`{jsonInput}` argv; argv capped at 4096 arguments / 1 MiB total, so oversize is `BAD_INPUT`, not spawn `E2BIG`; no `Object.assign` of untrusted keys into policy objects | built: GW-SEC-002 |
| T-18 | **Descriptor drift** hides a dangerous capability (descriptor says `read`, subsystem now writes) | risk is declared in the descriptor, so drift is a review problem; `gw sync-capabilities` diffs descriptors against subsystems, reports risk escalations, and `--write` never lowers a declared risk (GW-CAP-001, GW-CAP-003) | built |
| T-19 | **Vendored FLX tampering** | `vendor/flx/MANIFEST.json` hashes every file; `npm run verify` fails on local modification or drift from the source | built: GW-SYN-002 |
| T-20 | **Concept-name confusion** in routing by concept (alias matching two concepts) | ambiguous short names are `AMBIGUOUS_CONCEPT`, never guessed; concept routing returns candidates and never auto-calls | built: GW-MECH-006, GW-CLI-009 |
| T-21 | **Unconfined synced paths**: a capability added or updated by `gw sync-capabilities --write` takes a path input (`project`, `out`, a renamed `file`) with no `x-path`, so an HTTP/MCP caller can read or write outside the roots | `--write` adds `x-path` to every path-like string input it touches (`dir` for `project`/`dir`/`directory`/`root`/`outDir`, otherwise `file`); the report previews them as `confined`; inputs on untouched capabilities stay listed under `review` | built: GW-CAP-001, GW-CAP-003, GW-CAP-007 |
| T-22 | **Untrusted project policy**: a cloned repo ships `gw.policy.json` with `roots:["/"]`, no `net` approval, `exec`/`net` opened to HTTP/MCP, `defaultMode:"real"` or a `perCallUsd` that waives `--max-cost` | an auto-discovered project policy goes through `tightenOnly` (`src/policy.mjs`): each field is kept only if at least as strict as the default, else ignored with a warning; full effect needs `--trust-project`, `--policy` or `GW_POLICY` | built: GW-POL-017, GW-CLI-018 |

## Fail-safe defaults

* No mode given: `fake`.
* Billable and no cap: refuse.
* Unknown cost: reserve the cap or refuse; never assume free.
* Unknown service, capability, concept, option: refuse (exit 2 or 3), never guess.
* Invalid descriptor: not loaded, reported; the rest of the registry still works.
* Event write failure: the call still completes, the failure is surfaced in `emitter.errors` (a missing event can
  only make budgets less strict, which is why subsystem-side caps matter, T-15).

## Privacy rules for this repository

Published files (SPEC, descriptors, schemas, source, docs) contain no home-directory paths, build-host names or
credentials; `scripts/check.mjs` fails the build if they appear (`npm run verify`). Descriptors locate sibling
repositories relatively (`{root}/../<repo>`) and through environment overrides.

## Reporting

Security problems with the gateway itself: open a private security advisory on the repository, or contact the
maintainer. Do not post exploit details in public issues.
