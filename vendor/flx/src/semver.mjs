// Minimal semver: parse, compare, and ranges "*", "1.2.3", ">=1.2.3", "^1.2.3", "~1.2.3".
const RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function parse(v) {
  const m = RE.exec(v);
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || null };
}

export function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) throw new TypeError(`bad semver: ${!x ? a : b}`);
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

export function satisfies(version, range) {
  const v = parse(version);
  if (!v) return false;
  if (range === '*') return true;
  const m = /^([\^~>=]*)(\d+\.\d+\.\d+)$/.exec(range);
  if (!m) return false;
  const [, op, base] = m;
  const b = parse(base);
  const c = compare(version, base);
  if (op === '' || op === '=') return c === 0;
  if (op === '>=') return c >= 0;
  if (op === '~') return c >= 0 && v.major === b.major && v.minor === b.minor;
  if (op === '^') {
    if (c < 0) return false;
    if (b.major > 0) return v.major === b.major;
    if (b.minor > 0) return v.major === 0 && v.minor === b.minor;
    return v.major === 0 && v.minor === 0 && v.patch === b.patch;
  }
  return false;
}
