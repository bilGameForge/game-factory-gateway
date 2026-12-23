// Shared harness for the live integration tests (GW-INT-*): the real subsystem CLIs, run through the gateway.
// A service whose command does not resolve (no sibling checkout, no <SERVICE>_CMD, not on PATH) or whose launcher
// is missing skips its tests. Children get a scratch HOME and no provider keys, so a test can never reach a paid
// API: every billable path either runs a free provider or fails on the missing credential.
import { existsSync, mkdirSync, writeFileSync, cpSync, readFileSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadRegistry, resolveCommand, findOnPath, GW_ROOT } from '../src/registry.mjs';
import { createGateway } from '../src/gateway.mjs';
import { tmp } from '../test/helpers.mjs';

export const SIBLINGS = resolve(GW_ROOT, '..');
export const registry = loadRegistry({ dirs: [{ path: join(GW_ROOT, 'services'), trust: 'builtin' }] });
export const TIMEOUT = 300_000;

const OVERRIDES = ['GAME_FACTORY_CMD', 'GAME_PIPELINE_CMD', 'AUDIO_BUILD_CMD', 'AI_AUDIO_CMD'];
let uvCache;
function uvCacheDir() {
  if (uvCache !== undefined) return uvCache;
  if (process.env.UV_CACHE_DIR) return (uvCache = process.env.UV_CACHE_DIR);
  const r = findOnPath('uv') ? spawnSync('uv', ['cache', 'dir'], { encoding: 'utf8' }) : null;
  return (uvCache = r?.status === 0 ? r.stdout.trim() : null);
}

/** Child environment: PATH, a scratch HOME, the shared uv cache, and any <SERVICE>_CMD overrides. No secrets. */
export function liveEnv(home) {
  const env = { PATH: process.env.PATH, HOME: home, LANG: process.env.LANG ?? 'C.UTF-8' };
  const cache = uvCacheDir();
  if (cache) env.UV_CACHE_DIR = cache;
  for (const k of OVERRIDES) if (process.env[k]) env[k] = process.env[k];
  return env;
}

/** false when the service's command resolves to a launcher that exists, else the skip reason. */
export function skipReason(id) {
  const svc = registry.get(id);
  if (!svc) return `no ${id} descriptor`;
  const cmd = resolveCommand(svc, { env: liveEnv(process.env.HOME) });
  if (!cmd) return `${id}: no command (set ${svc.command.env} or check out the sibling repo)`;
  const prog = cmd.argv[0];
  const found = isAbsolute(prog) || prog.includes('/') ? existsSync(prog) : findOnPath(prog);
  return found ? false : `${id}: launcher "${prog}" not found (${cmd.source})`;
}

/** A gateway over the builtin descriptors, rooted in a fresh scratch project with its own HOME. */
export function liveGateway({ prefix = 'gw-live-', home: homeSetup } = {}) {
  const dir = tmp(prefix);
  const home = join(dir, '.home');
  mkdirSync(home, { recursive: true });
  homeSetup?.(home);
  const cwd = join(dir, 'project');
  mkdirSync(cwd, { recursive: true });
  const gw = createGateway({ registry, policyDoc: { gw: 1 }, cwd, env: liveEnv(home), events: true });
  return { gw, cwd, home };
}

export const events = (cwd) => {
  const f = join(cwd, '.flx', 'events', 'gateway.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

/** Copy a fixture tree out of a sibling checkout; null when the sibling (or that path) is absent. */
export function siblingFixture(repo, rel, dest, { filter } = {}) {
  const src = join(SIBLINGS, repo, rel);
  if (!existsSync(src)) return null;
  cpSync(src, dest, { recursive: true, filter });
  return dest;
}

export const write = (file, text) => { mkdirSync(resolve(file, '..'), { recursive: true }); writeFileSync(file, text); };

export const uvSiblingSkip = (repo) => (!existsSync(join(SIBLINGS, repo, 'pyproject.toml')) ? `no ${repo} sibling checkout` : !findOnPath('uv') ? 'uv is not on PATH' : false);

/** Run a Python one-liner in a uv sibling project and parse its JSON stdout (throws if it fails). */
export function uvPython(repo, code) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  if (uvCacheDir()) env.UV_CACHE_DIR = uvCacheDir();
  const r = spawnSync('uv', ['run', '--quiet', '--project', join(SIBLINGS, repo), 'python', '-c', code], { encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`${repo}: python exited ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
