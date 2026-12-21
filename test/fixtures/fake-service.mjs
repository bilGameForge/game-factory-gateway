#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
// Fake subsystem for gateway tests. argv[2] = behaviour. Speaks the game-pipeline envelope dialect.
const [, , behaviour, ...rest] = process.argv;
const env = (data, ok = true, error = null) => JSON.stringify({ ok, data, error, next: [] });
const out = (s) => process.stdout.write(`${s}\n`);
switch (behaviour) {
  case 'echo': // returns its own argv so tests can assert exact argv construction
    out(env({ argv: rest, cwd: process.cwd(), mode: rest.includes('--real') ? 'real' : rest.includes('--fake') ? 'fake' : 'n/a' }));
    break;
  case 'estimate': // cost estimator: estimated_cost_usd from the first arg
    out(env({ estimated_cost_usd: Number(rest[0] ?? 0) }));
    break;
  case 'spend': // billable run: reports spent_usd
    out(env({ spent_usd: 0.75, stages: { a: { status: 'BUILT' }, b: { status: 'CACHED' } } }));
    break;
  case 'notfound':
    out(env(null, false, { code: 'NOT_FOUND', message: 'nothing here' }));
    process.exitCode = 3;
    break;
  case 'flaky': { // flaky <counter-file> <failures>: fails retryably (TRANSIENT) while the call count is <= failures; the file counts executions
    let n = 0; try { n = Number(readFileSync(rest[0], 'utf8')) || 0; } catch { /* first call */ }
    writeFileSync(rest[0], String(++n));
    if (n <= Number(rest[1] ?? 0)) { out(env(null, false, { code: 'TRANSIENT', message: `flaky failure ${n}` })); process.exitCode = 1; } else out(env({ calls: n }));
    break;
  }
  case 'cached': // a subsystem that reports every stage as a cache hit (gp stage CACHED)
    out(env({ stages: { a: { status: 'CACHED' } } }));
    break;
  case 'listing': // a subsystem's capability listing, read from the file named by FAKE_LISTING
    out(JSON.stringify(JSON.parse(readFileSync(process.env.FAKE_LISTING, 'utf8'))));
    break;
  case 'garbage':
    out('this is not json');
    break;
  case 'sleep':
    setTimeout(() => out(env({ slept: true })), Number(rest[0] ?? 5000));
    break;
  case 'env': // which env vars are visible to the child
    out(env({ keys: Object.keys(process.env).sort(), secret: process.env.FAKE_SECRET ?? null, corr: process.env.GW_CORRELATION_ID ?? null, depth: process.env.GW_DEPTH ?? null }));
    break;
  case 'leak': // prints a secret-looking value; the gateway must redact it
    out(env({ note: `key=AIzaSyA1234567890abcdefghijklmnop and Bearer abcdef123456789` }));
    break;
  case 'big':
    process.stdout.write('x'.repeat(5 * 1024 * 1024));
    break;
  default:
    process.stderr.write(`unknown behaviour ${behaviour}\n`);
    process.exitCode = 2;
}
