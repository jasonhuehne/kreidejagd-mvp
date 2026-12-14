// Generischer WebSocket-Relay: kennt keine Spiele, nur Räume.
// Räume gehören immer zu einem Spiel (?game=<id>), damit sich verschiedene Spiele nie vermischen.
// Dieses Modul ist bewusst austauschbar (z. B. gegen Supabase Realtime oder Cloudflare/PartyKit),
// solange das SDK dieselben Ereignisse bekommt.
//
// Reconnect: Jeder Spieler bekommt im welcome einen geheimen Schlüssel (key). Reißt die Verbindung ab
// (Handy-Bildschirm aus, WLAN-Wechsel), bleibt sein Platz GRACE_MS lang frei, mit Presence. Kommt er mit
// ?peer=<id>&key=<key> zurück, behält er seine ID und die anderen merken nichts. Wer bewusst geht, schickt
// {t:"bye"} und ist sofort weg.
//
// Bausteine für Party- und Rundenspiele (der Relay kennt das Spiel trotzdem nicht):
// - Raumzustand: ein JSON-Objekt pro Raum. {t:"state", d:{feld: wert}} ändert einzelne Felder (null löscht),
//   alle (auch der Absender) bekommen die Änderung in derselben Reihenfolge. Neue Spieler erhalten den Stand im welcome.
//   Der Zustand lebt, solange jemand im Raum ist (inkl. Reconnect-Frist).
// - Host: der Server bestimmt genau einen Host (zuerst der Erste im Raum). Geht er endgültig, wird der nächste Host.
//   Der Host kann abgeben ({t:"sethost"}), die Lobby einstellen ({t:"lobby"}) und Spieler entfernen ({t:"kick"}).
// - Lobby: maxPlayers und locked gelten nur für neue Spieler; wer mit Schlüssel zurückkommt, darf immer rein.
//   started merkt sich, ob der Host das Spiel gestartet hat (für die fertige Lobby-Ansicht im SDK).
// - Namen: jeder Spieler hat einen Anzeigenamen (?name=… oder {t:"name"}), gefiltert und gekürzt.
// - Chat: {t:"chat", text} geht durch den Textfilter (Links raus, gesperrte Wörter ***), die letzten 50 Zeilen
//   bekommen neue Spieler im welcome. Der Host kann stummschalten ({t:"mute"}).
// - Moderation: Host kann entfernen (kick) und auf Wunsch die IP für diesen Raum sperren (ban).
//
// Party-Bausteine (Bildschirm + Handys, Jackbox-Stil):
// - Rollen: ?as=screen verbindet einen Bildschirm (Fernseher/Laptop). Er zählt nicht als Spieler (nicht bei maxPlayers,
//   locked und den Spielern pro Spiel), darf auch in gesperrte Räume und wird Host (Bildschirme haben beim Host Vorrang).
// - Beitrittscode: jeder Raum hat einen kurzen, serverweit eindeutigen Code (code im welcome). Die Beitrittsseite der
//   Plattform (/join) findet damit Spiel und Raum (findCode). ?room=<code> im selben Spiel führt in denselben Raum.
// - Serverzeit: welcome enthält now; {t:"time"} -> {t:"time", now}, damit alle dieselbe Uhr haben (Timer im SDK).
// - Geheimes pro Spieler: {t:"secret", peer, d} (nur Host) geht nur an diesen Spieler und bleibt bei Reconnect.
// - Abgaben: {t:"submit", key, d} (nur Spieler). Den Wert sehen Host und Absender, alle anderen nur, DASS abgegeben
//   wurde (hidden: true statt d).
// - Zuschauer: ?as=spectator schaut nur zu: zählt nicht als Spieler, kommt auch in volle/gesperrte Räume (eigene Grenze),
//   gibt nichts ab. Host-Vorrang: Bildschirm vor Spieler vor Zuschauer.
// Spiel-Einstellungen (lib/game-settings.js, "Game settings" im Dashboard): settingsFor(gameId) wird beim Anlegen eines
//   Raums gelesen und gilt, bis er leer ist. Durchgesetzt: eine Lobby für alle (join "same"), Spielerzahl (nur wenn im
//   Dashboard festgelegt), Zuschauen statt Abweisen nach Spielstart (afterStart "watch"), Reconnect-Frist, Chat aus /
//   nur in der Lobby / kindersicher / Langsam-Modus, Host darf entfernen bzw. stummschalten. welcome enthält settings.
// - Abwesend: Verbindung weg (Reconnect-Frist) oder {t:"away", d:true} (Tab im Hintergrund, Handy gesperrt) ->
//   {t:"away", peer, away} an alle; peers im welcome haben away. {t:"reveal", key} (Host) deckt auf, {t:"clear", key?} (Host) setzt zurück. Neuer Host bekommt alle Werte.
"use strict";
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const LIMITS = {
  maxMessageBytes: 16 * 1024,
  maxPayloadBytes: 64 * 1024, // harte Transportgrenze (darüber trennt ws die Verbindung); die Grenze pro Raum wird selbst geprüft und verworfen
  maxPlayersPerRoom: 16,
  msgsPerSecond: 60, // Token-Bucket pro Verbindung
  burst: 120,
  idPattern: /^[A-Za-z0-9_-]{1,64}$/,
  graceMs: 20 * 1000, // so lange bleibt der Platz nach einem Verbindungsabbruch frei
  maxPerIp: 40,       // gleichzeitige Verbindungen pro IP
  connectsPerMin: 120, // neue Verbindungen pro IP und Minute
  maxStateBytes: 64 * 1024, // gemeinsamer Raumzustand (JSON) pro Raum
  chatHistory: 50,          // so viele Chat-Zeilen sehen neue Spieler
  chatMaxChars: 300,
  chatPerSecond: 1, chatBurst: 5, // Chat-Ratenlimit pro Spieler
  nameMaxChars: 24,
  roomMsgsPerSecond: 200,   // alle Spieler eines Raums zusammen
  maxPresenceBytes: 2048,
  maxPlayersPerGame: 400,   // gleichzeitig über alle Räume eines Spiels
  maxConnections: 2000,     // Server gesamt
  idleCloseMs: 30 * 60 * 1000, // Raum ohne jede Nachricht so lange: schließen
  maxRoomsPerGame: Infinity, // gleichzeitige Räume pro Spiel; 1 = alle Spieler landen im einen Raum des Spiels
  sweepMs: 15000,           // Takt für Ping und Aufräumen
  maxScreensPerRoom: 2,     // Bildschirme (?as=screen) pro Raum, zählen nicht als Spieler
  maxSpectatorsPerRoom: 10, // Zuschauer (?as=spectator) pro Raum
  secretBytes: 2048,        // geheime Daten pro Spieler (room.setSecret)
  submitKeys: 10,           // gleichzeitige Abgaben-Runden pro Raum (room.submit("answer", …))
  submitBytes: 1024,        // ein abgegebener Wert
};
const CODE_ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // ohne I, L, O, 0, 1 (wie im SDK)
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;

