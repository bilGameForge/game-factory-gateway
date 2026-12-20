# 1. Getting started

[Root README](../../README.md) · [Manual index](README.md) · next: [2. Services and capabilities](02-services-and-capabilities.md)

## What `gw` is

The game factory has several subsystems with their own CLIs: **game-factory**, **game-pipeline**, **audio-build** and
**ai-audio**. `gw` is a thin front door for all of them. It does not replace them; it launches their CLIs for you and
gives you the same safety rules, the same result format and the same event log every time.

![Mesh view](../diagrams/system/02_mesh_view.svg)

Mental model: **service** (a subsystem) has **capabilities** (things it can do, such as `plan` or `run`). You call
`service.capability` with a JSON **input**. The gateway checks **policy**, runs the subsystem, normalises the answer
to `{ok,data,error,next}`, and records **FLX events**.

## Set up

Follow [GETTING_STARTED.md](../GETTING_STARTED.md): Node 20+, clone, `npm run verify`. There is nothing to install.

## Your first three commands

```sh
node bin/gw services              # which subsystems are registered
node bin/gw describe game-pipeline.plan
node bin/gw health                # which can actually be started here
```

Every command ends with a `next:` line suggesting what to do next. Add `--json` to get the machine-readable envelope.

## Safe by default

Calls run in `fake` mode (the subsystem's free, deterministic stub). `real` mode spends money and needs
`--approve` and `--max-cost`. You cannot spend money by accident. See [chapter 4](04-safety-policy-and-budgets.md).

## What is not built yet

Non-CLI service kinds and the fuzz tests are planned ([roadmap](../../SPEC/11-roadmap.md)). `gw run` (executing a whole
factory graph, see [chapter 5](05-planning-factories.md#gw-run)), `gw serve` and `gw mcp` are built (see
[Running](../running.md#http-and-mcp-surfaces)).
What exists: `services`, `mechanics`, `describe`, `call`, `health`, `plan`, `run`, `cancel`, `sync-capabilities`.
