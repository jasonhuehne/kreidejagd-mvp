// Aussehen der fertigen SDK-Ansichten pro Spiel (Baustein-Konfigurator im Dashboard).
// Nur feste Auswahlwerte und Farben im Format #rrggbb: der Wert landet im Spiel, also nichts Freies durchlassen.
"use strict";

const CHOICES = {
  lobby: { variant: ["card", "sidebar", "bar"] },
  leaderboard: { variant: ["list", "podium", "compact"], scope: ["game", "lobby", "both"], show: ["manual", "always"] },
  chat: { variant: ["panel", "bubbles"], position: ["left", "right"] },
};
const FONTS = ["system", "game", "rounded", "serif", "mono"];
const COLOR = /^#[0-9a-f]{6}$/i;

// Unbekanntes wird weggelassen (dann gilt der Standard im SDK). Liefert null, wenn nichts übrig bleibt.
function sanitizeUi(input) {
  if (!input || typeof input !== "object") return null;
  const out = {};
  const t = input.theme;
  if (t && typeof t === "object") {
    const theme = {};
    for (const k of ["accent", "background", "text"]) if (typeof t[k] === "string" && COLOR.test(t[k])) theme[k] = t[k].toLowerCase();
    if (FONTS.includes(t.font)) theme.font = t.font;
    if (Number.isFinite(t.radius)) theme.radius = Math.max(0, Math.min(24, Math.round(t.radius)));
    if (Object.keys(theme).length) out.theme = theme;
  }
  for (const [block, fields] of Object.entries(CHOICES)) {
    const b = input[block];
    if (!b || typeof b !== "object") continue;
    const clean = {};
    for (const [k, allowed] of Object.entries(fields)) if (allowed.includes(b[k])) clean[k] = b[k];
    if (Object.keys(clean).length) out[block] = clean;
  }
  return Object.keys(out).length ? out : null;
}

module.exports = { sanitizeUi, CHOICES, FONTS };
