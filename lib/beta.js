// Beta-Modus (Jason 2026-12-13): Für den Beta-Run ist Pro komplett ausgeklammert. Kein Kauf, kein Planvergleich,
// keine Schlösser oder PRO-Abzeichen, keine sichtbaren Grenzen (Nutzungsbalken, "x of y MB", Zahlen in FAQ und Pricing).
// Die Grenzen aus lib/limits.js gelten technisch weiter. Admins können weiterhin Pro schenken; solche Accounts
// bekommen die Funktionen, nur ohne Abzeichen. Statt Pro steht ein dezenter Hinweis "More is coming" mit "Notify me".
// An: Standard (BETA_MODE fehlt oder ist 1). Aus: BETA_MODE=0, dann ist alles wieder wie vor der Beta.
"use strict";

const on = (env = process.env) => env.BETA_MODE !== "0";

// Fehlertext für eine Pro-Funktion. what: Satzanfang, z. B. "Private games".
// Beta: ohne Pro zu nennen; sonst der bisherige Hinweis auf Pro.
function proOnly(what, { beta = on(), hint = "" } = {}) {
  return beta ? `${what} isn't available yet.${hint ? " " + hint : ""}` : `${what} is part of Pro.${hint ? " " + hint : ""}`;
}

// Name des Plans, wo Nutzer ihn sehen (Jason 2026-12-14): in der Beta heißt Free "Beta tester"
function planLabel(plan, { beta = on() } = {}) {
  return plan === "pro" ? "Pro" : beta ? "Beta tester" : "Free";
}

module.exports = { on, proOnly, planLabel };
