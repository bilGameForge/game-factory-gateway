# AGENTS.md

> **Bootstrap first.** Before using Game Factory tools in any game, read the [Game Factory Handbook](https://github.com/bilGameForge/game-factory-handbook#readme) and its [agent instructions](https://github.com/bilGameForge/game-factory-handbook/blob/main/AGENTS.md). Use its catalog to select tools, then follow the local setup instructions.

Instructions for agents working in this repository. Overview for humans: [README.md](README.md). Specification:
[SPEC/README.md](SPEC/README.md).

## Commands

```bash
npm run verify                     # scripts/check.mjs (static checks) + node --test; must pass before every commit
npm run verify:live                # check + test-live/: the real sibling CLIs (GW-INT-*); skips what is not checked out
npm test                           # tests only
node bin/gw services --json        # try the CLI
node scripts/sync-flx.mjs --check  # vendored FLX drift (exit 0 if never synced or lines is absent)
node scripts/sync-flx.mjs          # re-vendor from ../game-factory-lines after lines changes
```

Tests need no network and no Python. Put scratch output outside the repository. The live tests in `test-live/` run
the real subsystem CLIs with a scratch `HOME` and no provider keys, so they never spend; keep it that way.

## Rules that are easy to break

1. **No private material in published files.** No home directories, build-host names, LAN addresses or tokens in
   SPEC, services, schemas, src, scripts, docs or README. Use `{root}/../<sibling>` and environment overrides.
   `scripts/check.mjs` scans for them.
2. **Do not edit sibling repositories** (`../game-factory`, `../game-pipeline`, `../game-factory-lines`, and so on).
   Proposals go in `SPEC/08-integration.md`.
3. **FLX belongs to game-factory-lines.** Never hand-edit `vendor/flx/`; fix it in lines and re-sync. Event types
   must exist in lines' `gw` vocabulary pack; concept tags (`implements[]`) must exist in its `gm` pack.
4. **Zero runtime dependencies.** Node standard library only (Node >= 20, ESM).
5. **No shell.** Commands are argv arrays rendered from validated input. Never build a command string.
6. **Policy is pure.** `src/policy.mjs` decides; it must not spawn, write or read the network.
7. **Never lose native information.** Dialects keep the native exit and code in `error.details.native`. Native
   exit 3 and 4 of audio-build and ai-audio are *not* canonical NOT_FOUND / CONFLICT; map through the tables.
8. **Descriptors are data.** Adding a subsystem is a JSON file in `services/`; code is only for a new output
   convention (a dialect).

## Docs, diagrams and brand

- User and system docs: `docs/` (index `docs/README.md`, manual `docs/usermanual/`). Commands in docs were run for real;
  re-run and re-paste when behaviour changes. `gw run` is built (P2); keep its docs in step with SPEC/05 and re-run the smoke before editing them.
- Diagrams (diagrams-as-code): `docs/diagrams/<area>/NN_name.py`, SVG + PNG beside each. Regenerate with
  `DIAGRAMS_AS_CODE=<checkout> docs/diagrams/render.sh`; `render.sh --lint` must report 0 findings.
- Brand kit: `node tools/brand/gen.mjs` writes `docs/assets/*`, `docs/assets/icons/*` and `assets/logo.*` (PNG needs inkscape).
- No absolute home paths, host names or scratch-volume paths in tracked files (`scripts/check.mjs` and a ripgrep gate scan for them).

## Adding things

- **A service:** `services/<id>.service.json` (file name equals id; see SPEC/02), health check, `exitCodes` that
  match the dialect, secrets limited to `secretsModes`. `npm run verify`.
- **A capability:** add it to the descriptor with `risk`, `inputSchema`, `argv`; billable ones need `cost` and `modes`.
  Tag gameplay capabilities with `implements: ["gm:..."]` (resolved against `vendor/flx/vocab/gm.vocab.json`).
- **A dialect:** `src/dialects/<id>.mjs`, register in `index.mjs` and the schema enum, fixtures in
  `test/fixtures/dialects/<id>.json`, document **every** native and gateway code in
  `SPEC/03-dialects-and-normalisation.md` (test GW-DLG-008 enforces it).
- **A policy check:** `src/policy.mjs`, `SPEC/04-routing-and-policy.md`, a GW-POL test.
- **A CLI command:** `src/cli.mjs`, `SPEC/07-interfaces.md`, a GW-CLI test that checks the envelope and exit code.
- **An event type:** first in lines' `gw` vocab; then `src/gateway.mjs`, `SPEC/06-observability.md`, and make sure
  GW-FLX-008 (vendored validator) still passes.

## Conventions

- 2-space indent, single quotes, semicolons, ES modules.
- Test ids are `GW-<AREA>-<nnn>` at the start of the test title and **must** be listed in
  `SPEC/10-test-plan.md` (check.mjs fails otherwise). Do not renumber existing ids.
- Output contract everywhere: `{ok,data,error,next}` and exit codes 0..4.
- Default mode is `fake`; never make `real` the default, and never log a secret.
