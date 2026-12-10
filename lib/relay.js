// Generischer WebSocket-Relay: kennt keine Spiele, nur Räume.
// Räume gehören immer zu einem Spiel (?game=<id>), damit sich verschiedene Spiele nie vermischen.
// Dieses Modul ist bewusst austauschbar (z. B. gegen Supabase Realtime oder Cloudflare/PartyKit),
// solange das SDK dieselben Ereignisse bekommt.
"use strict";
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const LIMITS = {
  maxMessageBytes: 16 * 1024,
  maxPlayersPerRoom: 16,
  msgsPerSecond: 60, // Token-Bucket pro Verbindung
  burst: 120,
  idPattern: /^[A-Za-z0-9_-]{1,64}$/,
};

function attachRelay(server, { gameExists = () => true, log = () => {} } = {}) {
  /** rooms: "<game>:<room>" -> Map(peerId -> { ws, presence }) */
  const rooms = new Map();
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: LIMITS.maxMessageBytes });

  const send = (ws, obj) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); };
  function broadcast(room, obj, exceptId) {
    const s = JSON.stringify(obj);
    for (const [id, p] of room) if (id !== exceptId && p.ws.readyState === p.ws.OPEN) p.ws.send(s);
  }

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url, "http://x");
    const roomId = url.searchParams.get("room") || "";
    const gameId = url.searchParams.get("game") || "_lokal";
    if (!LIMITS.idPattern.test(roomId) || !LIMITS.idPattern.test(gameId)) { ws.close(4000, "ungueltige Raum-ID"); return; }
    if (!gameExists(gameId)) { ws.close(4004, "Spiel nicht gefunden"); return; }

    const key = `${gameId}:${roomId}`;
    let room = rooms.get(key);
    if (!room) { room = new Map(); rooms.set(key, room); }
    if (room.size >= LIMITS.maxPlayersPerRoom) { ws.close(4001, "Raum voll"); return; }

    const id = crypto.randomBytes(6).toString("base64url");
    const me = { ws, presence: null };
    room.set(id, me);

    send(ws, { t: "welcome", id, room: roomId, peers: [...room].filter(([pid]) => pid !== id).map(([pid, p]) => ({ peer: pid, presence: p.presence })) });
    broadcast(room, { t: "join", peer: id }, id);
    log(`+ ${id} betritt ${key} (${room.size} Spieler)`);

    let tokens = LIMITS.burst, last = Date.now();
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });

    ws.on("message", (raw) => {
      const now = Date.now();
      tokens = Math.min(LIMITS.burst, tokens + (now - last) / 1000 * LIMITS.msgsPerSecond);
      last = now;
      if (tokens < 1) return;
      tokens -= 1;

      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== "object") return;

      if (m.t === "presence") {
        me.presence = m.d ?? null;
        broadcast(room, { t: "presence", peer: id, d: me.presence }, id);
      } else if (m.t === "msg" && typeof m.type === "string" && m.type.length <= 64) {
        if (typeof m.to === "string") {
          const target = room.get(m.to);
          if (target) send(target.ws, { t: "msg", from: id, type: m.type, d: m.d ?? null });
        } else {
          broadcast(room, { t: "msg", from: id, type: m.type, d: m.d ?? null }, id);
        }
      }
    });

    ws.on("close", () => {
      room.delete(id);
      broadcast(room, { t: "leave", peer: id });
      if (room.size === 0) rooms.delete(key);
      log(`- ${id} verlässt ${key} (${room.size} Spieler)`);
    });
  });

  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 15000).unref();

  return {
    stats() {
      let players = 0;
      for (const r of rooms.values()) players += r.size;
      return { rooms: rooms.size, players };
    },
    // Live-Zahlen für ein Spiel (Dashboard)
    gameStats(gameId) {
      let r = 0, players = 0;
      for (const [k, room] of rooms) if (k.startsWith(gameId + ":")) { r++; players += room.size; }
      return { rooms: r, players };
    },
    // Spiel gelöscht: alle offenen Verbindungen trennen
    closeGame(gameId) {
      for (const [k, room] of rooms) if (k.startsWith(gameId + ":")) for (const p of room.values()) p.ws.close(4004, "Spiel entfernt");
    },
    // Notschalter: alle Verbindungen aller Spiele trennen
    closeAll(reason = "Wartung") {
      for (const room of rooms.values()) for (const p of room.values()) p.ws.close(4503, reason);
    },
  };
}

module.exports = { attachRelay, LIMITS };
