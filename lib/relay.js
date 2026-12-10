// Generischer WebSocket-Relay: kennt keine Spiele, nur Räume.
// Räume gehören immer zu einem Spiel (?game=<id>), damit sich verschiedene Spiele nie vermischen.
// Dieses Modul ist bewusst austauschbar (z. B. gegen Supabase Realtime oder Cloudflare/PartyKit),
// solange das SDK dieselben Ereignisse bekommt.
//
// Reconnect: Jeder Spieler bekommt im welcome einen geheimen Schlüssel (key). Reißt die Verbindung ab
// (Handy-Bildschirm aus, WLAN-Wechsel), bleibt sein Platz GRACE_MS lang frei, mit Presence. Kommt er mit
// ?peer=<id>&key=<key> zurück, behält er seine ID und die anderen merken nichts. Wer bewusst geht, schickt
// {t:"bye"} und ist sofort weg.
"use strict";
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const LIMITS = {
  maxMessageBytes: 16 * 1024,
  maxPlayersPerRoom: 16,
  msgsPerSecond: 60, // Token-Bucket pro Verbindung
  burst: 120,
  idPattern: /^[A-Za-z0-9_-]{1,64}$/,
  graceMs: 20 * 1000, // so lange bleibt der Platz nach einem Verbindungsabbruch frei
  maxPerIp: 40,       // gleichzeitige Verbindungen pro IP
  connectsPerMin: 120, // neue Verbindungen pro IP und Minute
};

// Schließ-Codes, nach denen das SDK nicht neu verbindet (siehe multiplayer.js)
const CLOSE = { badId: 4000, full: 4001, origin: 4003, gone: 4004, replaced: 4009, tooMany: 4029, maintenance: 4503 };

