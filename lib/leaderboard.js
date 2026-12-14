// Bestenlisten (optionaler Baustein): pro Spiel dauerhaft gespeicherte Ranglisten.
// Spieler brauchen keinen Account; pro Name zählt nur der Bestwert. Alle Grenzen kommen aus lib/limits.js
// (leaderboard.maxBoards, maxEntries, maxNameChars, submitsPerMin) über limitsFor(gameId).
// Bestenlisten pro Lobby (scope "lobby") liegen nur im Speicher: sie gelten für einen Raum und verschwinden,
// sobald der Raum schließt (dropRoom, vom Relay aufgerufen) oder der Server neu startet. Sie zählen nicht zu maxBoards.
// Game settings (rulesFor): feste Wertung (höher/niedriger besser), automatischer Neustart (täglich/wöchentlich/monatlich,
// UTC, nur dauerhafte Listen) und erlaubter Bereich der Punkte.
// Die Punkte kommen aus dem Browser der Spieler und sind daher nicht fälschungssicher. Schutz gegen die einfachen Fälschungen:
// - Spiel-Token (run): das SDK holt beim Start ein vom Server signiertes Token mit Startzeit (POST /g/<id>/_lbrun).
//   Ohne gültiges Token wird kein Punktestand angenommen; jedes Token zählt pro Liste nur einmal, die Antwort bringt das
//   nächste Token mit derselben Startzeit mit (mehrere Einträge pro Runde gehen, die Uhr läuft weiter).
// - Punkte pro Sekunde (Game setting lbRate, nur wenn höher besser ist): mehr als lbRate × Spielzeit wird abgelehnt.
// - Ausreißer: ein Wert weit über (bzw. bei "niedriger besser" weit unter) dem Rest wird markiert (flag); Ersteller und
//   Admin sehen das im Dashboard und können einzelne Einträge löschen (removeEntry).
"use strict";
const crypto = require("crypto");

const BOARD_RE = /^[A-Za-z0-9_-]{1,32}$/;
const ROOM_RE = /^[A-Z0-9]{1,12}$/;
const MAX_ABS_SCORE = 1e12;
const MAX_ROOM_ENTRIES = 100; // eine Lobby hat höchstens ein paar Dutzend Spieler

const RUN_MAX_AGE = 12 * 3600 * 1000;   // so lange gilt ein Spiel-Token
const OUTLIER_MIN_ENTRIES = 5;           // erst ab so vielen anderen Einträgen wird verglichen
const OUTLIER_FACTOR = 10;               // so viel besser als der Median der anderen = auffällig

class LbError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// Beginn des laufenden Zeitraums (UTC): Tag, Woche ab Montag, Monat. null = kein automatischer Neustart
function periodStart(reset, now = Date.now()) {
  const d = new Date(now);
  if (reset === "daily") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (reset === "weekly") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (reset === "monthly") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  return null;
}

// Median der anderen Einträge; auffällig = um OUTLIER_FACTOR besser (nur bei positiven Werten sinnvoll)
function isOutlier(order, score, others) {
  if (others.length < OUTLIER_MIN_ENTRIES) return false;
  const v = others.map(e => e.score).sort((a, b) => a - b), m = v[Math.floor(v.length / 2)];
  if (!(m > 0)) return false;
  return order === "asc" ? score * OUTLIER_FACTOR < m : score > m * OUTLIER_FACTOR;
}

