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

const views = (blocks) => VIEWS.filter((v) => (blocks || []).includes(v));

// Gespeicherte Aussehen-Einstellungen auf genutzte Ansichten beschränken (theme nur, wenn es überhaupt eine gibt)
function uiForBlocks(ui, blocks) {
  if (!ui) return null;
  const v = views(blocks);
  if (!v.length) return null;
  const out = {};
  if (ui.theme) out.theme = ui.theme;
  for (const b of v) if (ui[b]) out[b] = ui[b];
  return Object.keys(out).length ? out : null;
}

module.exports = { detectBlocks, uiForBlocks, views, VIEWS, BLOCKS: Object.keys(RULES) };