function attachRelay(server, { gameExists = () => true, ipOf = (req) => req.socket.remoteAddress || "?", originAllowed = () => true, limits = {}, log = () => {} } = {}) {
  const L = { ...LIMITS, ...Object.fromEntries(Object.entries(limits).filter(([, v]) => v !== undefined)) };
  /** rooms: "<game>:<room>" -> Map(peerId -> { ws|null, key, presence, timer }) */
  const rooms = new Map();
  const perIp = new Map();    // ip -> offene Verbindungen
  const connects = new Map(); // ip -> [Zeitpunkte] der letzten Minute
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: L.maxMessageBytes });

  const send = (ws, obj) => { if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); };
  function broadcast(room, obj, exceptId) {
    const s = JSON.stringify(obj);
    for (const [id, p] of room) if (id !== exceptId && p.ws && p.ws.readyState === p.ws.OPEN) p.ws.send(s);
  }
  const peersOf = (room, exceptId) => [...room].filter(([pid]) => pid !== exceptId).map(([pid, p]) => ({ peer: pid, presence: p.presence }));

  function removePeer(key, room, id) {
    const p = room.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    room.delete(id);
    broadcast(room, { t: "leave", peer: id });
    if (room.size === 0) rooms.delete(key);
    log(`- ${id} verlässt ${key} (${room.size} Spieler)`);
  }

  function allowConnect(ip) {
    const now = Date.now();
    const list = (connects.get(ip) || []).filter(t => now - t < 60 * 1000);
    if (list.length >= L.connectsPerMin) { connects.set(ip, list); return false; }
    list.push(now); connects.set(ip, list);
    return true;
  }

  wss.on("connection", (ws, req) => {
    const ip = ipOf(req);
    if (!originAllowed(req.headers.origin || "", req)) { ws.close(CLOSE.origin, "origin not allowed"); return; }
    if ((perIp.get(ip) || 0) >= L.maxPerIp || !allowConnect(ip)) { ws.close(CLOSE.tooMany, "too many connections"); return; }
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    ws.on("close", () => { const n = (perIp.get(ip) || 1) - 1; if (n > 0) perIp.set(ip, n); else perIp.delete(ip); });

    const url = new URL(req.url, "http://x");
    const roomId = url.searchParams.get("room") || "";
    const gameId = url.searchParams.get("game") || "_lokal";
    if (!L.idPattern.test(roomId) || !L.idPattern.test(gameId)) { ws.close(CLOSE.badId, "ungueltige Raum-ID"); return; }
    if (!gameExists(gameId)) { ws.close(CLOSE.gone, "Spiel nicht gefunden"); return; }

    const key = `${gameId}:${roomId}`;
    let room = rooms.get(key);
    if (!room) { room = new Map(); rooms.set(key, room); }

    // Wiederkehrer mit gültigem Schlüssel: gleicher Platz, gleiche ID, Presence bleibt
    const wantId = url.searchParams.get("peer"), wantKey = url.searchParams.get("key") || "";
    let id = null, me = null, resumed = false;
    if (wantId && room.has(wantId)) {
      const p = room.get(wantId);
      const a = Buffer.from(p.key), b = Buffer.from(wantKey);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        clearTimeout(p.timer); p.timer = null;
        if (p.ws) { p.ws.replaced = true; p.ws.close(CLOSE.replaced, "replaced"); } // alte, halbtote Verbindung
        p.ws = ws; id = wantId; me = p; resumed = true;
      }
    }
    if (!me) {
      if (room.size >= L.maxPlayersPerRoom) { ws.close(CLOSE.full, "Raum voll"); if (room.size === 0) rooms.delete(key); return; }
      id = crypto.randomBytes(6).toString("base64url");
      me = { ws, key: crypto.randomBytes(18).toString("base64url"), presence: null, timer: null };
      room.set(id, me);
    }

    send(ws, { t: "welcome", id, key: me.key, resumed, room: roomId, peers: peersOf(room, id) });
    if (!resumed) broadcast(room, { t: "join", peer: id }, id);
    log(`${resumed ? "↻" : "+"} ${id} ${resumed ? "zurück in" : "betritt"} ${key} (${room.size} Spieler)`);

    let tokens = L.burst, last = Date.now(), bye = false;
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });

    ws.on("message", (raw) => {
      if (me.ws !== ws) return;
      const now = Date.now();
      tokens = Math.min(L.burst, tokens + (now - last) / 1000 * L.msgsPerSecond);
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
      } else if (m.t === "bye") {
        bye = true;
      }
    });

    ws.on("close", () => {
      if (ws.replaced || me.ws !== ws) return; // inzwischen neu verbunden
      me.ws = null;
      if (bye || ws.final || rooms.get(key) !== room) { removePeer(key, room, id); return; }
      // Unerwarteter Abbruch: Platz eine Weile freihalten
      log(`… ${id} in ${key} getrennt, wartet ${L.graceMs / 1000}s`);
      me.timer = setTimeout(() => removePeer(key, room, id), L.graceMs);
      me.timer.unref && me.timer.unref();
    });
  });

  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
    const now = Date.now();
    for (const [ip, list] of connects) if (!list.length || now - list[list.length - 1] > 60 * 1000) connects.delete(ip);
  }, 15000).unref();

  // Spieler endgültig entfernen (kein Freihalten), z. B. bei gesperrtem Spiel oder Notschalter
  function closeRooms(filter, code, reason) {
    for (const [k, room] of rooms) {
      if (!filter(k)) continue;
      for (const [id, p] of [...room]) {
        if (p.ws) { p.ws.final = true; p.ws.close(code, reason); } else removePeer(k, room, id);
      }
    }
  }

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
    // Spiel gelöscht/gesperrt: alle offenen Verbindungen trennen
    closeGame(gameId) { closeRooms((k) => k.startsWith(gameId + ":"), CLOSE.gone, "Spiel entfernt"); },
    // Notschalter: alle Verbindungen aller Spiele trennen
    closeAll(reason = "Wartung") { closeRooms(() => true, CLOSE.maintenance, reason); },
  };
}

module.exports = { attachRelay, LIMITS, CLOSE };
