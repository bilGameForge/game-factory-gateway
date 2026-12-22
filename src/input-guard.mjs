// Hostile-input guard applied to every capability input before schema validation (GW-SEC-002, threat T-17).
// Walks iteratively so a deeply nested value cannot overflow the stack of the walker itself.
//   __proto__ keys anywhere, and constructor objects carrying a prototype key, are refused: they are inert in the
//   gateway (inputs are copied with spread / fromEntries) but would reach a subsystem through {json}/{jsonInput}.
export const MAX_INPUT_BYTES = 1 << 20; // shared cap: HTTP body, MCP stdin line, CLI --input
export const MAX_INPUT_DEPTH = 64;
export const MAX_INPUT_NODES = 100_000;

const at = (path, k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? `${path}.${k}` : `${path}[${JSON.stringify(k)}]`);

/** Returns null, or {message, path} for the first problem found. */
export function inputProblem(value, { maxDepth = MAX_INPUT_DEPTH, maxNodes = MAX_INPUT_NODES } = {}) {
  const stack = [[value, '$', 0]];
  let nodes = 0;
  while (stack.length) {
    const [v, path, depth] = stack.pop();
    if (++nodes > maxNodes) return { message: `input has more than ${maxNodes} values`, path };
    if (!v || typeof v !== 'object') continue;
    if (depth >= maxDepth) return { message: `input nests deeper than ${maxDepth} levels`, path };
    if (Array.isArray(v)) { for (let i = v.length - 1; i >= 0; i--) stack.push([v[i], `${path}[${i}]`, depth + 1]); continue; }
    for (const k of Object.keys(v)) {
      if (k === '__proto__') return { message: 'input may not contain a "__proto__" key', path: at(path, k) };
      if (k === 'constructor' && v[k] && typeof v[k] === 'object' && Object.hasOwn(v[k], 'prototype')) return { message: 'input may not contain constructor.prototype', path: at(path, k) };
      stack.push([v[k], at(path, k), depth + 1]);
    }
  }
  return null;
}
