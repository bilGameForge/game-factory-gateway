// Zero-dep monotonic ULID (26 chars, Crockford base32): 48-bit ms time + 80-bit randomness.
import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

const encodeTime = (ms) => {
  let s = '';
  for (let i = 0; i < 10; i++) { s = ALPHABET[ms % 32] + s; ms = Math.floor(ms / 32); }
  return s;
};
const encodeRandom = (r) => {
  let s = '';
  for (let i = 0; i < 16; i++) { s = ALPHABET[Number(r & 31n)] + s; r >>= 5n; }
  return s;
};
const MAX80 = (1n << 80n) - 1n;

export function createUlid({ now = Date.now, random = () => BigInt(`0x${randomBytes(10).toString('hex')}`) } = {}) {
  let lastMs = -1, lastRand = 0n;
  return function ulid(ms = now()) {
    if (!Number.isInteger(ms) || ms < 0 || ms >= 2 ** 48) throw new RangeError('ulid: time out of range');
    if (ms <= lastMs) { ms = lastMs; lastRand = (lastRand + 1n) & MAX80; } // monotonic within a process
    else { lastMs = ms; lastRand = random() & MAX80; }
    return encodeTime(ms) + encodeRandom(lastRand);
  };
}
export const ulid = createUlid();
