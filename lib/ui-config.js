// Schalter der fertigen SDK-Ansichten pro Spiel (Customize im Dashboard). Kein Design: das Aussehen übernehmen
// die Ansichten vom Spiel selbst. Nur feste Auswahlwerte bzw. true/false, der Wert landet im Spiel.
"use strict";

const CHOICES = {
  lobby: { invite: ["code", "link"], newLobby: [true, false], lockOnStart: [true, false], chat: [true, false] },
  chat: { open: [true, false] },
  leaderboard: { scope: ["game", "lobby", "both"], show: ["manual", "always"] },
};

// Unbekanntes (auch alte Design-Einstellungen wie theme/variant) wird weggelassen. Liefert null, wenn nichts übrig bleibt.
function sanitizeUi(input) {
  if (!input || typeof input !== "object") return null;
  const out = {};
  for (const [block, fields] of Object.entries(CHOICES)) {
    const b = input[block];
    if (!b || typeof b !== "object") continue;
    const clean = {};
    for (const [k, allowed] of Object.entries(fields)) if (allowed.includes(b[k])) clean[k] = b[k];
    if (Object.keys(clean).length) out[block] = clean;
  }
  return Object.keys(out).length ? out : null;
}

module.exports = { sanitizeUi, CHOICES };
