"use strict";
// Mehrspieler-Test vor dem Teilen (Jasons KI-Test 2026-12-14): Testansicht /test/<spiel> öffnet das Spiel mehrmals
// nebeneinander, jeder Rahmen ist ein echter Spieler in einem eigenen Test-Raum auf dem echten Relay.
// Zwei signierte Marken (HMAC, Geheimnis bleibt in der Datenbank, übersteht Neustarts):
//  - Link-Marke (24 h): erlaubt das Öffnen der Testansicht ohne Anmeldung (Link aus dem MCP-Werkzeug test_game)
//  - Raum-Marke (6 h): erlaubt dem Relay einen Test-Raum "T…" zusätzlich zu den Lobbys des Plans.
// Test-Räume zählen nicht gegen die Lobby-Grenze, sind aber pro Spiel begrenzt (MAX_TEST_ROOMS) und klein (MAX_TEST_PLAYERS).
const crypto = require("crypto");

const LINK_MS = 24 * 3600 * 1000;
const ROOM_MS = 6 * 3600 * 1000;
const MAX_TEST_PLAYERS = 8;
const MAX_TEST_ROOMS = 3;
const ROOM_RE = /^T[A-Z0-9]{6}$/;

function createTestRuns({ store, now = () => Date.now() }) {
  const meta = store.bucket("meta");
  let secret = meta.get("testSecret");
  if (!secret) secret = meta.put("testSecret", crypto.randomBytes(32).toString("hex"));
  const mac = (s) => crypto.createHmac("sha256", secret).update(s).digest("base64url").slice(0, 22);
  const sign = (kind, subject, ms) => { const exp = Math.floor((now() + ms) / 1000).toString(36); return `${exp}.${mac(`${kind}:${subject}:${exp}`)}`; };
  function verify(kind, subject, token) {
    const m = String(token || "").match(/^([0-9a-z]{1,10})\.([A-Za-z0-9_-]{22})$/);
    if (!m || parseInt(m[1], 36) * 1000 < now()) return false;
    const a = Buffer.from(mac(`${kind}:${subject}:${m[1]}`)), b = Buffer.from(m[2]);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const newRoom = () => "T" + crypto.randomBytes(6).toString("base64").replace(/[^A-Za-z0-9]/g, "").toUpperCase().padEnd(6, "X").slice(0, 6);
  return {
    linkToken: (gameId) => sign("link", gameId, LINK_MS),
    linkOk: (gameId, t) => verify("link", gameId, t),
    roomToken: (gameId, room) => sign("room", `${gameId}:${room}`, ROOM_MS),
    roomOk: (gameId, room, t) => ROOM_RE.test(room) && verify("room", `${gameId}:${room}`, t),
    newRoom,
    validRoom: (r) => ROOM_RE.test(String(r || "")),
  };
}

module.exports = { createTestRuns, MAX_TEST_PLAYERS, MAX_TEST_ROOMS };
