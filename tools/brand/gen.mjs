#!/usr/bin/env node
// Generates the game-factory-gateway brand kit: docs/assets/{logo,icon,social}.svg, assets/logo.svg, docs/assets/icons/icon-*.svg, then PNGs via inkscape.
// Usage: node tools/brand/gen.mjs [--no-png]
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const C = { bg: '#070d1c', bg2: '#0b1530', cy: '#00e5ff', sky: '#38bdf8', gn: '#00ff9d', mg: '#ff4fd8', am: '#ffb02e', tx: '#e6f4ff', dim: '#7aa2c8' };
const MONO = "'JetBrains Mono','DejaVu Sans Mono','Menlo','Consolas',monospace";
const f = (n) => +n.toFixed(2);

const defs = `<defs>
  <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <filter id="tglow" x="-10%" y="-20%" width="120%" height="140%"><feGaussianBlur stdDeviation="1.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <linearGradient id="bgg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.bg2}"/><stop offset="1" stop-color="${C.bg}"/></linearGradient>
  <linearGradient id="top" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7ff6ff"/><stop offset="1" stop-color="${C.cy}"/></linearGradient>
  <linearGradient id="left" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.gn}"/><stop offset="1" stop-color="#00a86b"/></linearGradient>
  <linearGradient id="right" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.mg}"/><stop offset="1" stop-color="#9a1f86"/></linearGradient>
</defs>`;

