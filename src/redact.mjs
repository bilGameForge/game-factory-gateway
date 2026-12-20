// Secret redaction applied to everything the gateway returns or persists (envelopes, events, logs).
const MARK = '***REDACTED***';
const PATTERNS = [
  [/AIza[0-9A-Za-z_-]{20,}/g, MARK],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, MARK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MARK],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, MARK],
  [/(Bearer\s+)[^\s"']+/gi, `$1${MARK}`],
  [/(x-goog-api-key:\s*)[^\s"']+/gi, `$1${MARK}`],
  [/([?&](?:key|api_key|apikey|access_token|token)=)[^&\s"']+/gi, `$1${MARK}`],
  [/((?:api[_-]?key|secret|token|password|passwd)["']?\s*[:=]\s*["']?)[^\s"',}&]{6,}/gi, `$1${MARK}`],
];
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

/** Values of env vars that look like secrets (length >= 8) so they can be scrubbed verbatim. */
export function secretValuesFromEnv(env = process.env) {
  return Object.entries(env).filter(([k, v]) => SECRET_NAME.test(k) && typeof v === 'string' && v.length >= 8).map(([, v]) => v);
}

export function redact(text, { env = process.env, extra = [] } = {}) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  const values = [...secretValuesFromEnv(env), ...extra].filter((v) => typeof v === 'string' && v.length >= 4);
  for (const v of values.sort((a, b) => b.length - a.length)) out = out.split(v).join(MARK);
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function redactDeep(value, opts) {
  if (typeof value === 'string') return redact(value, opts);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, opts));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, opts)]));
  return value;
}
export const REDACTED = MARK;
