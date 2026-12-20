# 3. Calling and results

[Root README](../../README.md) · [Manual index](README.md) · prev: [2](02-services-and-capabilities.md) · next: [4. Safety, policy and budgets](04-safety-policy-and-budgets.md)

## Making a call

```sh
gw call <service>.<capability> --input '{"key":"value"}'     # or --input @input.json
```

Input is validated against the capability's schema before anything runs; a mistake is `BAD_INPUT` (exit 2) with the JSON path
of the problem, for example `$.goal: required`. Values are placed into an argv array as single arguments (no shell),
and a value starting with `-` is rejected so it cannot become a flag.

## Modes

| Mode | Meaning | Cost |
|---|---|---|
| `fake` (default) | the subsystem's deterministic stub | free, offline |
| `offline` | real local computation, no network | free |
| `real` | providers and money | needs `--approve` and `--max-cost` |

A capability that does not support the mode is `MODE_UNSUPPORTED` (for example `audio-build.build` is `real` only).

## The result envelope

![Request lifecycle](../diagrams/flow/04_request_lifecycle.svg)

Whatever the subsystem printed, you get:

```json
{ "ok": true, "data": { "result": { }, "call": { "mode": "fake", "native": { "dialect": "gp", "exit": 0 } } },
  "error": null, "next": ["..."] }
```

On failure `ok` is `false`, `data` is `null`, and `error` is `{code, message, details}`. `error.details.native` always has what
the subsystem really said.

## Exit codes

0 ok · 1 failed · 2 bad usage or input · 3 not found · 4 conflict. Full list with typical codes: [running.md](../running.md#exit-codes).

## Dialects

![Dialect normalisation](../diagrams/flow/06_dialect_normalisation.svg)

Subsystems disagree about output. `gf` and `gp` print the envelope; `ab` prints bare JSON; `aa` prints errors on stderr.
Their exit codes 3 and 4 do not mean "not found" and "conflict" in `ab` and `aa` (credentials missing, content
filtered / backend unavailable). The dialect adapters map every native code through a table, so `exit 3` from `gw` always
means "something you named does not exist". `BUDGET` from game-pipeline is renamed `BUDGET_EXCEEDED`. The tables are in
[SPEC/03](../../SPEC/03-dialects-and-normalisation.md).

## Secrets in output

Everything leaving a dialect is redacted: `AIza...` keys, `sk-...`, `gh*_...` tokens, `Bearer ...`, `?key=` values and the
verbatim value of known secret environment variables. Stderr is kept only as a 1500-character redacted tail.
