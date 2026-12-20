#!/usr/bin/env node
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
