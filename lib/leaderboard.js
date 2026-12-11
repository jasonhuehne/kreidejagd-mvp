// Bestenlisten (optionaler Baustein): pro Spiel dauerhaft gespeicherte Ranglisten.
// Spieler brauchen keinen Account; pro Name zählt nur der Bestwert. Alle Grenzen kommen aus lib/limits.js
// (leaderboard.maxBoards, maxEntries, maxNameChars, submitsPerMin) über limitsFor(gameId).
// Die Punkte kommen aus dem Browser der Spieler und sind daher nicht fälschungssicher; für Party-Spiele reicht das.
"use strict";

const BOARD_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_ABS_SCORE = 1e12;

class LbError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function createLeaderboards({ store, limitsFor = () => ({}), cleanName = (n) => String(n || "").trim() }) {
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
    top(gameId, board = "main", limit = 10) {
      if (!BOARD_RE.test(board)) throw new LbError(400, "Invalid leaderboard name.");
      const b = store.leaderboard(gameId, board);
      return view(board, b || { order: "desc", entries: [] }, Math.max(1, Math.min(lim(gameId).maxEntries, limit | 0 || 10)));
    },
    submit(gameId, board = "main", { name, score, order } = {}) {
      const L = lim(gameId);
      if (!BOARD_RE.test(board)) throw new LbError(400, "Invalid leaderboard name.");
      if (typeof score !== "number" || !Number.isFinite(score) || Math.abs(score) > MAX_ABS_SCORE) throw new LbError(400, "Score must be a number.");
      const n = cleanName(name, L.maxNameChars);
      if (!n) throw new LbError(400, "Name is missing.");
      let b = store.leaderboard(gameId, board);
      if (!b) {
        if (store.leaderboardNames(gameId).length >= L.maxBoards) throw new LbError(409, `This game can have at most ${L.maxBoards} leaderboard${L.maxBoards > 1 ? "s" : ""}.`);
        b = { order: order === "asc" ? "asc" : "desc", entries: [] }; // Reihenfolge legt der erste Eintrag fest
      }
      const key = n.toLowerCase();
      const old = b.entries.find(e => e.key === key);
      let improved = false;
      if (!old) { b.entries.push({ key, name: n, score, at: Date.now() }); improved = true; }
      else if (better(b.order, score, old.score)) { Object.assign(old, { name: n, score, at: Date.now() }); improved = true; }
      if (improved) {
        b.entries = sorted(b).slice(0, L.maxEntries); // nur die besten maxEntries bleiben
        store.putLeaderboard(gameId, board, b);
      }
      const rankIdx = sorted(b).findIndex(e => e.key === key);
      const mine = b.entries.find(e => e.key === key);
      return { board, improved, rank: rankIdx >= 0 ? rankIdx + 1 : null, best: mine ? mine.score : null, name: n };
    },
    list(gameId) {
      return store.leaderboardNames(gameId).map(board => this.top(gameId, board, 10)).map(v => ({ ...v, count: store.leaderboard(gameId, v.board).entries.length }));
    },
    reset(gameId, board) { store.putLeaderboard(gameId, board, null); },
  };
}

module.exports = { createLeaderboards, LbError };
