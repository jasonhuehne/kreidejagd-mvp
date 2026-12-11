// Bestenlisten (optionaler Baustein): pro Spiel dauerhaft gespeicherte Ranglisten.
// Spieler brauchen keinen Account; pro Name zählt nur der Bestwert. Alle Grenzen kommen aus lib/limits.js
// (leaderboard.maxBoards, maxEntries, maxNameChars, submitsPerMin) über limitsFor(gameId).
// Bestenlisten pro Lobby (scope "lobby") liegen nur im Speicher: sie gelten für einen Raum und verschwinden,
// sobald der Raum schließt (dropRoom, vom Relay aufgerufen) oder der Server neu startet. Sie zählen nicht zu maxBoards.
// Die Punkte kommen aus dem Browser der Spieler und sind daher nicht fälschungssicher; für Party-Spiele reicht das.
"use strict";

const BOARD_RE = /^[A-Za-z0-9_-]{1,32}$/;
const ROOM_RE = /^[A-Z0-9]{1,12}$/;
const MAX_ABS_SCORE = 1e12;
const MAX_ROOM_ENTRIES = 100; // eine Lobby hat höchstens ein paar Dutzend Spieler

class LbError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function createLeaderboards({ store, limitsFor = () => ({}), cleanName = (n) => String(n || "").trim(), roomOpen = () => true }) {
  const roomBoards = new Map(); // "<game>:<ROOM>" -> Map(board -> { order, entries })
  const roomKey = (gameId, room) => {
    const r = String(room).toUpperCase();
    if (!ROOM_RE.test(r)) throw new LbError(400, "Invalid lobby code.");
    return `${gameId}:${r}`;
  };
  // Zugriff auf eine Liste: dauerhaft im Store oder (mit room) nur im Speicher
  const getBoard = (gameId, board, room) => room ? (roomBoards.get(roomKey(gameId, room)) || new Map()).get(board) : store.leaderboard(gameId, board);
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
    submit(gameId, board = "main", { name, score, order, room = null } = {}) {
      const L = lim(gameId);
      if (room) { roomKey(gameId, room); L.maxEntries = Math.min(L.maxEntries, MAX_ROOM_ENTRIES); }
      if (!BOARD_RE.test(board)) throw new LbError(400, "Invalid leaderboard name.");
      if (room && !roomOpen(gameId, String(room).toUpperCase())) throw new LbError(404, "This lobby is closed.");
      if (typeof score !== "number" || !Number.isFinite(score) || Math.abs(score) > MAX_ABS_SCORE) throw new LbError(400, "Score must be a number.");
      const n = cleanName(name, L.maxNameChars);
      if (!n) throw new LbError(400, String(name || "").trim() ? "This name isn't allowed. Please choose another one." : "Name is missing.");
      let b = getBoard(gameId, board, room);
      if (!b) {
        if (boardCount(gameId, room) >= L.maxBoards) throw new LbError(409, `This game can have at most ${L.maxBoards} leaderboard${L.maxBoards > 1 ? "s" : ""}.`);
        b = { order: order === "asc" ? "asc" : "desc", entries: [] }; // Reihenfolge legt der erste Eintrag fest
      }
      const key = n.toLowerCase();
      const old = b.entries.find(e => e.key === key);
      let improved = false;
      if (!old) { b.entries.push({ key, name: n, score, at: Date.now() }); improved = true; }
      else if (better(b.order, score, old.score)) { Object.assign(old, { name: n, score, at: Date.now() }); improved = true; }
      if (improved) {
        b.entries = sorted(b).slice(0, L.maxEntries); // nur die besten maxEntries bleiben
        putBoard(gameId, board, room, b);
      }
      const rankIdx = sorted(b).findIndex(e => e.key === key);
      const mine = b.entries.find(e => e.key === key);
      return { board, ...(room ? { room: String(room).toUpperCase() } : {}), improved, rank: rankIdx >= 0 ? rankIdx + 1 : null, best: mine ? mine.score : null, name: n };
    },
    list(gameId) {
      return store.leaderboardNames(gameId).map(board => this.top(gameId, board, 10)).map(v => ({ ...v, count: store.leaderboard(gameId, v.board).entries.length }));
    },
    reset(gameId, board) { store.putLeaderboard(gameId, board, null); },
    // Raum geschlossen: seine Bestenlisten verfallen
    dropRoom(gameId, room) { roomBoards.delete(`${gameId}:${room}`); },
    dropGame(gameId) { for (const k of roomBoards.keys()) if (k.startsWith(gameId + ":")) roomBoards.delete(k); },
    roomBoardCount() { return roomBoards.size; },
  };
}

module.exports = { createLeaderboards, LbError, ROOM_RE };