function createLeaderboards({ store, rulesFor = () => ({}), limitsFor = () => ({}), cleanName = (n) => String(n || "").trim(), roomOpen = () => true,
  secret = crypto.randomBytes(32), requireRun = true, scoring = null }) {
  const used = new Map(); // "<nonce>:<liste>" -> Ablaufzeit; jedes Token zählt pro Liste nur einmal
  const sign = (body) => crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const mintRun = (gameId, t = Date.now()) => {
    const body = Buffer.from(JSON.stringify({ g: gameId, t, n: crypto.randomBytes(9).toString("base64url") })).toString("base64url");
    return body + "." + sign(body);
  };
  const NO_RUN = "Scores are only saved from a running game. Send them with Multiplayer.leaderboard(…).submit().";
  const checkRun = (gameId, run) => {
    const [body, mac] = String(run || "").split(".");
    if (!body || !mac || mac.length !== 43 || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(sign(body)))) throw new LbError(403, NO_RUN);
    let d; try { d = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { throw new LbError(403, NO_RUN); }
    if (d.g !== gameId || typeof d.t !== "number" || Date.now() - d.t > RUN_MAX_AGE) throw new LbError(403, "This game session is too old. Reload the game to save scores again.");
    return d;
  };
  setInterval(() => { const now = Date.now(); for (const [k, exp] of used) if (exp < now) used.delete(k); }, 10 * 60 * 1000).unref();
  const roomBoards = new Map(); // "<game>:<ROOM>" -> Map(board -> { order, entries })
  const roomKey = (gameId, room) => {
    const r = String(room).toUpperCase();
    if (!ROOM_RE.test(r)) throw new LbError(400, "Invalid lobby code.");
    return `${gameId}:${r}`;
  };
  // Zugriff auf eine Liste: dauerhaft im Store oder (mit room) nur im Speicher
  const rules = (gameId) => { try { return rulesFor(gameId) || {}; } catch { return {}; } };
  // Liste mit den Regeln des Spiels: feste Wertung, abgelaufener Zeitraum = leer (wird beim nächsten Eintrag gespeichert)
  const getBoard = (gameId, board, room) => {
    const raw = room ? (roomBoards.get(roomKey(gameId, room)) || new Map()).get(board) : store.leaderboard(gameId, board);
    if (!raw) return raw;
    const r = rules(gameId), b = { ...raw, entries: raw.entries.slice() };
    if (r.order) b.order = r.order;
    const start = !room && periodStart(r.reset);
    if (start && (b.period || 0) < start) { b.entries = []; b.period = start; }
    return b;
  };
  const boardCount = (gameId, room) => room ? (roomBoards.get(roomKey(gameId, room)) || new Map()).size : store.leaderboardNames(gameId).length;
  const putBoard = (gameId, board, room, b) => {
    if (!room) return store.putLeaderboard(gameId, board, b);
    const k = roomKey(gameId, room);
    if (!roomBoards.has(k)) roomBoards.set(k, new Map());
    roomBoards.get(k).set(board, b);
  };
  const lim = (gameId) => {
    const l = (limitsFor(gameId) || {}).leaderboard || {};
    return { maxBoards: l.maxBoards ?? 1, maxEntries: l.maxEntries ?? 100, maxNameChars: l.maxNameChars ?? 24, submitsPerMin: l.submitsPerMin ?? 10 };
  };
  const better = (order, a, b) => order === "asc" ? a < b : a > b;
  const sorted = (b) => b.entries.slice().sort((x, y) => (b.order === "asc" ? x.score - y.score : y.score - x.score) || x.at - y.at);
  const view = (board, b, limit) => ({ board, order: b.order,
    entries: sorted(b).slice(0, limit).map((e, i) => ({ rank: i + 1, name: e.name, score: e.score, at: e.at })) });

  return {
    BOARD_RE,
    limits: lim,
    top(gameId, board = "main", limit = 10, room = null) {
      if (!BOARD_RE.test(board)) throw new LbError(400, "Invalid leaderboard name.");
      const b = getBoard(gameId, board, room);
      const v = view(board, b || { order: "desc", entries: [] }, Math.max(1, Math.min(lim(gameId).maxEntries, limit | 0 || 10)));
      if (room) v.room = String(room).toUpperCase();
      return v;
    },
    // Spiel-Token für eine neue Runde (Startzeit = jetzt)
    run(gameId) { return mintRun(gameId); },
    // Spiel-Token prüfen (für Ereignisse der Punkte-Regeln); wirft LbError
    verifyRun(gameId, run) { return checkRun(gameId, run); },
    submit(gameId, board = "main", { name, score, order, room = null, run } = {}) {
      const L = lim(gameId);
      if (room) { roomKey(gameId, room); L.maxEntries = Math.min(L.maxEntries, MAX_ROOM_ENTRIES); }
      if (!BOARD_RE.test(board)) throw new LbError(400, "Invalid leaderboard name.");
      if (room && !roomOpen(gameId, String(room).toUpperCase())) throw new LbError(404, "This lobby is closed.");
      // Punkte-Regeln (lib/scoring.js): für diese Liste zählt der Server, der Wert aus dem Browser wird ignoriert
      const counted = !!(scoring && scoring.countedBoard(gameId) === board);
      const badScore = () => typeof score !== "number" || !Number.isFinite(score) || Math.abs(score) > MAX_ABS_SCORE;
      if (!counted && badScore()) throw new LbError(400, "Score must be a number.");
      const usedKey = (d) => `${d.n}:${room ? String(room).toUpperCase() : ""}:${board}`;
      let d = null;
      if (requireRun || counted) {
        d = checkRun(gameId, run);
        if (used.has(usedKey(d))) throw new LbError(403, "This score was already sent. Each score is saved once; the answer brings the next token.");
      }
      if (counted) { score = scoring.score(gameId, d); if (badScore()) throw new LbError(400, "Score must be a number."); }
      const r = rules(gameId);
      if ((typeof r.min === "number" && score < r.min) || (typeof r.max === "number" && score > r.max)) throw new LbError(400, "This score is outside the range the game allows.");
      let started = null;
      if (d) {
        started = d.t;
        const elapsed = Math.max(1, (Date.now() - d.t) / 1000);
        const effOrder = r.order || (getBoard(gameId, board, room) || {}).order || (order === "asc" ? "asc" : "desc");
        if (!counted && typeof r.rate === "number" && r.rate > 0 && effOrder === "desc" && score > r.rate * elapsed)
          throw new LbError(400, "This score is too high for the time played.");
        used.set(usedKey(d), d.t + RUN_MAX_AGE);
      }
      const n = cleanName(name, L.maxNameChars);
      if (!n) throw new LbError(400, String(name || "").trim() ? "This name isn't allowed. Please choose another one." : "Name is missing.");
      let b = getBoard(gameId, board, room);
      if (!b) {
        if (boardCount(gameId, room) >= L.maxBoards) throw new LbError(409, `This game can have at most ${L.maxBoards} leaderboard${L.maxBoards > 1 ? "s" : ""}.`);
        b = { order: r.order || (order === "asc" ? "asc" : "desc"), entries: [], ...(periodStart(r.reset) && !room ? { period: periodStart(r.reset) } : {}) }; // Reihenfolge: Game settings, sonst der erste Eintrag
      }
      const key = n.toLowerCase();
      const old = b.entries.find(e => e.key === key);
      let improved = false;
      const flag = isOutlier(b.order, score, b.entries.filter(e => e.key !== key)) || undefined;
      if (!old) { b.entries.push({ key, name: n, score, at: Date.now(), ...(flag ? { flag } : {}) }); improved = true; }
      else if (better(b.order, score, old.score)) { Object.assign(old, { name: n, score, at: Date.now() }); if (flag) old.flag = true; else delete old.flag; improved = true; }
      if (improved) {
        b.entries = sorted(b).slice(0, L.maxEntries); // nur die besten maxEntries bleiben
        putBoard(gameId, board, room, b);
      }
      const rankIdx = sorted(b).findIndex(e => e.key === key);
      const mine = b.entries.find(e => e.key === key);
      return { board, ...(room ? { room: String(room).toUpperCase() } : {}), ...(counted ? { score, counted: true } : {}), improved, rank: rankIdx >= 0 ? rankIdx + 1 : null, best: mine ? mine.score : null, name: n,
        ...(started !== null ? { next: mintRun(gameId, started) } : {}) };
    },
    // Ansicht für Ersteller/Admin: mit Schlüssel (zum Löschen) und Markierung auffälliger Werte
    list(gameId, limit = 10) {
      return store.leaderboardNames(gameId).map(board => {
        const b = getBoard(gameId, board, null);
        const entries = sorted(b);
        return { board, order: b.order, count: entries.length, flagged: entries.filter(e => e.flag).length,
          entries: entries.slice(0, limit).map((e, i) => ({ rank: i + 1, key: e.key, name: e.name, score: e.score, at: e.at, ...(e.flag ? { flag: true } : {}) })) };
      });
    },
    // Einen Eintrag entfernen (Ersteller/Admin)
    removeEntry(gameId, board, key) {
      const b = store.leaderboard(gameId, board);
      if (!b || !b.entries.some(e => e.key === key)) throw new LbError(404, "This score isn't on the leaderboard (anymore).");
      store.putLeaderboard(gameId, board, { ...b, entries: b.entries.filter(e => e.key !== key) });
    },
    reset(gameId, board) { store.putLeaderboard(gameId, board, null); },
    // Raum geschlossen: seine Bestenlisten verfallen
    dropRoom(gameId, room) { roomBoards.delete(`${gameId}:${room}`); },
    dropGame(gameId) { for (const k of roomBoards.keys()) if (k.startsWith(gameId + ":")) roomBoards.delete(k); },
    roomBoardCount() { return roomBoards.size; },
  };
}

module.exports = { createLeaderboards, LbError, ROOM_RE, periodStart, isOutlier };
