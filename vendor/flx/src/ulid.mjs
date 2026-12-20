// ULID helpers (Crockford base32, 26 chars: 10 time + 16 random). Zero deps.
import { createHash, randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const TIME_LEN = 10;
const RAND_LEN = 16;
const MAX_TIME = 2 ** 48 - 1;

export const isUlid = (s) => typeof s === 'string' && ULID_RE.test(s);

export function encodeTime(ms) {
  if (!Number.isInteger(ms) || ms < 0 || ms > MAX_TIME) throw new RangeError(`ulid time out of range: ${ms}`);
  let out = '';
  let n = ms;
  for (let i = 0; i < TIME_LEN; i++) {
    out = ALPHABET[n % 32] + out;
    n = Math.floor(n / 32);
  }
  return out;
}

export function decodeTime(id) {
  if (!isUlid(id)) throw new TypeError(`not a ULID: ${id}`);
  let ms = 0;
  for (let i = 0; i < TIME_LEN; i++) ms = ms * 32 + ALPHABET.indexOf(id[i]);
  return ms;
}

function randomChars(bytes) {
  // 16 chars = 80 bits = 10 bytes
  let bits = 0n;
  for (let i = 0; i < 10; i++) bits = (bits << 8n) | BigInt(bytes[i]);
  let out = '';
  for (let i = 0; i < RAND_LEN; i++) {
    out = ALPHABET[Number(bits & 31n)] + out;
    bits >>= 5n;
  }
  return out;
}

let lastTime = -1;
let lastRand = null;

function incrementRand(rand) {
  const chars = rand.split('');
  for (let i = chars.length - 1; i >= 0; i--) {
    const idx = ALPHABET.indexOf(chars[i]);
    if (idx < 31) {
      chars[i] = ALPHABET[idx + 1];
      return chars.join('');
    }
    chars[i] = ALPHABET[0];
  }
  throw new RangeError('ulid random overflow');
}

/** Monotonic ULID generator: ids created in the same ms by one process sort in creation order. */
export function ulid(ms = Date.now()) {
  if (ms <= lastTime && lastRand) {
    lastRand = incrementRand(lastRand);
    return encodeTime(lastTime) + lastRand;
  }
  lastTime = ms;
  lastRand = randomChars(randomBytes(10));
  return encodeTime(ms) + lastRand;
}

/**
 * Deterministic ULID for adapters: same (ms, seed) -> same id, so re-running an adapter is idempotent.
 * Randomness comes from sha256(seed). Different seeds collide with probability 2^-80 per ms.
 */
export function deterministicUlid(ms, seed) {
  const h = createHash('sha256').update(String(seed)).digest();
  return encodeTime(ms) + randomChars(h.subarray(0, 10));
}

/** ISO-8601 UTC with exactly 3 fractional digits and a Z suffix. */
export const isoZ = (ms) => new Date(ms).toISOString();

export const T_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function parseT(t) {
  if (typeof t !== 'string' || !T_RE.test(t)) return NaN;
  const ms = Date.parse(t);
  return Number.isNaN(ms) || isoZ(ms) !== t ? NaN : ms;
}
