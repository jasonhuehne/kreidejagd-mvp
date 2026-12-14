// Spiel-Einstellungen ("Game settings" auf der Edit-Seite): Regeln pro Spiel, die der Relay durchsetzt und die das
// SDK als room.settings bekommt. Kein Design: das Aussehen baut der Ersteller per Prompt im eigenen Spiel.
//
// Reihenfolge: Vorlage (aus dem Spieltyp) < Code des Spiels < im Dashboard gespeichert. Der Server kennt die Zahlen
// im Code (noch) nicht; deshalb setzt er Spielerzahlen nur durch, wenn der Ersteller sie im Dashboard gespeichert hat.
// Alles andere gilt immer (Vorlage oder gespeichert). Grenzen des Plans kappen jeden Wert.
// Änderungen gelten für neue Lobbys; laufende Lobbys behalten ihre Regeln, bis sie leer sind.
"use strict";
const { sanitizeRules: sanitizePoints } = require("./scoring");

// Feste Auswahlwerte; players wird gesondert geprüft (Zahlen, gekappt auf den Plan)
const CHOICES = {
  join: ["same", "code", "link"],          // eine Lobby für alle / Raumcode + Link / nur Link
  afterStart: ["lock", "watch", "open"],   // nach Spielstart: niemand Neues / Neue schauen zu / Neue spielen mit
  reconnect: [20, 60, 300],                // Sekunden, die ein Platz nach einem Abbruch frei bleibt (300 = Pro)
  chat: ["off", "lobby", "always"],
  addChat: [true, false],                  // Chat nachrüsten: Spiel ohne Chat im Code bekommt das fertige Chatfenster
  kidSafe: [true, false],                  // strenger Filter: Zahlen, E-Mails, @Namen raus
  slowMode: [0, 5, 10],                    // Sekunden zwischen zwei Chat-Nachrichten pro Spieler (0 = normal)
  chatOpen: [true, false],                 // fertiges Chatfenster startet offen
  hostKick: [true, false],
  hostMute: [true, false],
  lbScope: ["game", "lobby", "both"],
  lbShow: ["manual", "always"],
  lbOrder: ["auto", "high", "low"],         // auto = wie der Code es beim ersten Eintrag sagt
  lbReset: ["never", "daily", "weekly", "monthly"], // automatisch neu starten (UTC); daily/weekly/monthly = Pro
  teamCount: [2, 3, 4, 5, 6, 7, 8],         // gekappt auf party.maxTeams
  teamPick: ["players", "host"],            // Spieler wählen selbst / nur Host (bzw. das Spiel über den Host)
  teamBalance: [true, false],               // Teams gleich groß halten
  watchers: [0, 5, 10, 20, 50],             // Zuschauer pro Lobby (0 = keine), gekappt auf party.maxSpectatorsPerRoom
  spectatorChat: [true, false],
  roundTime: [0, 15, 30, 45, 60, 90, 120, 180], // Sekunden; 0 = das Spiel entscheidet
  turnTime: [0, 15, 30, 60, 120],           // Sekunden pro Zug, danach automatisch weiter; 0 = aus
  screens: [1, 2, 3, 4],                    // Bildschirme pro Lobby, gekappt auf party.maxScreensPerRoom
};
const SCORE_LIMIT = 1e12;
const PRO_RECONNECT = 300;

// Vorlagen nach Spieltyp (aus den genutzten Bausteinen erkannt). Erste passende gilt. Chat bleibt überall an:
// nutzt der Code den Chat, will der Ersteller ihn auch (abschalten nur bewusst im Dashboard).
const PRESETS = [
  { id: "party", label: "party game on a big screen", when: (b) => b.includes("screen"),
    values: { players: { min: 3, max: 8 }, join: "code", afterStart: "watch", chat: "always" } },
  { id: "teams", label: "team game", when: (b) => b.includes("teams"),
    values: { players: { min: 4, max: 8 }, join: "code", afterStart: "lock", chat: "always" } },
  { id: "turns", label: "turn-based game", when: (b) => b.includes("turns"),
    values: { players: { min: 2, max: 6 }, join: "code", afterStart: "lock", chat: "always" } },
  { id: "rounds", label: "quiz or round game", when: (b) => b.includes("submit") || b.includes("timer"),
    values: { players: { min: 3, max: 8 }, join: "code", afterStart: "watch", chat: "always" } },
  { id: "multiplayer", label: "multiplayer game", when: () => true,
    values: { players: { min: 2, max: 8 }, join: "code", afterStart: "lock", chat: "always" } },
];
const BASE = { addChat: false, reconnect: 20, kidSafe: false, slowMode: 0, chatOpen: false, hostKick: true, hostMute: true, lbScope: "game", lbShow: "manual",
  lbOrder: "auto", lbReset: "never", lbMin: null, lbMax: null, lbRate: null, lbPoints: null, teamCount: 2, teamPick: "players", teamBalance: false, spectatorChat: true,
  roundTime: 0, turnTime: 0 }; // watchers und screens: Standard = Grenze des Plans

