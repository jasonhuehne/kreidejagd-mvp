// Punkte-Regeln (Server zählt): das Spiel meldet nur Ereignisse (lb.event("star")), der Server rechnet die Punkte
// nach den Regeln aus den Game settings (lbPoints) und trägt beim Abschluss der Runde SEINEN Stand ein.
//
// Regeln: { board: "main", events: [{ name: "star", points: 10, perSecond: 2, perRound: 50 }] }
//   points     Punkte pro Ereignis (auch negativ, z. B. "hit": -5)
//   perSecond  höchstens so viele dieses Ereignisses pro Sekunde Spielzeit (über die ganze Runde gerechnet, 1 s Puffer)
//   perRound   höchstens so viele pro Runde
// Was darüber hinausgeht, wird nicht gezählt (ignored), nicht abgelehnt: ein Spiel mit schnellen Spielern bleibt spielbar.
//
// Aufbau für später (nach der Beta): Die Bestenliste spricht nur mit einem "Zähler" (createScorer). Heute zählt er nach
// festen Regeln; ein späterer Zähler kann Ereignisse mit Daten prüfen oder Spiellogik auf dem Server ausführen, mit
// derselben Schnittstelle: start(startedAt) -> Zustand, event(Zustand, name, anzahl, jetzt, daten) -> { accepted, ignored },
// total(Zustand) -> Punkte. Spiel-Code und SDK (lb.event / lb.submit) bleiben dabei gleich.
// Runden leben nur im Speicher (an das Spiel-Token gebunden, höchstens 12 h); nach einem Neustart beginnt die Runde bei 0.
"use strict";

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_EVENTS = 20;          // verschiedene Ereignisse pro Spiel
const MAX_POINTS = 1e6;         // Punkte pro Ereignis
const MAX_PER_BATCH = 10000;    // Ereignisse pro Meldung
const MAX_SESSIONS = 50000;     // offene Runden im Speicher (älteste fallen raus)
const SESSION_TTL = 12 * 3600 * 1000;

// Regeln prüfen und bereinigen (Game settings, MCP, REST). null = keine Punkte-Regeln
function sanitizeRules(input) {
  if (input === null || input === undefined || typeof input !== "object") return null;
  const board = typeof input.board === "string" && NAME_RE.test(input.board) ? input.board : "main";
  const seen = new Set(), events = [];
  for (const e of Array.isArray(input.events) ? input.events : []) {
    if (!e || typeof e !== "object" || typeof e.name !== "string" || !NAME_RE.test(e.name) || seen.has(e.name)) continue;
    if (typeof e.points !== "number" || !Number.isFinite(e.points) || Math.abs(e.points) > MAX_POINTS) continue;
    const pos = (v, max) => typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, max) : null;
    seen.add(e.name);
    events.push({ name: e.name, points: e.points, perSecond: pos(e.perSecond, 1000), perRound: pos(e.perRound, 1e6) === null ? null : Math.floor(pos(e.perRound, 1e6)) || 1 });
    if (events.length >= MAX_EVENTS) break;
  }
  return events.length ? { board, events } : null;
}

// Zähler nach festen Regeln (heute die einzige Art)
function createScorer(rules) {
  const byName = new Map(rules.events.map((e) => [e.name, e]));
  return {
    start(startedAt) { return { startedAt, counts: {}, score: 0, ignored: 0 }; },
    event(st, name, count, now) {
      const r = byName.get(name);
      if (!r) return { accepted: 0, ignored: count, unknown: true };
      const have = st.counts[name] || 0;
      let room = Infinity;
      if (r.perRound) room = Math.min(room, r.perRound - have);
      if (r.perSecond) room = Math.min(room, Math.floor(r.perSecond * (Math.max(0, now - st.startedAt) / 1000 + 1)) - have);
      const accepted = Math.max(0, Math.min(count, room));
      st.counts[name] = have + accepted;
      st.score += accepted * r.points;
      st.ignored += count - accepted;
      return { accepted, ignored: count - accepted };
    },
    total(st) { return st.score; },
  };
}

function createScoring({ rulesFor = () => null, now = () => Date.now() } = {}) {
  const sessions = new Map(); // "<game>:<nonce>" -> { state, exp }
  const rulesOf = (gameId) => { try { return sanitizeRules(rulesFor(gameId)); } catch { return null; } };
  const sweep = () => { const t = now(); for (const [k, s] of sessions) if (s.exp < t) sessions.delete(k); };
  setInterval(sweep, 10 * 60 * 1000).unref();
  const session = (gameId, run, rules, create) => {
    const k = `${gameId}:${run.n}`;
    let s = sessions.get(k);
    if (!s && create) {
      if (sessions.size >= MAX_SESSIONS) { sweep(); if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value); }
      s = { state: createScorer(rules).start(run.t), exp: run.t + SESSION_TTL };
      sessions.set(k, s);
    }
    return s;
  };
  return {
    rules: rulesOf,
    // Liste, deren Punkte der Server zählt (sonst null)
    countedBoard(gameId) { const r = rulesOf(gameId); return r ? r.board : null; },
    // Ereignisse einer Runde melden: { star: 3, coin: 1 }. run = geprüftes Spiel-Token ({ g, t, n })
    events(gameId, run, batch) {
      const rules = rulesOf(gameId);
      if (!rules) return { error: "This game has no point rules. Set them in Game settings (Leaderboard → Points per event)." };
      if (!batch || typeof batch !== "object" || Array.isArray(batch)) return { error: "Send events as { name: count }." };
      const list = Object.entries(batch).filter(([n, c]) => NAME_RE.test(n) && Number.isInteger(c) && c > 0);
      if (!list.length || list.reduce((a, [, c]) => a + c, 0) > MAX_PER_BATCH) return { error: `Send between 1 and ${MAX_PER_BATCH} events at once.` };
      const s = session(gameId, run, rules, true), scorer = createScorer(rules), t = now();
      const unknown = [];
      let ignored = 0;
      for (const [n, c] of list) { const r = scorer.event(s.state, n, c, t); ignored += r.ignored; if (r.unknown) unknown.push(n); }
      return { score: scorer.total(s.state), ignored, ...(unknown.length ? { unknown } : {}) };
    },
    // Stand der Runde (0, wenn nichts gemeldet wurde)
    score(gameId, run) { const s = session(gameId, run, null, false); return s ? s.state.score : 0; },
    sessionCount() { return sessions.size; },
  };
}

module.exports = { createScoring, createScorer, sanitizeRules, NAME_RE, MAX_EVENTS };
