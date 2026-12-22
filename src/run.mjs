// Process runner: argv arrays only (never a shell), hard timeout, output caps, scrubbed environment.
import { spawn } from 'node:child_process';

const BASE_ENV = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TEMP', 'TMP', 'USER', 'LOGNAME', 'TERM', 'NO_COLOR', 'SYSTEMROOT'];
const BASE_PREFIX = ['XDG_'];
export const MAX_ARG_BYTES = 32768;
// Well under Linux ARG_MAX (2 MiB shared with the environment), so oversized input is BAD_INPUT, not spawn E2BIG.
export const MAX_ARGV_ITEMS = 4096;
export const MAX_ARGV_TOTAL_BYTES = 1 << 20;

/** Child environment: base allowlist + descriptor `pass` names + `secrets` names (only if allowSecrets) + extra. */
export function scrubEnv(parent = process.env, { pass = [], secrets = [], allowSecrets = false, extra = {} } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(parent)) {
    if (typeof v !== 'string') continue;
    if (BASE_ENV.includes(k) || BASE_PREFIX.some((p) => k.startsWith(p)) || pass.includes(k) || (allowSecrets && secrets.includes(k))) out[k] = v;
  }
  return { ...out, ...extra };
}

/** Reject argv that could not be passed safely (non-string, NUL, empty program, oversize). Returns string|null. */
export function argvProblem(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return 'argv must be a non-empty array';
  if (argv.length > MAX_ARGV_ITEMS) return `argv has ${argv.length} arguments (max ${MAX_ARGV_ITEMS})`;
  let total = 0;
  for (const [i, a] of argv.entries()) {
    if (typeof a !== 'string') return `argv[${i}] is not a string`;
    if (a.includes('\0')) return `argv[${i}] contains a NUL byte`;
    const n = Buffer.byteLength(a);
    if (n > MAX_ARG_BYTES) return `argv[${i}] exceeds ${MAX_ARG_BYTES} bytes`;
    total += n + 1;
  }
  if (total > MAX_ARGV_TOTAL_BYTES) return `argv totals ${total} bytes (max ${MAX_ARGV_TOTAL_BYTES})`;
  if (!argv[0]) return 'argv[0] is empty';
  return null;
}

/**
 * runCommand({argv, cwd, env, timeoutMs, maxBytes, killGraceMs, signal, stdin})
 * -> {exitCode, signal, stdout, stderr, timedOut, aborted, truncated, spawnError, durationMs}
 * Never rejects for process failures; spawnError = {code,message} when the program could not start.
 */
export function runCommand({ argv, cwd, env, timeoutMs = 600_000, maxBytes = 16 << 20, killGraceMs = 2000, signal, stdin } = {}) {
  const bad = argvProblem(argv);
  const started = Date.now();
  if (bad) return Promise.resolve({ exitCode: null, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, truncated: false, spawnError: { code: 'EARGV', message: bad }, durationMs: 0 });
  return new Promise((resolve) => {
    const res = { exitCode: null, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, truncated: false, spawnError: null, durationMs: 0 };
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch (err) { res.spawnError = { code: err.code ?? 'ESPAWN', message: err.message }; res.durationMs = Date.now() - started; resolve(res); return; }
    let size = 0, finished = false, killTimer, hardTimer;
    const kill = (sig) => { try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* already gone */ } };
    const stop = () => { kill('SIGTERM'); killTimer = setTimeout(() => kill('SIGKILL'), killGraceMs); };
    const take = (key) => (chunk) => {
      if (res.truncated) return;
      size += chunk.length;
      if (size > maxBytes) { res.truncated = true; stop(); return; }
      res[key] += chunk.toString('utf8');
    };
    child.stdout.on('data', take('stdout'));
    child.stderr.on('data', take('stderr'));
    if (stdin !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(stdin); }
    child.on('error', (err) => { res.spawnError = { code: err.code ?? 'ESPAWN', message: err.message }; });
    hardTimer = setTimeout(() => { res.timedOut = true; stop(); }, timeoutMs);
    const onAbort = () => { res.aborted = true; stop(); };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    child.on('close', (code, sig) => {
      if (finished) return; finished = true;
      clearTimeout(hardTimer); clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      res.exitCode = code; res.signal = sig; res.durationMs = Date.now() - started;
      resolve(res);
    });
  });
}
