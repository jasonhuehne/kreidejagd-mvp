// Generischer Multiplayer-Relay: kennt keine Spiele, nur Räume.
// Start: npm install && node server.js   (Port über PORT, Standard 8080)
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT) || 8080;
const PUBLIC_DIR = path.join(__dirname, "public");
const LIMITS = {
  maxMessageBytes: 16 * 1024, // größte erlaubte Nachricht
  maxPlayersPerRoom: 16,
  msgsPerSecond: 60,          // Token-Bucket pro Verbindung
  burst: 120,
  roomIdPattern: /^[A-Za-z0-9_-]{1,64}$/,
};

/** rooms: roomId -> Map(peerId -> { ws, presence }) */
const rooms = new Map();

// ---------- statische Dateien ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: [...rooms.values()].reduce((n, r) => n + r.size, 0) }));
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Nicht gefunden"); }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(data);
  });
});

// ---------- WebSocket-Relay ----------
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: LIMITS.maxMessageBytes });

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj, exceptId) {
  const s = JSON.stringify(obj);
  for (const [id, p] of room) if (id !== exceptId && p.ws.readyState === p.ws.OPEN) p.ws.send(s);
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://x");
  const roomId = url.searchParams.get("room") || "";
  if (!LIMITS.roomIdPattern.test(roomId)) { ws.close(4000, "ungueltige Raum-ID"); return; }

  let room = rooms.get(roomId);
  if (!room) { room = new Map(); rooms.set(roomId, room); }
  if (room.size >= LIMITS.maxPlayersPerRoom) { ws.close(4001, "Raum voll"); return; }

  const id = crypto.randomBytes(6).toString("base64url");
  const me = { ws, presence: null };
  room.set(id, me);

  // Begrüßung: eigene ID und alle, die schon da sind
  send(ws, { t: "welcome", id, room: roomId, peers: [...room].filter(([pid]) => pid !== id).map(([pid, p]) => ({ peer: pid, presence: p.presence })) });
  broadcast(room, { t: "join", peer: id }, id);
  log(`+ ${id} betritt ${roomId} (${room.size} Spieler)`);

  let tokens = LIMITS.burst, last = Date.now();
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (raw) => {
    const now = Date.now();
    tokens = Math.min(LIMITS.burst, tokens + (now - last) / 1000 * LIMITS.msgsPerSecond);
    last = now;
    if (tokens < 1) return; // zu schnell: Nachricht verwerfen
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
    if (room.size === 0) rooms.delete(roomId);
    log(`- ${id} verlässt ${roomId} (${room.size} Spieler)`);
  });
});

// Tote Verbindungen alle 15 s aufräumen
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000).unref();

function log(s) { if (!process.env.QUIET) console.log(new Date().toISOString().slice(11, 19), s); }

server.listen(PORT, () => console.log(`Relay läuft: http://localhost:${PORT}/kreidejagd.html`));