const hex = (cx, cy, r, rot = -90) => Array.from({ length: 6 }, (_, i) => { const a = (rot + i * 60) * Math.PI / 180; return `${f(cx + r * Math.cos(a))},${f(cy + r * Math.sin(a))}`; }).join(' ');
function gearPath(cx, cy, rOut, rIn, teeth) { // trapezoid teeth
  const pts = [], step = 2 * Math.PI / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2;
    for (const [da, r] of [[-0.30, rIn], [-0.17, rOut], [0.17, rOut], [0.30, rIn]]) pts.push([cx + r * Math.cos(a + da * step * 1.6), cy + r * Math.sin(a + da * step * 1.6)]);
  }
  return 'M' + pts.map((p) => `${f(p[0])},${f(p[1])}`).join('L') + 'Z';
}
function cube(cx, cy, s) { // isometric cube, s = edge to vertex
  const dx = s * Math.cos(Math.PI / 6), dy = s / 2;
  const T = [[cx, cy - s], [cx + dx, cy - dy], [cx, cy], [cx - dx, cy - dy]], L = [[cx - dx, cy - dy], [cx, cy], [cx, cy + s], [cx - dx, cy + dy]], R = [[cx, cy], [cx + dx, cy - dy], [cx + dx, cy + dy], [cx, cy + s]];
  const P = (a) => a.map((p) => `${f(p[0])},${f(p[1])}`).join(' ');
  return `<polygon points="${P(L)}" fill="url(#left)"/><polygon points="${P(R)}" fill="url(#right)"/><polygon points="${P(T)}" fill="url(#top)"/><g fill="none" stroke="${C.bg}" stroke-width="${f(s / 22)}" stroke-linejoin="round" opacity=".7"><polygon points="${P(T)}"/><polygon points="${P(L)}"/><polygon points="${P(R)}"/></g>`;
}
// emblem centred on (cx,cy) with outer hexagon radius R: mesh router = hub node with 6 spokes
function emblem(cx, cy, R) {
  const k = R / 190, sw = (w) => f(w * k);
  const pt = (i, r) => { const a = (-90 + i * 60) * Math.PI / 180; return [f(cx + r * k * Math.cos(a)), f(cy + r * k * Math.sin(a))]; };
  const ring = Array.from({ length: 6 }, (_, i) => pt(i, 100));
  const spokes = ring.map(([x, y]) => `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}"/>`).join('');
  const rim = ring.map(([x, y], i) => { const [x2, y2] = ring[(i + 1) % 6]; return `<line x1="${x}" y1="${y}" x2="${x2}" y2="${y2}"/>`; }).join('');
  const cols = [C.cy, C.gn, C.mg, C.am, C.cy, C.gn];
  const nodes = ring.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${sw(15)}" fill="${C.bg}" stroke="${cols[i]}" stroke-width="${sw(6)}"/>`).join('');
  return `<g filter="url(#glow)">
    <polygon points="${hex(cx, cy, R)}" fill="url(#bgg)" stroke="${C.sky}" stroke-width="${sw(6)}" stroke-linejoin="round"/>
    <polygon points="${hex(cx, cy, R * 0.86, -60)}" fill="none" stroke="${C.cy}" stroke-width="${sw(3)}" stroke-dasharray="${sw(14)} ${sw(9)}" opacity=".6"/>
    <g stroke="${C.sky}" stroke-width="${sw(3)}" opacity=".35" stroke-linecap="round">${rim}</g>
    <g stroke="${C.sky}" stroke-width="${sw(6)}" stroke-linecap="round">${spokes}</g>
    ${nodes}
    <circle cx="${cx}" cy="${cy}" r="${sw(40)}" fill="${C.bg}" stroke="${C.sky}" stroke-width="${sw(7)}"/>
    <circle cx="${cx}" cy="${cy}" r="${sw(20)}" fill="url(#top)"/>
  </g>`;
}
const svg = (w, h, body, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" ${extra}>\n${defs}\n${body}\n</svg>\n`;
const grid = (w, h, step, op = 0.07) => { let d = ''; for (let x = 0; x <= w; x += step) d += `M${x},0V${h}`; for (let y = 0; y <= h; y += step) d += `M0,${y}H${w}`; return `<path d="${d}" stroke="${C.cy}" stroke-width="1" opacity="${op}" fill="none"/>`; };

// ---- square icon (no text) ----
const iconSvg = svg(512, 512, `<rect width="512" height="512" rx="96" fill="url(#bgg)"/>${grid(512, 512, 32)}<rect x="6" y="6" width="500" height="500" rx="90" fill="none" stroke="${C.cy}" stroke-width="4" opacity=".6"/>${emblem(256, 256, 190)}`);

// ---- conveyor strip with little cubes ----
function conveyor(x, y, w) {
  let s = `<rect x="${x}" y="${y}" width="${w}" height="10" rx="5" fill="${C.bg2}" stroke="${C.sky}" stroke-width="2"/>`;
  for (let i = 0; i < w / 22; i++) s += `<line x1="${x + 10 + i * 22}" y1="${y + 2}" x2="${x + 4 + i * 22}" y2="${y + 8}" stroke="${C.sky}" stroke-width="2" opacity=".6"/>`;
  const cols = [['url(#left)'], ['url(#right)'], ['url(#top)']];
  for (let i = 0, cx = x + 40; cx < x + w - 24; i++, cx += 110) s += `<g transform="translate(${cx} ${y - 4})"><polygon points="-12,-10 0,-17 12,-10 12,2 0,9 -12,2" fill="${cols[i % 3][0]}" stroke="${C.bg}" stroke-width="1.5" stroke-linejoin="round"/></g>`;
  return s;
}
const chip = (x, y, t, col) => `<g><rect x="${x}" y="${y}" width="${t.length * 13 + 24}" height="30" rx="8" fill="${C.bg}" stroke="${col}" stroke-width="2"/><text x="${x + 12}" y="${y + 21}" font-family="${MONO}" font-size="16" font-weight="700" fill="${col}" letter-spacing="1.5">${t}</text></g>`;

// ---- hero banner 1200x360 ----
const heroSvg = svg(1200, 360, `<rect width="1200" height="360" fill="url(#bgg)"/>${grid(1200, 360, 40)}
${emblem(190, 170, 132)}
<text x="360" y="150" font-family="${MONO}" font-size="84" font-weight="800" fill="${C.tx}" letter-spacing="6" filter="url(#tglow)">GATEWAY</text>
<text x="360" y="222" font-family="${MONO}" font-size="62" font-weight="800" fill="${C.sky}" letter-spacing="4" filter="url(#tglow)">game-factory</text>
<text x="364" y="268" font-family="${MONO}" font-size="19" fill="${C.dim}" letter-spacing="1.5">one registry · one envelope · one policy · one event stream</text>
${chip(364, 288, 'REGISTRY', C.sky)}${chip(502, 288, 'DIALECTS', C.gn)}${chip(654, 288, 'POLICY', C.am)}${chip(770, 288, 'FLX', C.mg)}
${conveyor(870, 330, 300)}
<g opacity=".9"><text x="1170" y="64" text-anchor="end" font-family="${MONO}" font-size="15" fill="${C.dim}" letter-spacing="2">game-factory · game-pipeline · audio-build · ai-audio</text>
<text x="1170" y="90" text-anchor="end" font-family="${MONO}" font-size="15" fill="${C.gn}" letter-spacing="2">{ok,data,error,next} · exit 0..4</text></g>`);

// ---- social card 1280x640 ----
const socialSvg = svg(1280, 640, `<rect width="1280" height="640" fill="url(#bgg)"/>${grid(1280, 640, 40)}
${emblem(640, 230, 150)}
<text x="640" y="450" text-anchor="middle" font-family="${MONO}" font-size="84" font-weight="800" fill="${C.tx}" letter-spacing="8" filter="url(#tglow)">GATEWAY</text>
<text x="640" y="500" text-anchor="middle" font-family="${MONO}" font-size="24" fill="${C.dim}" letter-spacing="2">API gateway and local service mesh for the game-factory pipeline</text>
${chip(330, 530, 'REGISTRY', C.sky)}${chip(468, 530, 'DIALECTS', C.gn)}${chip(620, 530, 'POLICY', C.am)}${chip(736, 530, 'FLX', C.mg)}${chip(820, 530, 'PLAN', C.cy)}
${conveyor(240, 600, 800)}`);

// ---- category icons 64x64 ----
const G = { cy: C.cy, gn: C.gn, mg: C.mg, am: C.am, sky: C.sky };
const glyphs = {
  registry: [`<rect x="16" y="18" width="32" height="8" rx="2"/><rect x="16" y="30" width="32" height="8" rx="2"/><rect x="16" y="42" width="32" height="8" rx="2"/><circle cx="21" cy="22" r="1.5" fill="${C.sky}"/><circle cx="21" cy="34" r="1.5" fill="${C.sky}"/><circle cx="21" cy="46" r="1.5" fill="${C.sky}"/>`, C.sky],
  dialects: [`<path d="M14 24h14l6 8-6 8H14M34 32h16"/><path d="M44 26l6 6-6 6" stroke="${C.gn}"/>`, C.gn],
  policy: [`<path d="M32 15l14 5v11c0 9-6 14-14 18-8-4-14-9-14-18V20z"/><path d="M25 32l5 5 9-10" stroke="${C.am}"/>`, C.am],
  plan: [`<circle cx="18" cy="32" r="4"/><circle cx="34" cy="21" r="4"/><circle cx="34" cy="43" r="4"/><circle cx="48" cy="32" r="4" fill="${C.cy}" stroke="${C.cy}"/><path d="M22 30l8-6M22 34l8 6M38 23l6 6M38 41l6-6"/>`, C.cy],
  events: [`<path d="M14 32h8l4-10 6 20 5-14 3 4h10"/>`, C.mg],
  mechanics: [`<path d="M32 16l5 11 12 1-9 8 3 12-11-6-11 6 3-12-9-8 12-1z"/>`, C.gn],
  gateway: [`<circle cx="32" cy="32" r="5" fill="${C.sky}" stroke="${C.sky}"/><circle cx="32" cy="16" r="3"/><circle cx="46" cy="24" r="3"/><circle cx="46" cy="40" r="3"/><circle cx="32" cy="48" r="3"/><circle cx="18" cy="40" r="3"/><circle cx="18" cy="24" r="3"/><path d="M32 19v8M44 26l-8 4M44 38l-8-4M32 45v-8M20 38l8-4M20 26l8 4"/>`, C.sky],
  services: [`<rect x="16" y="16" width="14" height="14" rx="3"/><rect x="34" y="16" width="14" height="14" rx="3"/><rect x="16" y="34" width="14" height="14" rx="3"/><rect x="34" y="34" width="14" height="14" rx="3" stroke="${C.gn}"/>`, C.cy],
};
const iconSvgs = Object.fromEntries(Object.entries(glyphs).map(([name, [body, col]]) => [name, svg(64, 64, `<rect x="4" y="4" width="56" height="56" rx="12" fill="${C.bg}" stroke="${col}" stroke-width="1.75"/><path d="M20 4v56M36 4v56M52 4v56M4 20h56M4 36h56M4 52h56" stroke="${col}" stroke-width=".5" opacity=".12"/><g fill="none" stroke="${col}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${body}</g>`)]));

// ---- write ----
const out = (rel, s) => { const p = join(ROOT, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); return p; };
const png = process.argv.includes('--no-png') ? () => {} : (rel, w) => { const p = join(ROOT, rel); execFileSync('inkscape', [p, '--export-type=png', `--export-filename=${p.replace(/\.svg$/, '.png')}`, `--export-width=${w}`], { stdio: 'ignore' }); };
for (const [rel, s, w] of [['assets/logo.svg', iconSvg, 512], ['docs/assets/icon.svg', iconSvg, 512], ['docs/assets/logo.svg', heroSvg, 1200], ['docs/assets/social.svg', socialSvg, 1280]]) { out(rel, s); png(rel, w); }
for (const [n, s] of Object.entries(iconSvgs)) { const rel = `docs/assets/icons/icon-${n}.svg`; out(rel, s); png(rel, 128); }
console.log(`brand kit written: 4 hero/icon/social + ${Object.keys(iconSvgs).length} category icons`);