// Text für Chat und Namen säubern: Steuerzeichen raus, Links unbrauchbar machen (Phishing), gesperrte Wörter ersetzen.
const { isOffensive, maskOffensive } = require("./wordfilter");

// Chat-Text: Steuerzeichen raus, Links raus, Beleidigungen (Standardliste + Admin-Wortliste) mit Sternchen
function cleanText(text, max, blockedWords = []) {
  let t = String(text).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  t = t.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link removed]")
       .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|de|ru|xyz|gg|ly|me|co|app|link|site|info|biz|tk|top)\b(?:\/\S*)?/gi, "[link removed]");
  return maskOffensive(t, blockedWords);
}
// Kindersicherer Chat (Einstellung kidSafe): keine Kontaktdaten. E-Mails, @Namen, lange Zahlen (Telefon) und
// Messenger-Namen werden ersetzt, damit Fremde sich nicht außerhalb des Spiels verabreden können.
const MESSENGERS = /\b(insta(gram)?|snap(chat)?|discord|whats ?app|telegram|tik ?tok|signal|kik|skype|wechat|line id)\b/gi;
function kidSafeText(t) {
  return t.replace(/\S+@\S+\.\S+/g, "[hidden]")
    .replace(/(^|\s)@[\w.]{2,}/g, "$1[hidden]")
    .replace(/(?:\d[\s.\-()/+]*){6,}/g, "[number hidden] ")
    .replace(MESSENGERS, "***")
    .replace(/\s+/g, " ").trim();
}

// Schließ-Codes, nach denen das SDK nicht neu verbindet (siehe multiplayer.js)
const CLOSE = { badId: 4000, full: 4001, locked: 4002, origin: 4003, gone: 4004, idle: 4008, replaced: 4009, kicked: 4010, gameFull: 4011, roomsFull: 4012,
  tooMany: 4029, serverFull: 4013, singleplayer: 4014, maintenance: 4503,
  restart: 1012 }; // Standard-Code "Service Restart": Server wird neu gestartet, das SDK verbindet selbst neu

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Grenzen pro Raum, gruppiert wie lib/limits.js (Thread "Plattform-Limits"): limitsFor(gameId) kann sie pro Spiel/Plan
// überschreiben. Gelesen beim Anlegen eines Raums; der Raum behält sie, bis er leer ist.
function roomLimitsFrom(L, over = {}) {
  // Akzeptiert das ganze limitsFor(plan)-Objekt ({ relay, state, chat, names }) oder nur dessen relay-Gruppe
  if (over && over.relay === undefined && Number.isFinite(over.maxPlayersPerRoom)) over = { relay: over };
  const g = (name) => (over && typeof over[name] === "object" && over[name]) || {};
  const pick = (grp, key, def) => (Number.isFinite(g(grp)[key]) ? g(grp)[key] : def);
  return {
    maxPlayers: pick("relay", "maxPlayersPerRoom", L.maxPlayersPerRoom),
    msgsPerSecond: pick("relay", "msgsPerSecond", L.msgsPerSecond),
    burst: pick("relay", "burst", L.burst),
    maxMessageBytes: Math.min(L.maxPayloadBytes, pick("relay", "maxMessageBytes", L.maxMessageBytes)),
    maxPresenceBytes: pick("relay", "maxPresenceBytes", L.maxPresenceBytes),
    roomMsgsPerSecond: pick("relay", "roomMsgsPerSecond", L.roomMsgsPerSecond),
    maxPlayersPerGame: pick("relay", "maxPlayersPerGame", L.maxPlayersPerGame),
    idleCloseMs: pick("relay", "idleCloseMs", L.idleCloseMs),
    maxRoomsPerGame: pick("relay", "maxRoomsPerGame", L.maxRoomsPerGame),
    stateBytes: pick("state", "maxBytes", L.maxStateBytes),
    chatMaxChars: pick("chat", "maxChars", L.chatMaxChars),
    chatPerSecond: pick("chat", "perSecond", L.chatPerSecond),
    chatBurst: pick("chat", "burst", L.chatBurst),
    chatHistory: pick("chat", "historySize", L.chatHistory),
    nameMaxChars: pick("names", "maxChars", L.nameMaxChars),
    maxScreens: pick("party", "maxScreensPerRoom", L.maxScreensPerRoom),
    maxSpectators: pick("party", "maxSpectatorsPerRoom", L.maxSpectatorsPerRoom),
    secretBytes: pick("party", "secretBytes", L.secretBytes),
    submitKeys: pick("party", "submitKeys", L.submitKeys),
    submitBytes: pick("party", "submitBytes", L.submitBytes),
  };
}

