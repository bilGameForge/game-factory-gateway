// Events -> flx.state projection. Pure and deterministic: same set of events => byte-identical output,
// regardless of file order, duplicates, or merge order (SPEC/04 "State projection algorithm").
import { checkTransition, rollup, TERMINAL, STATES, RUN_FINAL } from './states.mjs';
import { parseT, isoZ } from './ulid.mjs';

const emptyCost = () => ({ usd: 0 });
const r9 = (x) => Math.round(x * 1e9) / 1e9;

function addCost(into, c) {
  if (!c) return;
  if (typeof c.usd === 'number') into.usd = r9((into.usd || 0) + c.usd);
  if (typeof c.credits === 'number') into.credits = r9((into.credits || 0) + c.credits);
  if (c.tokens) {
    into.tokens ||= {};
    for (const k of ['in', 'out', 'cacheRead', 'cacheWrite']) if (typeof c.tokens[k] === 'number') into.tokens[k] = (into.tokens[k] || 0) + c.tokens[k];
  }
}

const canon = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/** Accepts bare event docs or {writer, line, doc} entries from io.mjs. */
export const normalizeEntries = (events) =>
  events.map((e, i) => (e && e.doc ? { writer: e.writer ?? '', line: e.line ?? i + 1, doc: e.doc } : { writer: '', line: i + 1, doc: e }));

/**
 * Deterministic merge order. Dedupes by id (anomalies for id conflicts), clamps each writer's time to be
 * non-decreasing in file order (clock regression), then sorts by (effective t, id).
 * Returns { ordered: [{doc, writer, effT}], anomalies }.
 */
export function orderEvents(events) {
  const anomalies = [];
  const entries = normalizeEntries(events).filter((e) => e.doc && typeof e.doc === 'object');
  entries.sort((a, b) => (a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : a.line - b.line));
  const byId = new Map();
  const lastByWriter = new Map();
  const kept = [];
  for (const e of entries) {
    const id = e.doc.id;
    if (byId.has(id)) {
      if (canon(byId.get(id).doc) !== canon(e.doc)) anomalies.push({ code: 'id_conflict', message: `event id ${id} appears with different content; first copy kept`, eventId: id });
      continue;
    }
    byId.set(id, e);
    let ms = parseT(e.doc.t);
    if (Number.isNaN(ms)) ms = 0;
    const prev = lastByWriter.get(e.writer) ?? -Infinity;
    if (ms < prev) anomalies.push({ code: 'writer_clock_regression', message: `writer "${e.writer}" went back in time at ${e.doc.t}; clamped`, eventId: id });
    const effT = Math.max(ms, prev);
    lastByWriter.set(e.writer, effT);
    kept.push({ doc: e.doc, writer: e.writer, effT });
  }
  kept.sort((a, b) => a.effT - b.effT || (a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0));
  return { ordered: kept, anomalies };
}