const presetFor = (blocks = []) => PRESETS.find((p) => p.when(blocks));

// Ältere Spiele haben noch die Customize-Schalter (g.ui): in Einstellungen übersetzen
function fromUi(ui) {
  if (!ui || typeof ui !== "object") return null;
  const out = {}, l = ui.lobby || {}, c = ui.chat || {}, lb = ui.leaderboard || {};
  if (l.newLobby === false) out.join = "same"; else if (l.invite === "link") out.join = "link"; else if (l.invite === "code" && l.newLobby === true) out.join = "code";
  if (l.lockOnStart === false) out.afterStart = "open";
  if (l.chat === false) out.chat = "off";
  if (typeof c.open === "boolean") out.chatOpen = c.open;
  if (CHOICES.lbScope.includes(lb.scope)) out.lbScope = lb.scope;
  if (CHOICES.lbShow.includes(lb.show)) out.lbShow = lb.show;
  return Object.keys(out).length ? out : null;
}

// Eingabe prüfen: Unbekanntes fällt weg. cap = maxPlayersPerRoom des Plans. Liefert null, wenn nichts übrig bleibt.
function sanitizeSettings(input, cap = 32) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const out = {};
  for (const [k, allowed] of Object.entries(CHOICES)) if (allowed.includes(input[k])) out[k] = input[k];
  const p = input.players;
  if (p && typeof p === "object") {
    let min = Number.isInteger(p.min) ? p.min : null, max = Number.isInteger(p.max) ? p.max : null;
    if (max !== null) max = Math.max(1, Math.min(cap, max));
    if (min !== null) min = Math.max(1, Math.min(max || cap, min));
    if (min !== null && max !== null) out.players = { min, max };
  }
  // Erlaubter Bereich für Bestenlisten-Punkte (gegen erfundene Werte); null = keine Grenze
  for (const k of ["lbMin", "lbMax"]) {
    const n = input[k];
    if (n === null) out[k] = null;
    else if (typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= SCORE_LIMIT) out[k] = n;
  }
  // Punkte-Regeln: der Server zählt Punkte aus Ereignissen (lib/scoring.js); null = aus
  if ("lbPoints" in input) out.lbPoints = sanitizePoints(input.lbPoints);
  // Höchstens so viele Punkte pro Sekunde Spielzeit (nur wenn höher besser ist); null = keine Grenze
  if (input.lbRate === null) out.lbRate = null;
  else if (typeof input.lbRate === "number" && Number.isFinite(input.lbRate) && input.lbRate > 0 && input.lbRate <= SCORE_LIMIT) out.lbRate = input.lbRate;
  if (typeof out.lbMin === "number" && typeof out.lbMax === "number" && out.lbMin > out.lbMax) [out.lbMin, out.lbMax] = [out.lbMax, out.lbMin];
  return Object.keys(out).length ? out : null;
}

// Startwerte aus dem Code (beim Upload gelesen): lobby({ minPlayers: 2, maxPlayers: 6 }) / setLobby({ maxPlayers: 6 }).
// Liegen zwischen Vorlage und Dashboard: der Code gewinnt gegen die Vorlage, das Dashboard gegen den Code.
const TEXT_FILE = /\.(html?|m?js)$/i;
function fromCode(files) {
  let min = null, max = null;
  for (const [path, data] of files || []) {
    if (!TEXT_FILE.test(path)) continue;
    const t = data.toString("utf8");
    const a = t.match(/\bminPlayers\s*:\s*(\d{1,2})\b/), b = t.match(/\bmaxPlayers\s*:\s*(\d{1,2})\b/);
    if (a && min === null) min = +a[1];
    if (b && max === null) max = +b[1];
  }
  if (min === null && max === null) return null;
  return { players: { ...(min !== null ? { min: Math.max(1, min) } : {}), ...(max !== null ? { max: Math.max(1, max) } : {}) } };
}

