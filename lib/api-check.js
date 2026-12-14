"use strict";
// Schnelle Code-Prüfung für die KI (MCP test_game, Upload-Hinweise): Aufrufe, die es im SDK nicht gibt
// (room.foo(), Multiplayer.bar()), und indirekte Aufrufe, die die Baustein-Erkennung (lib/blocks.js) nicht sieht.
// Die bekannten Namen kommen direkt aus public/multiplayer.js, damit die Liste nie veraltet.
const fs = require("fs");
const path = require("path");

const TEXT_FILE = /\.(html?|m?js)$/i;

function sdkNames(src = fs.readFileSync(path.join(__dirname, "..", "public", "multiplayer.js"), "utf8")) {
  // Mitglieder des Raum-Objekts: "const room = {" bis zur schließenden Klammer auf derselben Einrückung
  const start = src.indexOf("      const room = {");
  const end = src.indexOf("\n      };", start);
  const room = new Set();
  if (start >= 0 && end > start) {
    for (const line of src.slice(start, end).split("\n")) {
      const m = line.match(/^ {8}(?:get |async )?([A-Za-z_$][\w$]*)\s*[(:,]/);
      if (m) room.add(m[1]);
    }
  }
  const mp = new Set();
  const g = src.match(/global\.Multiplayer\s*=\s*\{([^}]*)\}/);
  let body = g ? g[1] : "";
  for (let prev = null; prev !== body;) { prev = body; body = body.replace(/\([^()]*\)/g, ""); } // Klammern (Pfeilfunktionen) entfernen
  for (const part of body.split(",")) { const m = part.trim().match(/^([A-Za-z_$][\w$]*)/); if (m) mp.add(m[1]); }
  return { room, mp };
}

let cached = null;
const names = () => (cached = cached || sdkNames());
// Methoden, die jedes Objekt hat (room.toString() u. Ä.), nicht melden
const ANY = new Set(["toString", "valueOf", "hasOwnProperty", "constructor", "then"]);

// files: Map(path -> Buffer). Ergebnis: Liste kurzer englischer Hinweise (für die KI)
function checkApi(files) {
  const { room, mp } = names();
  const unknownRoom = new Map(), unknownMp = new Map();
  let indirect = null;
  for (const [file, data] of files) {
    if (!TEXT_FILE.test(file)) continue;
    const text = data.toString("utf8");
    if (!/\bMultiplayer\b/.test(text)) continue;
    for (const m of text.matchAll(/\bMultiplayer\s*\.\s*([A-Za-z_$][\w$]*)/g)) if (!mp.has(m[1]) && !m[1].startsWith("__") && !ANY.has(m[1])) unknownMp.set(m[1], file);
    for (const m of text.matchAll(/\broom\s*\.\s*([A-Za-z_$][\w$]*)/g)) if (!room.has(m[1]) && !ANY.has(m[1])) unknownRoom.set(m[1], file);
    if (!indirect && /\bMultiplayer\s*\[|\broom\s*\[\s*[A-Za-z_$"'`]|\{[^}]*\}\s*=\s*Multiplayer\b/.test(text)) indirect = file;
  }
  const out = [];
  if (unknownMp.size) out.push(`Multiplayer.${[...unknownMp.keys()].join("(), Multiplayer.")}() ${unknownMp.size === 1 ? "doesn't" : "don't"} exist in the SDK (in ${[...new Set(unknownMp.values())].join(", ")}). Check the API in get_game_guide.`);
  if (unknownRoom.size) out.push(`room.${[...unknownRoom.keys()].slice(0, 8).join(", room.")} ${unknownRoom.size === 1 ? "isn't" : "aren't"} part of the room API (in ${[...new Set(unknownRoom.values())].join(", ")}). If "room" is your own object, ignore this; otherwise check get_game_guide.`);
  if (indirect) out.push(`${indirect} calls Multiplayer indirectly (e.g. Multiplayer[name] or destructuring). Features are found by reading the code, so declare them: <meta name="multiplayer-uses" content="leaderboard, chat"> (see get_game_guide).`);
  return out;
}

module.exports = { checkApi, sdkNames };
