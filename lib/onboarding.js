// Onboarding für neue Accounts: Overlay über dem Dashboard (/dashboard?welcome, alte Links /welcome leiten dorthin).
// Kurze Schritte nacheinander, überspringbar, jederzeit über "Finish setting up" bzw. den Fuß wieder aufrufbar.
// Beta (lib/beta.js): ohne den Schritt "What's free" (Pro und Grenzen sind in der Beta ausgeblendet).
// Gespeichert wird nur, was sich nicht aus dem Account ablesen lässt (Planseite gesehen, übersprungen, fertig).
// Ob ein Name, eine KI-Verbindung oder ein Spiel da ist, wird jedes Mal frisch geprüft.
"use strict";

const STEPS = ["name", "ai", "game", "plan"];

// facts: { profiles, beta, hasName, aiConnected, gameCount }
// profiles = false: Plattform hat noch keine Profile, der Namens-Schritt fällt weg.
function status(user, facts) {
  const o = user.onboarding || {};
  const order = STEPS.filter(s => (s !== "name" || facts.profiles) && (s !== "plan" || !facts.beta));
  const all = {
    name: !!facts.hasName,
    ai: !!facts.aiConnected,
    game: facts.gameCount > 0,
    plan: !!(o.seen && o.seen.includes("plan")),
  };
  const steps = Object.fromEntries(order.map(s => [s, all[s]]));
  const doneCount = order.filter(s => steps[s]).length;
  return {
    steps, order, doneCount, total: order.length,
    complete: doneCount === order.length,
    finished: !!o.finishedAt, // "Go to dashboard" am Ende geklickt
    skipped: !!o.skippedAt,   // "Skip for now"
    // Dashboard-Karte "Finish setup": bis alles erledigt ist oder die Karte weggeklickt wurde
    showCard: doneCount < order.length && !o.hiddenAt,
  };
}

// Aktion aus dem Onboarding-Overlay oder der Dashboard-Karte. Liefert das Patch für den Account oder wirft bei Unsinn.
function apply(user, body) {
  const o = { ...(user.onboarding || {}) };
  const now = Date.now();
  switch (body && body.action) {
    case "seen": // Schritt angesehen, der sich nicht ablesen lässt (nur "plan")
      if (body.step !== "plan") throw Object.assign(new Error("Unknown step."), { status: 400 });
      o.seen = [...new Set([...(o.seen || []), "plan"])];
      break;
    case "skip": o.skippedAt = now; break;
    case "finish": o.finishedAt = now; break;
    case "hide": o.hiddenAt = now; break; // Karte im Dashboard ausblenden
    case "restart": delete o.hiddenAt; delete o.skippedAt; delete o.finishedAt; break;
    case "reset": return { onboarding: {} }; // ganz von vorn (z. B. Admin will es nochmal sehen)
    default: throw Object.assign(new Error("Unknown action."), { status: 400 });
  }
  return { onboarding: o };
}

module.exports = { STEPS, status, apply };
