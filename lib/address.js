// Wunsch-Adresse eines Spiels (Pro): statt der zufälligen ID ein selbst gewählter Name,
// z. B. /g/meinspiel/ bzw. später https://meinspiel.<spiele-domain>/.
// Die interne ID bleibt immer gültig; Speicher, Lobbys und Bestenlisten hängen weiter an ihr.
// Der Name ist ein DNS-Label, darum nur a-z, 0-9 und Bindestrich.
"use strict";
const { isOffensive } = require("./wordfilter");

const MIN = 3, MAX = 30;
const RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// Namen, die nach Plattform, Infrastruktur oder Betrug klingen (ganzer Name). Dazu RESERVED_PARTS als
// Bestandteil (z. B. "lobbly-official"), damit niemand eine offiziell wirkende Subdomain bekommt.
const RESERVED = new Set([
  "www", "app", "api", "admin", "administrator", "root", "mail", "email", "smtp", "imap", "pop", "ftp", "ns", "ns1", "ns2", "dns", "mx",
  "static", "assets", "cdn", "img", "images", "media", "files", "upload", "uploads", "download", "downloads",
  "login", "logout", "signin", "signup", "register", "auth", "oauth", "sso", "account", "accounts", "billing", "pay", "payment", "payments",
  "checkout", "invoice", "dashboard", "settings", "profile", "moderator", "mod", "staff", "team", "official",
  "help", "support", "status", "docs", "doc", "guide", "faq", "blog", "news", "about", "legal", "terms", "privacy", "security", "abuse",
  "report", "contact", "discover", "new", "dev", "developer", "developers", "test", "staging", "preview", "demo", "beta", "internal",
  "g", "ws", "mcp", "connect", "health", "localhost", "hostjam", "lobbly", "lobbly-games", "spielhafen",
  "anthropic", "claude", "openai", "chatgpt", "gemini", "google", "apple", "microsoft", "discord", "steam", "paypal", "stripe",
]);
// Darf nirgends im Namen stecken (Plattform- oder Markenname)
const RESERVED_PARTS = ["hostjam", "lobbly", "admin", "official", "support", "login", "paypal"];

class AddressError extends Error { constructor(message) { super(message); this.status = 400; } }

// Prüft Form und Sperrlisten. blockedWords = Admin-Wortliste (Moderation). Liefert den bereinigten Namen.
function checkAddress(raw, { blockedWords = [] } = {}) {
  const name = String(raw || "").trim().toLowerCase();
  if (name.length < MIN || name.length > MAX) throw new AddressError(`The address must be ${MIN} to ${MAX} characters long.`);
  if (!RE.test(name)) throw new AddressError("Use only letters a-z, digits and hyphens (not at the start or end).");
  if (name.includes("--")) throw new AddressError("The address can't contain two hyphens in a row.");
  if (/^\d+$/.test(name)) throw new AddressError("The address needs at least one letter.");
  if (RESERVED.has(name) || RESERVED_PARTS.some(p => name.includes(p))) {
    throw new AddressError("This address is reserved. Please pick another one.");
  }
  if (isOffensive(name, blockedWords) || isOffensive(name.replace(/-/g, ""), blockedWords)) throw new AddressError("This address isn't allowed. Please pick another one.");
  const flat = name.replace(/-/g, "");
  for (const w of blockedWords) {
    const word = String(w).trim().toLowerCase().replace(/[^a-z0-9]/g, "");
    if (word && flat.includes(word)) throw new AddressError("This address isn't allowed. Please pick another one.");
  }
  return name;
}

module.exports = { checkAddress, AddressError, ADDRESS_MIN: MIN, ADDRESS_MAX: MAX, RESERVED };
