// Renders a capability's `argv` template + validated input into an argv array. No shell, ever.
// Element forms (see SPEC/02-service-registry.md):
//   "literal"                              fixed argument
//   {pos: "name", optional?, spread?}      positional from input[name]
//   {flag: "--x", from: "name", repeat?, join?: "=", json?}   valued flag; omitted when input[name] is undefined
//   {switch: "--x", from: "name"}          boolean flag; emitted when input[name] === true
//   {modeMap: {fake: [..], offline: [..], real: [..]}}        arguments chosen by the effective mode
//   {json: "name"}                         JSON.stringify(input[name]) as one positional
//   {jsonInput: true}                      JSON.stringify(whole input) as one positional
// Option-injection guard: a string value that starts with "-" is rejected unless the element sets allowDash
// or uses join "=" (then the value cannot be parsed as a separate option).
import { MAX_ARG_BYTES } from './run.mjs';

export class ArgvError extends Error {
  constructor(message, details) { super(message); this.code = 'BAD_INPUT'; this.details = details; }
}

const scalar = (v, where, el) => {
  let s;
  if (typeof v === 'string') s = v;
  else if (typeof v === 'number' && Number.isFinite(v)) s = String(v);
  else if (typeof v === 'boolean') s = String(v);
  else throw new ArgvError(`${where}: value must be a string, number or boolean`, { where });
  if (s.includes('\0')) throw new ArgvError(`${where}: value contains a NUL byte`, { where });
  if (Buffer.byteLength(s) > MAX_ARG_BYTES) throw new ArgvError(`${where}: value too long`, { where });
  if (typeof v === 'string' && s.startsWith('-') && !el.allowDash && el.join !== '=') {
    throw new ArgvError(`${where}: value may not start with "-" (option injection guard)`, { where, value: s.slice(0, 40) });
  }
  return s;
};

export function renderArgv(template, input = {}, { mode } = {}) {
  const out = [];
  for (const el of template) {
    if (typeof el === 'string') { out.push(el); continue; }
    if (el.pos !== undefined) {
      const v = input[el.pos];
      if (v === undefined) { if (el.optional) continue; throw new ArgvError(`missing positional "${el.pos}"`, { field: el.pos }); }
      if (el.spread) { if (!Array.isArray(v)) throw new ArgvError(`${el.pos}: must be an array`, { field: el.pos }); for (const x of v) out.push(scalar(x, el.pos, el)); }
      else out.push(scalar(v, el.pos, el));
    } else if (el.flag !== undefined) {
      const v = input[el.from];
      if (v === undefined || v === null) continue;
      const vals = el.repeat ? (Array.isArray(v) ? v : [v]) : [v];
      for (const x of vals) {
        const s = el.json ? JSON.stringify(x) : scalar(x, el.from, el);
        if (el.join === '=') out.push(`${el.flag}=${s}`); else out.push(el.flag, s);
      }
    } else if (el.switch !== undefined) {
      if (input[el.from] === true) out.push(el.switch);
    } else if (el.modeMap !== undefined) {
      for (const a of el.modeMap[mode] ?? []) out.push(a);
    } else if (el.json !== undefined) {
      const v = input[el.json];
      if (v === undefined) throw new ArgvError(`missing JSON argument "${el.json}"`, { field: el.json });
      out.push(JSON.stringify(v));
    } else if (el.jsonInput === true) {
      out.push(JSON.stringify(input));
    } else throw new ArgvError('unknown argv template element', { element: el });
  }
  return out;
}
