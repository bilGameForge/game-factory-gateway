import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after } from 'node:test';
import { loadRegistry, GW_ROOT } from '../src/registry.mjs';
import { createGateway } from '../src/gateway.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, 'fixtures');
export const FAKE = join(FIXTURE_DIR, 'fake-service.mjs');
export const ROOT = GW_ROOT;
export const tmp = (prefix = 'gw-') => { const d = mkdtempSync(join(tmpdir(), prefix)); after(() => rmSync(d, { recursive: true, force: true })); return d; };
export const fakeEnv = (extra = {}) => ({ PATH: process.env.PATH, HOME: process.env.HOME, FAKE_SERVICE_CMD: JSON.stringify([process.execPath, FAKE]), ...extra });
export const fakeRegistry = () => loadRegistry({ dirs: [{ path: join(FIXTURE_DIR, 'services'), trust: 'builtin' }] });
export function fakeGateway({ policy = {}, env = {}, events = true, cwd, ...rest } = {}) {
  const dir = cwd ?? tmp();
  return { dir, gw: createGateway({ registry: fakeRegistry(), policyDoc: { gw: 1, ...policy }, cwd: dir, env: fakeEnv(env), events, ...rest }) };
}
