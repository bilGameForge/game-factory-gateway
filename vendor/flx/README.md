# vendor/flx

A pinned, hashed copy of the canonical **FLX `flx/1`** schemas, vocabulary packs and validator.
The source of truth is the sibling repo **game-factory-lines** (it owns the format). Nothing in this directory
is edited by hand.

```
vendor/flx/
  MANIFEST.json   source name, lines version and commit, sha256 of every vendored file
  schemas/        flx.event / flx.factory / flx.record / flx.state / flx.game / flx.vocab / flx.lock (+ jsonld context)
  vocab/          flx, gf, gp, ab, aa, fm, gw, gm packs
  src/            validate.mjs and the zero-dependency helpers it imports
```

## Commands

```sh
node scripts/sync-flx.mjs                 # copy from ../game-factory-lines and rewrite MANIFEST.json
node scripts/sync-flx.mjs --check         # drift check (exit 1 on drift; exit 0 when lines is not checked out)
node scripts/sync-flx.mjs --check --strict   # also fail when never synced
node scripts/sync-flx.mjs --from DIR      # use another checkout of lines
```

`npm run verify` runs the non-strict drift check, so a stale or hand-edited copy fails the build, while a
machine without the sibling repo still passes.

## How the gateway uses it

* **Tests** (`GW-FLX-008`) pass every event type the gateway emits through the vendored `validateEvents`, so the
  gateway cannot drift from the canonical `gw` vocabulary (`gw:job.dispatched`, `gw:job.completed`,
  `gw:policy.denied`, `gw:budget.exceeded`, `gw:approval.requested`, `gw:approval.granted`).
* **Runtime** still uses the small local shape check in `src/flx-emit.mjs`, so `gw` has no runtime dependency on
  this directory. Wiring the full validator into `emit()` is a P1 roadmap item (`SPEC/11-roadmap.md`).
* **Planned:** the `gm` vocabulary pack (mechanics taxonomy) feeds concept hierarchy expansion for
  `gw mechanics` (P3).

## Change policy

If something in here is wrong, fix it in game-factory-lines and re-sync. Never patch the copy.
