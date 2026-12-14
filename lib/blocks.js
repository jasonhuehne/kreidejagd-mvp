// Welche Bausteine nutzt ein Spiel? Wird bei jedem Upload/Update aus dem Code gelesen (HTML/JS) und am Spiel gespeichert.
// Nur genutzte Bausteine erscheinen unter "Game settings" auf der Edit-Seite, bekommen Einstellungen und werden vom Server bedient
// (Bestenliste, Chat, Raumzustand). Die Erkennung ist absichtlich großzügig: ein Treffer zu viel schaltet nur etwas frei,
// ein Treffer zu wenig würde ein Spiel kaputt machen.
"use strict";

const TEXT_FILE = /\.(html?|m?js)$/i;
const RULES = {
  lobby: /\blobby\s*\(/,                                         // Multiplayer.lobby({...})
  chat: /\bchatBox\b|\.chat\s*\.\s*(send|onMessage|messages)\b/,  // fertiges Chatfenster oder Chat-Daten
  leaderboard: /\bleaderboard(Box)?\s*\(/,                         // Multiplayer.leaderboard(...) / leaderboardBox(...)
  state: /\b(setState|onState|newSeed)\s*\(/,                      // gemeinsamer Raumzustand (newSeed: gemeinsamer Zufall)
  host: /\b(isHost|onHost|setHost)\b/,
  moderation: /\.\s*(kick|mute)\s*\(/,
  screen: /\bas\s*:\s*["'`]screen["'`]/,
  spectate: /\bas\s*:\s*["'`]spectator["'`]|\bspectators\s*\(/,      // Zuschauer
  teams: /\b(setTeam|joinTeam|makeTeams|teamOf)\s*\(/,           // Teams (liegen im Raumzustand)
  turns: /\b(setTurnOrder|nextTurn|onTurn)\s*\(|\bisMyTurn\b/,  // Zugreihenfolge (im Raumzustand)                          // Multiplayer.join({ as: "screen" }): Bildschirm + Handys
  timer: /\b(startTimer|timeLeft|onTimer|pauseTimer)\s*\(/,      // Timer mit Serverzeit (liegen im Raumzustand)
  secret: /\b(setSecret|onSecret)\s*\(/,                         // geheime Daten pro Spieler
  // Abgaben/Abstimmungen: room.submit("answer", …) mit Text-Schlüssel (lb.submit(1234) der Bestenliste zählt nicht)
  submit: /\.\s*(submit|vote)\s*\(\s*["'`]|\b(onSubmit|onReveal|waitingFor|allSubmitted|submissions|tally)\s*\(/,
};
// Fertige Ansichten, deren Aussehen der Konfigurator einstellt
const VIEWS = ["lobby", "chat", "leaderboard"];

// Ausdrückliche Angabe im Spiel (Jasons KI-Test 2026-12-14), für indirekte Aufrufe, die die Erkennung nicht sieht:
// <meta name="multiplayer-uses" content="leaderboard, chat"> (auch "hostjam-uses"). Ergänzt die Erkennung, ersetzt sie nicht.
const ALIASES = { spectators: "spectate", spectator: "spectate", turn: "turns", timers: "timer", votes: "submit", vote: "submit", submissions: "submit", leaderboards: "leaderboard", kick: "moderation", mute: "moderation", "shared-state": "state", room: null };
const META = /<meta\b[^>]*\bname\s*=\s*["']?(?:multiplayer|hostjam)-uses["']?[^>]*>/gi;
function declaredBlocks(text) {
  const out = [];
  for (const tag of text.match(META) || []) {
    const c = tag.match(/\bcontent\s*=\s*(["'])([^"']*)\1/i);
    for (const raw of (c ? c[2] : "").toLowerCase().split(/[\s,]+/)) {
      const n = Object.prototype.hasOwnProperty.call(ALIASES, raw) ? ALIASES[raw] : raw;
      if (n && RULES[n]) out.push(n);
    }
  }
  return out;
}

// files: Map(path -> Buffer). Ergebnis: sortierte Liste der genutzten Bausteine.
function detectBlocks(files) {
  const found = new Set();
  for (const [path, data] of files) {
    if (!TEXT_FILE.test(path)) continue;
    const text = data.toString("utf8");
    if (/\.html?$/i.test(path)) for (const b of declaredBlocks(text)) found.add(b);
    for (const [name, re] of Object.entries(RULES)) if (!found.has(name) && re.test(text)) found.add(name);
  }
  if (found.has("lobby")) found.add("chat"); // die fertige Lobby bringt das Chatfenster mit
  // Timer, Teams und Zugreihenfolge liegen im Raumzustand
  for (const b of ["timer", "teams", "turns"]) if (found.has(b)) found.add("state");
  return Object.keys(RULES).filter((n) => found.has(n));
}

// Singleplayer oder Multiplayer? Bestimmt die Größengrenze des Spiels (lib/limits.js).
// Multiplayer = das Spiel betritt einen Raum (Multiplayer.join, Lobby, Claude-Room-API) oder nutzt Raum-Bausteine.
// Die Bestenliste allein macht ein Spiel NICHT zum Multiplayer-Spiel. Im Zweifel Multiplayer (kleinere Grenze).
const ROOM_BLOCKS = ["lobby", "chat", "state", "host", "moderation", "screen", "timer", "secret", "submit", "spectate", "teams", "turns"];
const JOINS_ROOM = /\bMultiplayer\s*\.\s*join\s*\(|\buse\s*\(\s*["'`]room["'`]\s*\)|\bonPeers\s*\(/;
const BLOCK_LABEL = { lobby: "a lobby (Multiplayer.lobby)", chat: "the chat", state: "shared room state (setState/onState)", host: "host controls", moderation: "kick/mute", screen: "a shared screen (as: \"screen\")",
  timer: "timers", secret: "secret player data", submit: "submissions/votes", spectate: "spectators", teams: "teams", turns: "turn order" };
// Ergebnis mit Begründung, die Ersteller im Dashboard und die KI im Connector sehen (Transparenz)
function classifyGame(files, blocks = detectBlocks(files)) {
  const used = blocks.filter((b) => ROOM_BLOCKS.includes(b));
  if (used.length) return { type: "multiplayer", reason: `Uses ${used.map((b) => BLOCK_LABEL[b]).join(", ")}.` };
  for (const [path, data] of files) {
    if (!TEXT_FILE.test(path)) continue;
    const m = data.toString("utf8").match(JOINS_ROOM);
    if (m) return { type: "multiplayer", reason: `Joins a multiplayer room (${m[0].replace(/\s+/g, "")}…) in ${path}.` };
  }
  return { type: "singleplayer", reason: blocks.includes("leaderboard")
    ? "No room, lobby, chat or shared state in the code; a leaderboard alone stays singleplayer."
    : "No room, lobby, chat or shared state in the code." };
}
const gameType = (files, blocks) => classifyGame(files, blocks).type;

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

module.exports = { declaredBlocks, detectBlocks, gameType, classifyGame, uiForBlocks, views, VIEWS, BLOCKS: Object.keys(RULES) };
