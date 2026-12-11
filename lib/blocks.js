// Welche Bausteine nutzt ein Spiel? Wird bei jedem Upload/Update aus dem Code gelesen (HTML/JS) und am Spiel gespeichert.
// Nur genutzte Bausteine erscheinen unter "Customize" im Dashboard, bekommen Einstellungen und werden vom Server bedient
// (Bestenliste, Chat, Raumzustand). Die Erkennung ist absichtlich großzügig: ein Treffer zu viel schaltet nur etwas frei,
// ein Treffer zu wenig würde ein Spiel kaputt machen.
"use strict";

const TEXT_FILE = /\.(html?|m?js)$/i;
const RULES = {
  lobby: /\blobby\s*\(/,                                         // Multiplayer.lobby({...})
  chat: /\bchatBox\b|\.chat\s*\.\s*(send|onMessage|messages)\b/,  // fertiges Chatfenster oder Chat-Daten
  leaderboard: /\bleaderboard(Box)?\s*\(/,                         // Multiplayer.leaderboard(...) / leaderboardBox(...)
  state: /\b(setState|onState)\s*\(/,                              // gemeinsamer Raumzustand
  host: /\b(isHost|onHost|setHost)\b/,
  moderation: /\.\s*(kick|mute)\s*\(/,
};
// Fertige Ansichten, deren Aussehen der Konfigurator einstellt
const VIEWS = ["lobby", "chat", "leaderboard"];

// files: Map(path -> Buffer). Ergebnis: sortierte Liste der genutzten Bausteine.
function detectBlocks(files) {
  const found = new Set();
  for (const [path, data] of files) {
    if (!TEXT_FILE.test(path)) continue;
    const text = data.toString("utf8");
    for (const [name, re] of Object.entries(RULES)) if (!found.has(name) && re.test(text)) found.add(name);
  }
  if (found.has("lobby")) found.add("chat"); // die fertige Lobby bringt das Chatfenster mit
  return Object.keys(RULES).filter((n) => found.has(n));
}

// Singleplayer oder Multiplayer? Bestimmt die Größengrenze des Spiels (lib/limits.js).
// Multiplayer = das Spiel betritt einen Raum (Multiplayer.join, Lobby, Claude-Room-API) oder nutzt Raum-Bausteine.
// Die Bestenliste allein macht ein Spiel NICHT zum Multiplayer-Spiel. Im Zweifel Multiplayer (kleinere Grenze).
const ROOM_BLOCKS = ["lobby", "chat", "state", "host", "moderation"];
const JOINS_ROOM = /\bMultiplayer\s*\.\s*join\s*\(|\buse\s*\(\s*["'`]room["'`]\s*\)|\bonPeers\s*\(/;
function gameType(files, blocks = detectBlocks(files)) {
  if (blocks.some((b) => ROOM_BLOCKS.includes(b))) return "multiplayer";
  for (const [path, data] of files) if (TEXT_FILE.test(path) && JOINS_ROOM.test(data.toString("utf8"))) return "multiplayer";
  return "singleplayer";
}

const views = (blocks) => VIEWS.filter((v) => (blocks || []).includes(v));

// Gespeicherte Schalter auf genutzte Ansichten beschränken (alte Design-Werte fallen über sanitizeUi weg)
function uiForBlocks(ui, blocks) {
  if (!ui) return null;
  const v = views(blocks);
  if (!v.length) return null;
  const out = {};
  for (const b of v) if (ui[b]) out[b] = ui[b];
  return Object.keys(out).length ? out : null;
}

module.exports = { detectBlocks, gameType, uiForBlocks, views, VIEWS, BLOCKS: Object.keys(RULES) };