// Greifen die Einstellungen im Spiel wirklich? Manche Werte setzt der Server immer durch (Spielerzahl beim Beitritt, Chat,
// Zuschauer, Host-Rechte …). Andere hängen davon ab, wie der Code gebaut ist: Teams, Rundenzeit, Mindestzahl, Nachzügler.
// Beim Upload gelesen (und bei älteren Spielen einmal nachgeholt). Ergebnis: Schlüssel -> { why, value? } für jede
// Einstellung, die das Spiel (vermutlich) NICHT liest; leer = alles greift. Die Edit-Seite und der Connector sagen das klar.
const CODE_USE_VERSION = 1;
const strs = (t) => [...t.matchAll(/["'`]([^"'`\n]{1,32})["'`]/g)].map((m) => m[1]);
function codeUse(files) {
  let text = "";
  for (const [path, data] of files || []) if (TEXT_FILE.test(path)) text += "\n" + data.toString("utf8");
  const has = (re) => re.test(text), out = {};
  // Liest das Spiel den Wert? room.settings.teams, s.teams.count (s = room.settings), const { roundTime } = room.settings
  const reads = { teams: /settings\??\.\s*teams\b|\.teams\??\.\s*count\b/, roundTime: /\.\s*roundTime\b/ };
  const readsSettings = (key) => reads[key].test(text) || new RegExp(`\\{[^{}]*\\b${key}\\b[^{}]*\\}\\s*=\\s*[\\w.$?]*settings\\b`).test(text);
  // Teams: folgt, wenn das Spiel die Anzahl liest (settings.teams, teamNames()) oder makeTeams() ohne Namen aufruft
  if (has(/\b(setTeam|joinTeam|makeTeams|teamOf)\s*\(/) && !readsSettings("teams") && !has(/\bteamNames\s*\(|\bmakeTeams\s*\(\s*\)/)) {
    const names = new Set();
    for (const m of text.matchAll(/\bmakeTeams\s*\(\s*\[([^\]]{0,400})\]/g)) strs(m[1]).forEach((n) => names.add(n));
    if (!names.size) for (const m of text.matchAll(/\b(?:joinTeam\s*\(|setTeam\s*\([^,()]{1,60},)\s*["'`]([^"'`\n]{1,32})["'`]/g)) names.add(m[1]);
    out.teamCount = { why: "fixed", ...(names.size >= 2 ? { value: names.size } : {}) };
  }
  // Rundenzeit: greift bei startTimer(name) ohne Sekunden, beim Timer "round" und wenn das Spiel settings.roundTime liest
  if (has(/\b(startTimer|timeLeft|onTimer|pauseTimer)\s*\(/) && !readsSettings("roundTime")
    && !has(/\bstartTimer\s*\(\s*(["'`][^"'`]*["'`]|[\w.$]+)\s*\)/) && !has(/\bstartTimer\s*\(\s*["'`]round["'`]/)) out.roundTime = { why: "fixed" };
  // Mindestzahl und Nachzügler: der Server prüft sie beim Start bzw. in gesperrten Lobbys. Ohne fertige Lobby muss das Spiel
  // selbst mit setLobby({ started: true, locked: true }) starten, sonst merkt der Server den Start nicht.
  const readyLobby = has(/\blobby\s*\(/);
  if (!readyLobby && !has(/\bstarted\s*:\s*(true|!0)/)) out.playersMin = { why: "no_start" };
  if (!readyLobby && !has(/\blocked\s*:\s*(true|!0)/)) out.afterStart = { why: "no_lock" };
  return { v: CODE_USE_VERSION, ignores: out };
}

// Gespeicherte Einstellungen eines Spiels (neu: g.settings; alt: g.ui)
const savedOf = (g) => (g && g.settings) || fromUi(g && g.ui) || null;

// Gültige Werte für ein Spiel: Vorlage + Gespeichertes, gekappt auf den Plan.
// l = limitsFor(plan des Besitzers). Ergebnis: { values, saved: [Schlüssel], preset: { id, label }, caps }
function effectiveSettings(g, blocks, l = {}) {
  const cap = (l.relay && l.relay.maxPlayersPerRoom) || 8, pro = l.plan === "pro", party = l.party || {};
  const maxTeams = party.maxTeams || 4, maxWatch = party.maxSpectatorsPerRoom ?? 10, maxScreens = party.maxScreensPerRoom || 2;
  const autoReset = !!(l.leaderboard && l.leaderboard.autoReset);
  const preset = presetFor(blocks);
  const saved = sanitizeSettings(savedOf(g), cap) || {};
  const code = (g && g.codeSettings) || {};
  const v = { ...BASE, watchers: maxWatch, screens: maxScreens, ...preset.values, players: { ...preset.values.players, ...(code.players || {}) }, ...saved };
  v.players = { min: Math.min(v.players.min, cap), max: Math.min(v.players.max, cap) };
  if (v.players.min > v.players.max) v.players.min = v.players.max;
  // Pro ausgelaufen oder Plan kleiner: auf das zurück, was der Plan erlaubt
  if (v.reconnect === PRO_RECONNECT && !pro) v.reconnect = BASE.reconnect;
  if (v.lbReset !== "never" && !autoReset) v.lbReset = "never";
  v.teamCount = Math.min(v.teamCount, maxTeams); v.watchers = Math.min(v.watchers, maxWatch); v.screens = Math.min(v.screens, maxScreens);
  // Was der Code (vermutlich) nicht liest: nur für Funktionen, die das Spiel nutzt bzw. Werte, bei denen es etwas ausmacht
  const ign = (g && g.codeUse && g.codeUse.ignores) || {}, ignores = {};
  if (ign.teamCount && blocks.includes("teams")) ignores.teamCount = ign.teamCount;
  if (ign.roundTime && blocks.includes("timer")) ignores.roundTime = ign.roundTime;
  if (ign.playersMin && v.players.min > 1) ignores.playersMin = ign.playersMin;
  if (ign.afterStart && v.afterStart !== "open") ignores.afterStart = ign.afterStart;
  return { values: v, saved: Object.keys(saved), ignores, fromCode: code.players && !saved.players ? ["players"] : [], preset: { id: preset.id, label: preset.label },
    caps: { maxPlayers: cap, reconnect: pro ? CHOICES.reconnect : CHOICES.reconnect.filter((s) => s !== PRO_RECONNECT),
      maxTeams, maxWatchers: maxWatch, maxScreens, lbReset: autoReset ? CHOICES.lbReset : ["never"] } };
}

// Für die fertigen SDK-Ansichten (window.HOST_INFO.ui, Schlüssel wie Multiplayer.UI_DEFAULTS)
function toUi(v) {
  return {
    lobby: { invite: v.join === "link" ? "link" : "code", newLobby: v.join !== "same", lockOnStart: v.afterStart !== "open", chat: v.chat !== "off" },
    chat: { open: !!v.chatOpen },
    leaderboard: { scope: v.lbScope, show: v.lbShow },
  };
}

// Was im Spiel ankommt (room.settings, HOST_INFO.settings): Werte + welche der Ersteller festgelegt hat
function forGame(eff) {
  const v = eff.values;
  return { players: v.players, join: v.join, afterStart: v.afterStart, reconnect: v.reconnect, chat: v.chat, addChat: v.addChat, kidSafe: v.kidSafe,
    slowMode: v.slowMode, hostKick: v.hostKick, hostMute: v.hostMute,
    teams: { count: v.teamCount, pick: v.teamPick, balance: v.teamBalance }, watchers: v.watchers, spectatorChat: v.spectatorChat,
    roundTime: v.roundTime, turnTime: v.turnTime, screens: v.screens, fixed: eff.saved };
}

// Regeln für die dauerhaften Bestenlisten des Spiels (lib/leaderboard.js)
function leaderboardRules(eff) {
  const v = eff.values;
  return { order: v.lbOrder === "high" ? "desc" : v.lbOrder === "low" ? "asc" : null, reset: v.lbReset, min: v.lbMin, max: v.lbMax, rate: v.lbRate, points: v.lbPoints || null };
}

module.exports = { codeUse, CODE_USE_VERSION, fromCode, CHOICES, PRESETS, BASE, presetFor, fromUi, sanitizeSettings, savedOf, effectiveSettings, toUi, forGame, leaderboardRules };
