// Audit-Log: Kategorien, Filtern/Sortieren und CSV-Export.
// Jeder Eintrag: { at, actor, action, target, detail, category, userId?, gameId? }.
// Ältere Einträge haben keine Kategorie und keine IDs: Kategorie wird aus der Aktion abgeleitet,
// Zuordnung zu Spiel/Account über target (Spiel-ID bzw. E-Mail).
"use strict";

const CATEGORIES = {
  games: "Games", accounts: "Accounts", billing: "Billing", moderation: "Moderation", mail: "Mail", content: "Blog & jams", admin: "Admin",
};

function categoryOf(action) {
  const a = String(action || "");
  if (/^(user-plan|plan-|purchase|refund|subscription|billing-)/.test(a)) return "billing";
  if (/^(mail-|newsletter-|unsubscribe|subscribe)/.test(a)) return "mail";
  if (/^(post-|jam-|announce-)/.test(a)) return "content";
  if (/^(report|game-appeal|auto-hide|scan-|game-block|game-approve|user-block|user-unblock|kill-)/.test(a)) return "moderation";
  if (/^(game-upload|game-update|game-edit|game-address|game-delete-own|game-visibility|game-title)/.test(a)) return "games";
  if (/^(account-|login|api-key|oauth-)/.test(a)) return "accounts";
  if (/^(settings|game-reset-address|game-release-address|game-delete)/.test(a)) return "admin";
  return "admin";
}

const norm = (e) => ({ ...e, category: e.category || categoryOf(e.action) });

// Filter: category, q (Suchtext), from/to (ms), userId+email, gameId, sort ("asc"|"desc"), offset, limit
function query(entries, f = {}) {
  let list = entries.map(norm);
  if (f.category) { const cats = String(f.category).split(","); list = list.filter(e => cats.includes(e.category)); }
  if (f.from) list = list.filter(e => e.at >= Number(f.from));
  if (f.to) list = list.filter(e => e.at <= Number(f.to));
  if (f.userId || f.email) list = list.filter(e => (f.userId && e.userId === f.userId) || (f.email && (e.target === f.email || e.actor === f.email)));
  if (f.gameId) list = list.filter(e => e.gameId === f.gameId || e.target === f.gameId);
  if (f.q) {
    const q = String(f.q).toLowerCase();
    list = list.filter(e => [e.actor, e.action, e.target, e.detail].some(x => String(x || "").toLowerCase().includes(q)));
  }
  // Gespeichert ist neueste zuerst; bei gleicher Zeit bleibt die Reihenfolge des Geschehens erhalten
  if (f.sort === "asc") list.reverse();
  list.sort((a, b) => (f.sort === "asc" ? a.at - b.at : b.at - a.at));
  const total = list.length;
  const offset = Math.max(0, Number(f.offset) || 0), limit = Math.min(1000, Math.max(1, Number(f.limit) || 200));
  return { total, entries: list.slice(offset, offset + limit) };
}

const csvCell = (v) => {
  let s = String(v == null ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keine Formeln in Excel/Sheets
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function toCsv(entries) {
  const head = ["time", "category", "actor", "action", "target", "detail"];
  return [head.join(","), ...entries.map(e => [new Date(e.at).toISOString(), e.category, e.actor, e.action, e.target, e.detail].map(csvCell).join(","))].join("\n") + "\n";
}

module.exports = { CATEGORIES, categoryOf, query, toCsv };