function attachRelay(server, { settingsFor = () => null, limitsFor = () => ({}), blockedWords = () => [], gameExists = () => true, ipOf = (req) => req.socket.remoteAddress || "?", originAllowed = () => true, onRoomClosed = () => {}, onJoin = () => {}, onLeave = () => {}, featuresOf = () => null, typeOf = () => "multiplayer", testRoomOk = () => false, maxTestRooms = 3, maxTestPlayers = 8, limits = {}, log = () => {} } = {}) {
  const L = { ...LIMITS, ...Object.fromEntries(Object.entries(limits).filter(([, v]) => v !== undefined)) };
  /** rooms: "<game>:<room>" -> { peers: Map(peerId -> { ws|null, key, presence, timer }), state, stateBytes, host, lobby } */
  const rooms = new Map();
  const perIp = new Map();    // ip -> offene Verbindungen
  const connects = new Map(); // ip -> [Zeitpunkte] der letzten Minute
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: L.maxPayloadBytes });

  const send = (ws, obj) => { if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); };
  function broadcast(room, obj, exceptId) {
    const s = JSON.stringify(obj);
    for (const [id, p] of room.peers) if (id !== exceptId && p.ws && p.ws.readyState === p.ws.OPEN) p.ws.send(s);
  }
  const peersOf = (room, exceptId) => [...room.peers].filter(([pid]) => pid !== exceptId).map(([pid, p]) => ({ peer: pid, name: p.name, presence: p.presence, role: p.role, ...(isAway(p) ? { away: true } : {}) }));
  const isAway = (p) => !p.ws || !!p.hidden;
  const RANK = { screen: 3, player: 2, spectator: 1 }; // Vorrang beim Host
  function setAway(room, id, p) {
    const a = isAway(p);
    if (a === !!p.awaySent) return;
    p.awaySent = a;
    broadcast(room, { t: "away", peer: id, away: a }, id);
  }
  const countRole = (room, role) => { let n = 0; for (const p of room.peers.values()) if (p.role === role) n++; return n; };
  // Beitrittscodes: code -> Raum-Schlüssel "<game>:<room>", serverweit eindeutig (für die Beitrittsseite /join)
  const codes = new Map();
  function assignCode(key, roomId) {
    if (CODE_RE.test(roomId) && !codes.has(roomId)) { codes.set(roomId, key); return roomId; }
    for (let i = 0; i < 50; i++) {
      let c = "";
      for (const b of crypto.randomBytes(5)) c += CODE_ABC[b % CODE_ABC.length];
      if (!codes.has(c)) { codes.set(c, key); return c; }
    }
    return null;
  }
  // Abgaben, wie ein Spieler sie sieht: Host (und nach dem Aufdecken alle) sieht Werte, sonst nur true; eigener Wert immer
  function subsView(room, viewer) {
    if (!room.subs) return {};
    const out = {};
    for (const [k, s] of room.subs) {
      const d = {}, hidden = [];
      for (const [pid, v] of s.d) if (s.revealed || viewer === room.host || viewer === pid) d[pid] = v; else hidden.push(pid);
      out[k] = { revealed: s.revealed, d, hidden };
    }
    return out;
  }
  // Neuer Host: allen melden, und er bekommt alle verdeckten Abgaben
  function hostChanged(room) {
    broadcast(room, { t: "host", peer: room.host });
    const h = room.host && room.peers.get(room.host);
    if (h && room.subs && room.subs.size) send(h.ws, { t: "subs", d: subsView(room, room.host) });
  }
  // Chat, Mute- und Bannlisten entstehen erst, wenn ein Spiel sie benutzt (spart Speicher bei Spielen ohne Chat)
  const gameLimits = (gameId) => {
    let over = {};
    try { over = limitsFor(gameId) || {}; } catch (e) { log(`limitsFor(${gameId}) fehlgeschlagen: ${e.message}`); }
    return roomLimitsFrom(L, over);
  };
  // Test-Räume (lib/testrun.js) zählen nicht gegen die Lobbys des Plans, nur gegen ihre eigene kleine Grenze
  const gameRooms = (gameId, test = false) => { let n = 0; for (const r of rooms.values()) if (r.gameId === gameId && !!r.test === test) n++; return n; };
  const newRoom = (gameId, lim = gameLimits(gameId)) => {
    const now = Date.now();
    return { lim, lastActive: now, roomTokens: lim.roomMsgsPerSecond, roomLast: now, peers: new Map(), state: {}, stateBytes: 2, host: null, lobby: { maxPlayers: lim.maxPlayers, locked: false, started: false },
      chat: null, muted: null, banned: null, chatSeq: 0, features: features(gameId), code: null, subs: null, settings: null };
  };
  // Einstellungen des Spiels (null = keine, z. B. lokaler Test-Raum): beim Anlegen des Raums lesen und festhalten
  const settingsOf = (gameId) => { try { const s = settingsFor(gameId); return s && typeof s === "object" ? s : null; } catch (e) { log(`settingsFor(${gameId}): ${e.message}`); return null; } };
  // Zuschauer und Bildschirme pro Raum: Grenze des Plans, ggf. kleiner laut Einstellung (watchers 0 = keine Zuschauer)
  const specCap = (room) => Math.min(room.lim.maxSpectators, room.settings && Number.isInteger(room.settings.watchers) ? room.settings.watchers : Infinity);
  const screenCap = (room) => Math.min(room.lim.maxScreens, room.settings && Number.isInteger(room.settings.screens) ? room.settings.screens : Infinity);
  const TEAM = "$team:";
  const fixedMax = (room) => { const s = room.settings; return s && s.players && (s.fixed || []).includes("players") ? s.players.max : null; };
  // Raum ist leer: weg damit, und wer an ihm hängt (z. B. Bestenliste pro Lobby) räumt mit auf
  function closeRoom(key, room) {
    if (rooms.get(key) !== room) return;
    rooms.delete(key);
    if (room.code && codes.get(room.code) === key) codes.delete(room.code);
    try { onRoomClosed(room.gameId, key.slice(room.gameId.length + 1)); } catch (e) { log(`onRoomClosed: ${e.message}`); }
  }
  // Genutzte Bausteine des Spiels (null = alles erlaubt). Chat und Zustand gibt es nur, wenn das Spiel sie nutzt.
  const features = (gameId) => { try { const f = featuresOf(gameId); return Array.isArray(f) ? new Set(f) : null; } catch { return null; } };
  const uses = (room, block) => !room.features || room.features.has(block);
  let guestNo = 0;
  // Namen mit gesperrten Wörtern werden nicht übernommen (kein "****" als Name)
  const cleanName = (n, lim) => {
    if (isOffensive(String(n || ""), blockedWords())) return "";
    return cleanText(n || "", lim.nameMaxChars, []).replace(/\[link removed\]/g, "").trim();
  };

  function removePeer(key, room, id) {
    const p = room.peers.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    room.peers.delete(id);
    broadcast(room, { t: "leave", peer: id });
    if (room.host === id) {
      // Nächster Host: Bildschirm vor Spieler vor Zuschauer, bei Gleichstand wer am längsten im Raum ist (Reihenfolge der Map)
      const all = [...room.peers.keys()];
      let best = null;
      for (const pid of all) if (!best || RANK[room.peers.get(pid).role] > RANK[room.peers.get(best).role]) best = pid;
      room.host = best;
      if (room.host) hostChanged(room);
    }
    if (p.role === "player") countGame(room.gameId, -1);
    try { onLeave(room.gameId, Date.now() - (p.joinedAt || Date.now())); } catch (e) { log(`onLeave: ${e.message}`); }
    if (room.peers.size === 0) closeRoom(key, room);
    log(`- ${id} verlässt ${key} (${room.peers.size} Spieler)`);
  }

  function allowConnect(ip) {
    const now = Date.now();
    const list = (connects.get(ip) || []).filter(t => now - t < 60 * 1000);
    if (list.length >= L.connectsPerMin) { connects.set(ip, list); return false; }
    list.push(now); connects.set(ip, list);
    return true;
  }

  const gamePlayers = new Map(); // gameId -> Spieler in allen Räumen (für maxPlayersPerGame)
  const countGame = (gameId, d) => { const n = (gamePlayers.get(gameId) || 0) + d; if (n > 0) gamePlayers.set(gameId, n); else gamePlayers.delete(gameId); };

  let shuttingDown = false;
  wss.on("connection", (ws, req) => {
    // Ohne error-Listener wirft ws Protokollfehler (z. B. Nachricht über maxPayload) als uncaughtException:
    // ein einzelner Spieler könnte so den ganzen Server neu starten lassen. ws trennt die Verbindung danach selbst.
    ws.on("error", (e) => log(`WebSocket-Fehler: ${e && e.message}`));
    if (shuttingDown) { ws.close(CLOSE.restart, "server restart"); return; }
    const ip = ipOf(req);
    if (wss.clients.size > L.maxConnections) { ws.close(CLOSE.serverFull, "server full"); return; }
    if (!originAllowed(req.headers.origin || "", req)) { ws.close(CLOSE.origin, "origin not allowed"); return; }
    if ((perIp.get(ip) || 0) >= L.maxPerIp || !allowConnect(ip)) { ws.close(CLOSE.tooMany, "too many connections"); return; }
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    ws.on("close", () => { const n = (perIp.get(ip) || 1) - 1; if (n > 0) perIp.set(ip, n); else perIp.delete(ip); });

    const url = new URL(req.url, "http://x");
    let roomId = url.searchParams.get("room") || "";
    const gameId = url.searchParams.get("game") || "_lokal";
    if (!L.idPattern.test(roomId) || !L.idPattern.test(gameId)) { ws.close(CLOSE.badId, "ungueltige Raum-ID"); return; }
    if (!gameExists(gameId, url.searchParams.get("key") || "")) { ws.close(CLOSE.gone, "Spiel nicht gefunden"); return; }
    // Als Singleplayer eingestuft (kein Multiplayer im hochgeladenen Code): auch nachgeladener Code kommt nicht in einen Raum.
    // Sonst ließe sich die größere Singleplayer-Grenze mit verstecktem Multiplayer umgehen.
    if (typeOf(gameId) === "singleplayer") { ws.close(CLOSE.singleplayer, "singleplayer game"); return; }

    const as = url.searchParams.get("as");
    let role = as === "screen" || as === "spectator" ? as : "player";
    let key = `${gameId}:${roomId}`;
    let room = rooms.get(key);
    // Beitrittscode statt Raum-ID (z. B. Code vom Bildschirm eines Raums "MAIN"): gleicher Raum, wenn er zu diesem Spiel gehört
    if (!room && codes.has(roomId.toUpperCase())) {
      const k = codes.get(roomId.toUpperCase());
      if (k.startsWith(gameId + ":") && rooms.has(k)) { key = k; room = rooms.get(k); roomId = k.slice(gameId.length + 1); }
    }
    // Mehrspieler-Test des Erstellers (Testansicht /test/<spiel>): eigener Raum mit signierter Marke, unabhängig von Plan-Lobbys
    const test = !room && !!url.searchParams.get("test") && testRoomOk(gameId, roomId, url.searchParams.get("test"));
    if (test) {
      const lim = gameLimits(gameId), settings = settingsOf(gameId);
      if (gameRooms(gameId, true) >= maxTestRooms) { ws.close(CLOSE.roomsFull, "rooms full"); return; }
      room = newRoom(gameId, lim); room.gameId = gameId; room.settings = settings; room.test = true; rooms.set(key, room); room.code = assignCode(key, roomId);
      room.lobby.maxPlayers = Math.max(1, Math.min(lim.maxPlayers, fixedMax(room) || maxTestPlayers, maxTestPlayers));
    }
    if (!room) {
      const lim = gameLimits(gameId), settings = settingsOf(gameId);
      // Nur ein Raum pro Spiel erlaubt (Plan oder Einstellung "eine Lobby für alle"): Raum-ID egal, alle kommen in den einen Raum
      if (lim.maxRoomsPerGame === 1 || (settings && settings.join === "same")) { roomId = "MAIN"; key = `${gameId}:${roomId}`; room = rooms.get(key); }
      else if (gameRooms(gameId) >= lim.maxRoomsPerGame) { ws.close(CLOSE.roomsFull, "rooms full"); return; }
      if (!room) {
        room = newRoom(gameId, lim); room.gameId = gameId; room.settings = settings; rooms.set(key, room); room.code = assignCode(key, roomId);
        const max = fixedMax(room);
        if (max) room.lobby.maxPlayers = Math.max(1, Math.min(lim.maxPlayers, max));
      }
    }

    // Wiederkehrer mit gültigem Schlüssel: gleicher Platz, gleiche ID, Presence bleibt
    const wantId = url.searchParams.get("peer"), wantKey = url.searchParams.get("key") || "";
    let id = null, me = null, resumed = false;
    if (wantId && room.peers.has(wantId)) {
      const p = room.peers.get(wantId);
      const a = Buffer.from(p.key), b = Buffer.from(wantKey);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        clearTimeout(p.timer); p.timer = null;
        if (p.ws) { p.ws.replaced = true; p.ws.close(CLOSE.replaced, "replaced"); } // alte, halbtote Verbindung
        p.ws = ws; id = wantId; me = p; resumed = true;
      }
    }
    if (!me) {
      // Einstellung "Neue schauen zu": nach Spielstart (gesperrt) kommt ein neuer Spieler als Zuschauer rein, solange Platz ist
      // Gesperrt (die fertige Lobby sperrt beim Start, außer bei "Plays along"): Neue kommen nicht rein oder schauen zu
      const st = room.settings, closed = room.lobby.locked;
      if (role === "player" && closed && st && st.afterStart === "watch" && countRole(room, "spectator") < specCap(room)) role = "spectator";
      // Bildschirme zählen nicht als Spieler: eigene Grenze, dürfen auch in gesperrte Räume (z. B. Fernseher neu geladen)
      const refuse = room.banned && room.banned.has(ip) ? [CLOSE.kicked, "kicked"]
        : role === "screen" ? (countRole(room, "screen") >= screenCap(room) ? [CLOSE.full, "full"] : null)
        : role === "spectator" ? (countRole(room, "spectator") >= specCap(room) ? [CLOSE.full, "full"] : null)
        : closed ? [CLOSE.locked, "locked"]
        : countRole(room, "player") >= Math.min(room.lim.maxPlayers, room.lobby.maxPlayers) ? [CLOSE.full, "full"]
        : (gamePlayers.get(gameId) || 0) >= room.lim.maxPlayersPerGame ? [CLOSE.gameFull, "game full"] : null;
      if (refuse) { ws.close(refuse[0], refuse[1]); if (room.peers.size === 0) closeRoom(key, room); return; }
      id = crypto.randomBytes(6).toString("base64url");
      me = { ws, ip, role, key: crypto.randomBytes(18).toString("base64url"), presence: null, timer: null, joinedAt: Date.now(), secret: null,
        name: cleanName(url.searchParams.get("name"), room.lim) || (role === "screen" ? "Screen" : `${role === "spectator" ? "Viewer" : "Player"} ${(guestNo = guestNo % 999 + 1)}`) };
      room.peers.set(id, me);
      if (role === "player") {
        countGame(gameId, 1);
        try { onJoin(gameId, gamePlayers.get(gameId) || 0); } catch (e) { log(`onJoin: ${e.message}`); }
      }
      if (!room.host) room.host = id;
    }
    // Höherer Rang übernimmt den Host: ein Bildschirm von einem Spieler, ein Spieler von einem Zuschauer
    let screenTakesHost = false;
    if (!resumed && room.host !== id && RANK[role] > RANK[(room.peers.get(room.host) || {}).role || "spectator"]) { room.host = id; screenTakesHost = true; }

    send(ws, { t: "welcome", settings: room.settings, id, key: me.key, name: me.name, role: me.role, code: room.code, now: Date.now(), secret: me.secret, subs: subsView(room, id), resumed, rate: { perSecond: room.lim.msgsPerSecond, burst: room.lim.burst, room: room.lim.roomMsgsPerSecond }, room: roomId, peers: peersOf(room, id), state: room.state, host: room.host,
      lobby: room.lobby, singleRoom: room.lim.maxRoomsPerGame === 1, chat: room.chat || [], muted: room.muted ? [...room.muted] : [] });
    if (!resumed) broadcast(room, { t: "join", peer: id, name: me.name, role: me.role }, id);
    if (screenTakesHost) broadcast(room, { t: "host", peer: id }, id);
    if (resumed) setAway(room, id, me); // wieder da
    log(`${resumed ? "↻" : "+"} ${id} ${resumed ? "zurück in" : "betritt"} ${key} (${room.peers.size} Spieler)`);

    const lim = room.lim;
    let tokens = lim.burst, last = Date.now(), bye = false, warnedAt = 0;
    // Verworfene Nachrichten nicht still schlucken: höchstens alle 2 s ein Hinweis an den Absender (Transparenz für Ersteller)
    const tooFast = (scope, now) => { if (now - warnedAt < 2000) return; warnedAt = now;
      send(ws, { t: "error", code: "too_fast", scope, max: scope === "room" ? lim.roomMsgsPerSecond : lim.msgsPerSecond }); };
    // Langsam-Modus (Einstellung slowMode): eine Chat-Nachricht alle N Sekunden, ohne Puffer
    const slow = room.settings && room.settings.slowMode > 0 ? room.settings.slowMode : 0;
    const chatRate = slow ? 1 / slow : lim.chatPerSecond, chatBurst = slow ? 1 : lim.chatBurst;
    let chatTokens = chatBurst, chatLast = Date.now();
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });

    ws.on("message", (raw) => {
      if (me.ws !== ws) return;
      const now = Date.now();
      tokens = Math.min(lim.burst, tokens + (now - last) / 1000 * lim.msgsPerSecond);
      last = now;
      if (tokens < 1) { tooFast("player", now); return; }
      tokens -= 1;
      if (raw.length > lim.maxMessageBytes) { send(ws, { t: "error", code: "message_too_large", max: lim.maxMessageBytes }); return; }
      // Raum gesamt: verhindert, dass viele Spieler zusammen den Server fluten
      room.roomTokens = Math.min(lim.roomMsgsPerSecond, room.roomTokens + (now - room.roomLast) / 1000 * lim.roomMsgsPerSecond);
      room.roomLast = now;
      if (room.roomTokens < 1) { tooFast("room", now); return; }
      room.roomTokens -= 1;
      room.lastActive = now;

      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== "object") return;

      const isHost = room.host === id;
      if (m.t === "presence") {
        if (JSON.stringify(m.d ?? null).length > lim.maxPresenceBytes) { send(ws, { t: "error", code: "presence_too_large", max: lim.maxPresenceBytes }); return; }
        me.presence = m.d ?? null;
        broadcast(room, { t: "presence", peer: id, d: me.presence }, id);
      } else if (m.t === "msg" && typeof m.type === "string" && m.type.length <= 64) {
        if (typeof m.to === "string") {
          const target = room.peers.get(m.to);
          if (target) send(target.ws, { t: "msg", from: id, type: m.type, d: m.d ?? null });
        } else {
          broadcast(room, { t: "msg", from: id, type: m.type, d: m.d ?? null }, id);
        }
      } else if (m.t === "state" && isPlainObject(m.d)) {
        if (!uses(room, "state")) { send(ws, { t: "error", code: "not_used", block: "state" }); return; }
        // Teams laut Game settings: nur der Host verteilt (pick "host"), höchstens teams.count Teams, auf Wunsch gleich groß
        const ts = room.settings && room.settings.teams;
        const teamKeys = ts ? Object.keys(m.d).filter((k) => k.startsWith(TEAM)) : [];
        if (teamKeys.length && ts.pick === "host" && !isHost) { send(ws, { t: "error", code: "not_allowed", what: "pick teams", state: room.state }); return; }
        // Felder einzeln übernehmen; null löscht. Wird der Zustand zu groß, bleibt alles beim Alten.
        const next = { ...room.state };
        for (const [k, v] of Object.entries(m.d)) {
          if (k.length > 128 || k === "__proto__") continue;
          if (v === null) delete next[k]; else next[k] = v;
        }
        if (teamKeys.length) {
          const sizes = new Map();
          for (const [k, t] of Object.entries(next)) if (k.startsWith(TEAM) && t != null) sizes.set(t, (sizes.get(t) || 0) + 1);
          if (sizes.size > ts.count) { send(ws, { t: "error", code: "too_many_teams", max: ts.count, state: room.state }); return; }
          // Gleich groß: wer sich selbst ein Team aussucht, darf nicht in ein Team, das schon mehr als die anderen hat
          const fair = Math.ceil(countRole(room, "player") / ts.count);
          if (ts.balance && !isHost && teamKeys.some((k) => next[k] != null && sizes.get(next[k]) > fair)) { send(ws, { t: "error", code: "team_full", max: fair, state: room.state }); return; }
        }
        const bytes = Buffer.byteLength(JSON.stringify(next));
        if (bytes > lim.stateBytes) { send(ws, { t: "error", code: "state_too_large", max: lim.stateBytes, state: room.state }); return; } // Absender auf Server-Stand zurücksetzen
        room.state = next; room.stateBytes = bytes;
        broadcast(room, { t: "state", from: id, d: m.d }); // auch an den Absender: alle wenden in gleicher Reihenfolge an
      } else if (m.t === "lobby" && isPlainObject(m.d)) {
        if (!isHost) { send(ws, { t: "error", code: "not_host" }); return; }
        const d = m.d, max = fixedMax(room), s = room.settings;
        // Im Dashboard festgelegte Spielerzahl: der Code kann sie nicht überschreiten, und Start erst ab der Mindestzahl
        if (Number.isInteger(d.maxPlayers)) room.lobby.maxPlayers = Math.max(1, Math.min(lim.maxPlayers, max || Infinity, d.maxPlayers));
        if (d.started === true && !room.lobby.started && max && countRole(room, "player") < s.players.min) {
          send(ws, { t: "error", code: "not_enough_players", min: s.players.min }); return;
        }
        if (typeof d.locked === "boolean") room.lobby.locked = d.locked;
        if (typeof d.started === "boolean") room.lobby.started = d.started;
        broadcast(room, { t: "lobby", d: room.lobby });
      } else if (m.t === "sethost" && typeof m.peer === "string") {
        if (!isHost) { send(ws, { t: "error", code: "not_host" }); return; }
        if (!room.peers.has(m.peer) || m.peer === id) return;
        room.host = m.peer;
        hostChanged(room);
      } else if (m.t === "kick" && typeof m.peer === "string") {
        if (!isHost) { send(ws, { t: "error", code: "not_host" }); return; }
        if (room.settings && room.settings.hostKick === false) { send(ws, { t: "error", code: "not_allowed", what: "kick" }); return; }
        const target = room.peers.get(m.peer);
        if (!target || m.peer === id) return;
        log(`✕ ${m.peer} aus ${key} entfernt (Host ${id})`);
        // ban: auch nicht mit neuem Tab wieder rein. Sperrt die IP für diesen Raum, also ggf. das ganze WLAN (Schule, Familie)
        if (m.ban === true && target.ip) (room.banned || (room.banned = new Set())).add(target.ip);
        if (target.ws) { target.ws.final = true; target.ws.close(CLOSE.kicked, "kicked"); }
        else removePeer(key, room, m.peer);
      } else if (m.t === "mute" && typeof m.peer === "string") {
        if (!isHost) { send(ws, { t: "error", code: "not_host" }); return; }
        if (room.settings && room.settings.hostMute === false) { send(ws, { t: "error", code: "not_allowed", what: "mute" }); return; }
        if (!room.peers.has(m.peer) || m.peer === id) return;
        room.muted = room.muted || new Set();
        if (m.muted === false) room.muted.delete(m.peer); else room.muted.add(m.peer);
        broadcast(room, { t: "mute", peer: m.peer, muted: room.muted.has(m.peer) });
      } else if (m.t === "name" && typeof m.name === "string") {
        const n = cleanName(m.name, lim);
        if (!n && m.name.trim()) { send(ws, { t: "error", code: "name_not_allowed" }); return; }
        if (!n || n === me.name) return;
        me.name = n;
        broadcast(room, { t: "name", peer: id, name: n });
      } else if (m.t === "chat" && typeof m.text === "string") {
        if (!uses(room, "chat")) { send(ws, { t: "error", code: "not_used", block: "chat" }); return; }
        if (room.muted && room.muted.has(id)) { send(ws, { t: "error", code: "muted" }); return; }
        const cs = room.settings || {};
        if (cs.chat === "off") { send(ws, { t: "error", code: "chat_off" }); return; }
        if (cs.chat === "lobby" && room.lobby.started) { send(ws, { t: "error", code: "chat_lobby_only" }); return; }
        if (cs.spectatorChat === false && me.role === "spectator") { send(ws, { t: "error", code: "not_allowed", what: "chat as a watcher" }); return; }
        chatTokens = Math.min(chatBurst, chatTokens + (now - chatLast) / 1000 * chatRate);
        chatLast = now;
        if (chatTokens < 1) { send(ws, { t: "error", code: "chat_too_fast", ...(slow ? { wait: slow } : {}) }); return; }
        chatTokens -= 1;
        let text = cleanText(m.text, lim.chatMaxChars, blockedWords());
        if (cs.kidSafe) text = kidSafeText(text);
        if (!text) return;
        const line = { id: ++room.chatSeq, from: id, name: me.name, text, at: now };
        (room.chat || (room.chat = [])).push(line);
        while (room.chat.length > lim.chatHistory) room.chat.shift();
        broadcast(room, { t: "chat", m: line });
      } else if (m.t === "away") {
        me.hidden = m.d === true;
        setAway(room, id, me);
      } else if (m.t === "time") {
        send(ws, { t: "time", c: m.c, now: Date.now() });
      } else if (m.t === "secret" && typeof m.peer === "string") {
        if (!uses(room, "secret")) { send(ws, { t: "error", code: "not_used", block: "secret" }); return; }
        if (!isHost) { send(ws, { t: "error", code: "not_host" }); return; }
        const target = room.peers.get(m.peer);
        if (!target) return;
        const d = m.d ?? null;
        if (JSON.stringify(d).length > lim.secretBytes) { send(ws, { t: "error", code: "secret_too_large", max: lim.secretBytes }); return; }
        target.secret = d;
        send(target.ws, { t: "secret", d });
      } else if (m.t === "submit" && typeof m.key === "string" && m.key.length <= 64) {
        if (!uses(room, "submit")) { send(ws, { t: "error", code: "not_used", block: "submit" }); return; }
        if (me.role !== "player") { send(ws, { t: "error", code: "not_player" }); return; }
        room.subs = room.subs || new Map();
        let s = room.subs.get(m.key);
        if (!s) {
          if (room.subs.size >= lim.submitKeys) { send(ws, { t: "error", code: "too_many_keys", max: lim.submitKeys }); return; }
          s = { revealed: false, d: new Map() }; room.subs.set(m.key, s);
        }
        if (s.revealed) { send(ws, { t: "error", code: "submit_closed", key: m.key }); return; }
        const d = m.d ?? null;
        if (JSON.stringify(d).length > lim.submitBytes) { send(ws, { t: "error", code: "submit_too_large", max: lim.submitBytes }); return; }
        if (d === null) s.d.delete(id); else s.d.set(id, d); // null = Abgabe zurückziehen
        // Wert nur an Host und Absender, alle anderen erfahren nur, dass (nicht was) abgegeben wurde
        const full = JSON.stringify({ t: "submit", key: m.key, from: id, d }), hidden = JSON.stringify({ t: "submit", key: m.key, from: id, d: null, ...(d === null ? {} : { hidden: true }) });
        for (const [pid, p] of room.peers) if (p.ws && p.ws.readyState === p.ws.OPEN) p.ws.send(pid === id || pid === room.host ? full : hidden);
      } else if (m.t === "reveal" && typeof m.key === "string") {
        if (!isHost) { send(ws, { t: "error", code: "not_host" }); return; }
        const s = room.subs && room.subs.get(m.key);
        if (!s) return;
        s.revealed = true;
        broadcast(room, { t: "reveal", key: m.key, d: Object.fromEntries(s.d) });
      } else if (m.t === "clear") {
        if (!isHost) { send(ws, { t: "error", code: "not_host" }); return; }
        if (!room.subs) return;
        if (typeof m.key === "string") room.subs.delete(m.key); else room.subs.clear();
        broadcast(room, { t: "clear", ...(typeof m.key === "string" ? { key: m.key } : {}) });
      } else if (m.t === "bye") {
        bye = true;
      }
    });

    ws.on("close", () => {
      if (ws.replaced || me.ws !== ws) return; // inzwischen neu verbunden
      me.ws = null;
      if (bye || ws.final || rooms.get(key) !== room) { removePeer(key, room, id); return; }
      // Unerwarteter Abbruch: Platz eine Weile freihalten
      // Einstellung reconnect, nur wenn der Ersteller sie festgelegt hat; sonst die Frist des Servers (RELAY_GRACE_MS)
      const rs = room.settings, grace = rs && rs.reconnect > 0 && (rs.fixed || []).includes("reconnect") ? rs.reconnect * 1000 : L.graceMs;
      log(`… ${id} in ${key} getrennt, wartet ${grace / 1000}s`);
      setAway(room, id, me);
      me.timer = setTimeout(() => removePeer(key, room, id), grace);
      me.timer.unref && me.timer.unref();
    });
  });

  const sweepTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
    const now = Date.now();
    // Räume ohne jede Nachricht (z. B. vergessene Tabs) schließen
    for (const [k, room] of rooms) if (now - room.lastActive > room.lim.idleCloseMs) closeRooms((x) => x === k, CLOSE.idle, "idle");
    for (const [ip, list] of connects) if (!list.length || now - list[list.length - 1] > 60 * 1000) connects.delete(ip);
  }, L.sweepMs).unref();

  // Spieler endgültig entfernen (kein Freihalten), z. B. bei gesperrtem Spiel oder Notschalter
  function closeRooms(filter, code, reason) {
    for (const [k, room] of rooms) {
      if (!filter(k)) continue;
      for (const [id, p] of [...room.peers]) {
        if (p.ws) { p.ws.final = true; p.ws.close(code, reason); } else removePeer(k, room, id);
      }
    }
  }

  return {
    stats() {
      let players = 0;
      for (const r of rooms.values()) players += r.peers.size;
      return { rooms: rooms.size, players };
    },
    // Live-Zahlen für ein Spiel (Dashboard)
    gameStats(gameId) {
      let r = 0, players = 0;
      for (const [k, room] of rooms) if (k.startsWith(gameId + ":")) { r++; players += room.peers.size; }
      return { rooms: r, players };
    },
    hasRoom(gameId, roomId) { return rooms.has(`${gameId}:${roomId}`); },
    // Beitrittsseite: Code -> { gameId, roomId } eines offenen Raums, sonst null
    findCode(code) {
      const c = String(code || "").trim().toUpperCase();
      const k = CODE_RE.test(c) && codes.get(c);
      const room = k && rooms.get(k);
      return room ? { gameId: room.gameId, roomId: k.slice(room.gameId.length + 1) } : null;
    },
    // Spiel gelöscht/gesperrt: alle offenen Verbindungen trennen
    closeGame(gameId) { closeRooms((k) => k.startsWith(gameId + ":"), CLOSE.gone, "Spiel entfernt"); },
    // Notschalter: alle Verbindungen aller Spiele trennen
    closeAll(reason = "Wartung") { closeRooms(() => true, CLOSE.maintenance, reason); },
    // Server fährt herunter (Deploy/Neustart): keine neuen Spieler mehr, alle bekommen 1012 und verbinden neu
    shutdown() {
      shuttingDown = true;
      clearInterval(sweepTimer);
      for (const ws of wss.clients) { ws.final = true; try { ws.close(CLOSE.restart, "server restart"); } catch { /* schon zu */ } }
    },
    // Wer nach dem Schließen nicht antwortet, wird hart getrennt
    connections() { return wss.clients.size; },
    terminate() { for (const ws of wss.clients) try { ws.terminate(); } catch { /* egal */ } },
  };
}

module.exports = { attachRelay, LIMITS, CLOSE, cleanText, kidSafeText, isOffensive };