/**
 * project({ factory?, events, futureSkewMs?, now? }) -> flx.state document.
 * `now` (ms epoch) enables the future_event anomaly; omitted = no wall-clock dependence.
 */
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export function project({ factory = null, events = [], now = null, futureSkewMs = 5 * 60 * 1000 } = {}) {
  const { ordered, anomalies } = orderEvents(events);
  const writers = [...new Set(normalizeEntries(events).map((e) => e.writer).filter((w) => w !== ''))].sort();
  const stations = new Map();
  const lineMeta = new Map();
  const runs = new Map();
  const runStation = new Map(); // run -> Map(station -> state)
  const artifacts = new Map();
  const checks = new Map();
  const timeline = [];
  const openSeg = new Map();
  const total = emptyCost();
  const telemetry = { events: 0, byType: {}, byAbility: {} };
  const factoryId = factory?.id ?? ordered[0]?.doc.factory ?? 'unknown';

  const inPlanStation = new Map((factory?.stations || []).map((s) => [s.id, s]));
  for (const l of factory?.lines || []) lineMeta.set(l.id, { label: l.label, type: l.type });
  for (const s of factory?.stations || []) {
    stations.set(s.id, blank(s.id, s.line, s.type, s.label, true));
  }
  function blank(id, line, type, label, inPlan) {
    return { id, line, type, label, state: 'planned', pct: 0, attempts: 0, run: null, actor: null, msg: null, lastEventId: null, lastT: null, startedAt: null, endedAt: null, inPlan, cost: emptyCost(), artifacts: [], _seen: false };
  }
  const anomaly = (code, message, e, station) => anomalies.push({ code, message, eventId: e?.doc?.id ?? null, station: station ?? null });

  function getStation(e) {
    const id = e.doc.station;
    if (!id) return null;
    let s = stations.get(id);
    if (!s) {
      const inPlan = factory ? false : true;
      s = blank(id, e.doc.line || (factory ? 'unplanned' : 'default'), null, id, inPlan);
      stations.set(id, s);
      if (factory) anomaly('unknown_station', `station "${id}" is not in the factory graph`, e, id);
    }
    return s;
  }

  function setState(s, to, e) {
    const from = s._seen ? s.state : null;
    if (!checkTransition(from, to)) anomaly('illegal_transition', `${s.id}: ${from} -> ${to}`, e, s.id);
    const t = isoZ(e.effT);
    if (from !== to || !s._seen) {
      const open = openSeg.get(s.id);
      if (open) open.end = t;
      const seg = { station: s.id, state: to, start: t, end: null, run: e.doc.run ?? null };
      timeline.push(seg);
      openSeg.set(s.id, seg);
      if (to === 'running') {
        s.attempts += 1;
        s.startedAt = t;
        s.endedAt = null;
        s.pct = 0;
      } else if (to === 'queued') {
        s.pct = 0;
        s.endedAt = null;
        s.startedAt = null;
      } else if (TERMINAL.includes(to)) {
        if (from !== 'running') s.startedAt = t;
        s.endedAt = t;
      }
    }
    if (to === 'succeeded' || to === 'cached') s.pct = 100;
    s.state = to;
    s._seen = true;
  }

  for (const e of ordered) {
    const d = e.doc;
    const t = isoZ(e.effT);
    if (now !== null && e.effT > now + futureSkewMs) anomaly('future_event', `event ${d.id} is dated ${d.t}, ahead of now`, e, d.station);
    const type = d.type;
    if (typeof type === 'string' && type.startsWith('gm:')) {
      telemetry.events += 1;
      telemetry.byType[type] = (telemetry.byType[type] || 0) + 1;
      const ab = d.data?.ability;
      if (typeof ab === 'string') telemetry.byAbility[ab] = (telemetry.byAbility[ab] || 0) + 1;
    }
    if (d.cost) {
      addCost(total, d.cost);
      if (d.run) {
        if (!runs.has(d.run)) runs.set(d.run, { id: d.run, state: 'running', startedAt: t, endedAt: null, actor: d.actor ?? null, cost: emptyCost() });
        addCost(runs.get(d.run).cost, d.cost);
      }
    }
    if (type === 'flx:run.started' && d.run) {
      const prev = runs.get(d.run);
      runs.set(d.run, { id: d.run, state: 'running', startedAt: t, endedAt: null, actor: d.actor ?? null, cost: prev?.cost ?? emptyCost() });
    } else if (type === 'flx:run.finished' && d.run) {
      const r = runs.get(d.run) ?? { id: d.run, state: 'running', startedAt: null, endedAt: null, actor: d.actor ?? null, cost: emptyCost() };
      if (RUN_FINAL.includes(d.state)) r.state = d.state;
      else anomaly('bad_run_state', `run.finished needs state succeeded|failed|cancelled, got ${d.state}`, e);
      r.endedAt = t;
      runs.set(d.run, r);
    } else if (type === 'flx:station.state' || type === 'flx:station.progress') {
      const s = getStation(e);
      if (!s) {
        anomaly('missing_station', `${type} without station`, e);
      } else {
        const to = d.state ?? (type === 'flx:station.progress' ? 'running' : undefined);
        if (!to || !STATES.includes(to)) anomaly('missing_state', `${type} needs a canonical state`, e, s.id);
        else {
          setState(s, to, e);
          if (typeof d.pct === 'number') s.pct = d.pct;
          s.run = d.run ?? s.run;
          s.actor = d.actor ?? s.actor;
          if (d.msg !== undefined) s.msg = d.msg;
          s.lastEventId = d.id;
          s.lastT = t;
          if (d.run) {
            if (!runStation.has(d.run)) runStation.set(d.run, new Map());
            runStation.get(d.run).set(s.id, to);
          }
        }
      }
    } else if (type === 'flx:artifact.produced') {
      const id = d.data?.artifact;
      if (typeof id !== 'string') anomaly('bad_artifact_event', 'artifact.produced needs data.artifact', e, d.station);
      else {
        const decl = (factory?.artifacts || []).find((a) => a.id === id);
        artifacts.set(id, { id, type: d.data.type ?? decl?.type ?? null, station: d.station ?? null, path: d.data.path ?? decl?.path ?? null, t, eventId: d.id });
        const s = d.station ? getStation(e) : null;
        if (s && !s.artifacts.includes(id)) s.artifacts.push(id);
      }
    } else if (type === 'flx:check.reported') {
      const name = d.data?.name;
      if (typeof name !== 'string' || !['pass', 'fail', 'running', 'skip'].includes(d.data?.status)) anomaly('bad_check_event', 'check.reported needs data.name and data.status', e, d.station);
      else checks.set(name, { name, status: d.data.status, detail: d.data.detail ?? d.msg ?? null, t, station: d.station ?? null });
    }
    if (d.cost && d.station) {
      const s = getStation(e);
      if (s) addCost(s.cost, d.cost);
    }
  }

  // ---- rollups
  const stationList = [...stations.values()].map((s) => {
    const { _seen, ...rest } = s;
    if (!rest.type) delete rest.type;
    return rest;
  });
  const lineOrder = (factory?.lines || []).map((l) => l.id);
  for (const s of stationList) if (!lineOrder.includes(s.line)) lineOrder.push(s.line);
  const lines = lineOrder.map((id) => {
    const members = stationList.filter((s) => s.line === id);
    const counts = {};
    for (const s of members) counts[s.state] = (counts[s.state] || 0) + 1;
    const cost = emptyCost();
    for (const s of members) addCost(cost, s.cost);
    const counted = members.filter((s) => s.state !== 'skipped');
    const pct = counted.length ? Math.round(counted.reduce((a, s) => a + (['succeeded', 'cached'].includes(s.state) ? 100 : s.state === 'running' ? s.pct : 0), 0) / counted.length) : members.length && members.every((s) => s.state === 'skipped') ? 100 : 0;
    const meta = lineMeta.get(id) || {};
    const out = { id, ...(meta.label ? { label: meta.label } : {}), ...(meta.type ? { type: meta.type } : {}), state: rollup(members.map((s) => s.state)), pct, counts, cost, stations: members.map((s) => s.id) };
    return out;
  });
  const runList = [...runs.values()].map((r) => {
    const counts = {};
    for (const st of runStation.get(r.id)?.values() ?? []) counts[st] = (counts[st] || 0) + 1;
    return { ...r, counts };
  });
  runList.sort((a, b) => ((a.startedAt ?? '') < (b.startedAt ?? '') ? -1 : (a.startedAt ?? '') > (b.startedAt ?? '') ? 1 : a.id < b.id ? -1 : 1));
  anomalies.sort((a, b) => (a.eventId ?? '') < (b.eventId ?? '') ? -1 : (a.eventId ?? '') > (b.eventId ?? '') ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0);

  return {
    flx: 1,
    kind: 'flx.state',
    factory: factoryId,
    ...(factory?.title ? { title: factory.title } : {}),
    asOf: ordered.length ? isoZ(ordered[ordered.length - 1].effT) : null,
    eventCount: ordered.length,
    writers,
    stations: stationList,
    lines,
    runs: runList,
    cost: total,
    artifacts: [...artifacts.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    checks: [...checks.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
    timeline,
    anomalies,
    ...(telemetry.events ? { telemetry: { events: telemetry.events, byType: sortKeys(telemetry.byType), byAbility: sortKeys(telemetry.byAbility) } } : {}),
  };
}
