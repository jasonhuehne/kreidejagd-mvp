// Spiel-Einstellungen ("Game settings" auf der Edit-Seite): Regeln pro Spiel, die der Relay durchsetzt und die das
// SDK als room.settings bekommt. Kein Design: das Aussehen baut der Ersteller per Prompt im eigenen Spiel.
//
// Reihenfolge: Vorlage (aus dem Spieltyp) < Code des Spiels < im Dashboard gespeichert. Der Server kennt die Zahlen
// im Code (noch) nicht; deshalb setzt er Spielerzahlen nur durch, wenn der Ersteller sie im Dashboard gespeichert hat.
// Alles andere gilt immer (Vorlage oder gespeichert). Grenzen des Plans kappen jeden Wert.
// Änderungen gelten für neue Lobbys; laufende Lobbys behalten ihre Regeln, bis sie leer sind.
"use strict";

// Feste Auswahlwerte; players wird gesondert geprüft (Zahlen, gekappt auf den Plan)
const CHOICES = {
  join: ["same", "code", "link"],          // eine Lobby für alle / Raumcode + Link / nur Link
  afterStart: ["lock", "watch", "open"],   // nach Spielstart: niemand Neues / Neue schauen zu / Neue spielen mit
  reconnect: [20, 60, 300],                // Sekunden, die ein Platz nach einem Abbruch frei bleibt (300 = Pro)
  chat: ["off", "lobby", "always"],
  kidSafe: [true, false],                  // strenger Filter: Zahlen, E-Mails, @Namen raus
  slowMode: [0, 5, 10],                    // Sekunden zwischen zwei Chat-Nachrichten pro Spieler (0 = normal)
  chatOpen: [true, false],                 // fertiges Chatfenster startet offen
  hostKick: [true, false],
  hostMute: [true, false],
  lbScope: ["game", "lobby", "both"],
  lbShow: ["manual", "always"],
};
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
const BASE = { reconnect: 20, kidSafe: false, slowMode: 0, chatOpen: false, hostKick: true, hostMute: true, lbScope: "game", lbShow: "manual" };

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
  return Object.keys(out).length ? out : null;
}

// Gespeicherte Einstellungen eines Spiels (neu: g.settings; alt: g.ui)
const savedOf = (g) => (g && g.settings) || fromUi(g && g.ui) || null;

// Gültige Werte für ein Spiel: Vorlage + Gespeichertes, gekappt auf den Plan.
// l = limitsFor(plan des Besitzers). Ergebnis: { values, saved: [Schlüssel], preset: { id, label }, caps }
function effectiveSettings(g, blocks, l = {}) {
  const cap = (l.relay && l.relay.maxPlayersPerRoom) || 8, pro = l.plan === "pro";
  const preset = presetFor(blocks);
  const saved = sanitizeSettings(savedOf(g), cap) || {};
  const v = { ...BASE, ...preset.values, players: { ...preset.values.players }, ...saved };
  v.players = { min: Math.min(v.players.min, cap), max: Math.min(v.players.max, cap) };
  if (v.players.min > v.players.max) v.players.min = v.players.max;
  if (v.reconnect === PRO_RECONNECT && !pro) v.reconnect = BASE.reconnect; // Pro ausgelaufen: zurück auf den Standard
  return { values: v, saved: Object.keys(saved), preset: { id: preset.id, label: preset.label },
    caps: { maxPlayers: cap, reconnect: pro ? CHOICES.reconnect : CHOICES.reconnect.filter((s) => s !== PRO_RECONNECT) } };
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
  return { players: v.players, join: v.join, afterStart: v.afterStart, reconnect: v.reconnect, chat: v.chat, kidSafe: v.kidSafe,
    slowMode: v.slowMode, hostKick: v.hostKick, hostMute: v.hostMute, fixed: eff.saved };
}

module.exports = { CHOICES, PRESETS, BASE, presetFor, fromUi, sanitizeSettings, savedOf, effectiveSettings, toUi, forGame };
