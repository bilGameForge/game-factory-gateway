# 7. Troubleshooting and FAQ

[Root README](../../README.md) · [Manual index](README.md) · prev: [6](06-mechanics-and-events.md)

## Errors you will meet

| You see | Exit | Cause | Fix |
|---|---|---|---|
| `UNKNOWN_SERVICE: no service "x"` | 3 | typo or descriptor not loaded | `gw services`; check `GW_SERVICES_DIR`; project descriptors need `--trust-project` |
| `LOCKED` | 4 | another `gw run` holds `.flx/run-<factory>.lock` | `gw cancel <run>` (the message names it); if no run is active and the message says the holder cannot be verified, remove the lock file |
| `CANCELLED` | 1 | the run was cancelled (Ctrl-C or `gw cancel`) | `mayBill: true` means a provider call may have completed; check, then `gw run ... --resume <run-id>` |
| `IDEMPOTENCY_CONFLICT` | 4 | `--idempotency-key` was used before with a different factory, mode or cap | use a new key |
| `RUN_FAILED` | 1 | a station failed; dependants are `blocked` | `error.details.stations` has each state and code; fix, then `--resume <run-id>` |
| station `failed` with `reason: orphaned` | | the process running it died (crash, `kill -9`) | `gw run ... --resume <run-id>` re-runs it; the call may have billed |
| `CANCEL_REFUSED` | 1 | `gw cancel` cannot prove the lock's pid is the run's process | stop the process yourself, remove the lock |
| `HOST_DENIED` (HTTP 403) | 1 | request `Host` header is not a loopback name or the bound address (DNS rebinding defence) | call it as `127.0.0.1` or `localhost` |
| `BAD_INPUT` on `gw serve --bind` | 2 | non-loopback bind without a token | set `GW_HTTP_TOKEN` (16+ characters) first |
| `UNAUTHORIZED` (HTTP 401) | 1 | `GW_HTTP_TOKEN` is set and the request lacks `Authorization: Bearer <token>` | send the header |
| `FORBIDDEN` over HTTP or MCP | 1 | `exec`/`net` capabilities are not exposed on those surfaces by default | use the CLI, or widen `surfaceRisks` in the policy |
| `SERVICE_DOWN` (from `gw health`) | 1 | command not found | set `<SERVICE>_CMD` or check out the sibling repo |
| `SERVICE_NOT_FOUND` | 3 | spawn `ENOENT` | same |
| `BAD_INPUT` ... `$.goal: required` | 2 | input fails the schema | `gw describe svc.cap` and fix the JSON |
| `BAD_INPUT: value may not start with "-"` | 2 | option-injection guard | pass the value without a leading dash |
| `PATH_DENIED` | 2 | path input outside `roots` | run from the project directory or widen `roots` |
| `APPROVAL_REQUIRED` | 1 | needs an operator grant | add the `--approve` the message prints |
| `BUDGET_REQUIRED` | 2 | billable call without a cap | add `--max-cost <usd>` |
| `BUDGET_EXCEEDED` | 1 | estimate over call/run/factory/day budget | `error.details.scope` says which |
| `MODE_UNSUPPORTED` | 2 | capability does not support the mode | `gw describe` shows `modes` |
| `AMBIGUOUS_ROUTE` | 4 | logical name with several providers | add `routes` to the policy |
| `AMBIGUOUS_CONCEPT` | 4 | alias matches several concepts | use the CURIE |
| `CYCLE` | 2 | factory graph has a cycle | the message names the stations |
| `TASK_FAILED` | 1 | a game-pipeline run had failing stages | see `error.details.native.details` and `error.details.result` |
| `LOOP_DETECTED` | 1 | gateway to subsystem to gateway recursion | break the loop; `maxDepth` defaults to 3 |

## FAQ

**Does `gw` ever spend money by default?** No. The default mode is `fake`, billable calls need a cap, and `real` needs an approval.

**Why is my call denied but nothing in the event log says "failed"?** Denials are events of their own: `gw:policy.denied`, `gw:budget.exceeded` or `gw:approval.requested`. Nothing was spawned, so there is no dispatched/completed pair.

**Can `gw plan` run my factory?** No. It orders and checks; it executes nothing. `gw run` executes it (`gw run --dry-run` returns the plan).

**Why do two stations in my plan show `MODE_UNSUPPORTED` with `--mode real`?** The plan applies one mode to every station. Read-only capabilities such as `audio-build.plan` have no modes, so `real` is unsupported for them.

**Where does spend come from?** From `flx:cost.incurred` events in `.flx/events/gateway.jsonl`. Deleting the file resets run/factory/day budgets; subsystems still enforce their own native cap.

**Why is a native exit 3 from audio-build not exit 3 from `gw`?** In audio-build it means missing credentials; the gateway maps it to `CREDENTIAL_MISSING` (exit 1). Canonical 3 always means not found.

**`npm run verify` fails with a drift message.** `game-factory-lines` changed. Run `node scripts/sync-flx.mjs`, then `npm run verify` again, and commit `vendor/flx/`.

**Where is the spec?** [SPEC/README.md](../../SPEC/README.md). Risks and open questions: [SPEC/13](../../SPEC/13-risks.md).
