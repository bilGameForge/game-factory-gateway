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

const decode = (id) => {
  let ms = 0, r = 0n;
  for (let i = 0; i < 10; i++) ms = ms * 32 + ALPHABET.indexOf(id[i]);
  for (let i = 10; i < 26; i++) r = (r << 5n) | BigInt(ALPHABET.indexOf(id[i]));
  return { ms, r };
};

/**
 * Monotonic within one generator: ids it makes sort in creation order. Share one generator between emitters that
 * write the same log (createGateway's fork does), and call advancePast(id) before appending to events written by
 * another generator (gw run --resume does), so new ids sort after the old ones even within the same millisecond.
 */
export function createUlid({ now = Date.now, random = () => BigInt(`0x${randomBytes(10).toString('hex')}`) } = {}) {
  let lastMs = -1, lastRand = 0n;
  function ulid(ms = now()) {
    if (!Number.isInteger(ms) || ms < 0 || ms >= 2 ** 48) throw new RangeError('ulid: time out of range');
    if (ms <= lastMs) {
      if (lastRand === MAX80) { lastMs += 1; lastRand = 0n; } else lastRand += 1n; // never wrap: overflow moves to the next ms
      ms = lastMs;
    } else { lastMs = ms; lastRand = random() & MAX80; }
    return encodeTime(ms) + encodeRandom(lastRand);
  }
  ulid.advancePast = (id) => {
    if (typeof id !== 'string' || !ULID_RE.test(id)) return;
    const d = decode(id);
    if (d.ms > lastMs || (d.ms === lastMs && d.r > lastRand)) { lastMs = d.ms; lastRand = d.r; }
  };
  return ulid;
}
export const ulid = createUlid();
