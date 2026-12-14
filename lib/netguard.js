// Fremde Server in Spielen (Jason 2026-12-13: Spiele dürfen fremde APIs nutzen).
// Spiele bleiben in der Sandbox ohne eigenen Origin (keine Cookies, kein Speicher, kein Zugriff auf Hostjam-Konten),
// dürfen aber per https/wss mit beliebigen Servern reden. Dieses Modul liefert die Bausteine dafür:
//  - gameCsp(): Sicherheitsrichtlinie der Spiele (connect-src offen für https/wss, plus Report-Only-Richtlinie,
//    über die Browser melden, welche fremden Server ein Spiel wirklich anspricht)
//  - hostsIn(): welche fremden Server im Code stehen (für Admin, Spielseite und Sperrliste)
//  - blockedHost(): eingebaute + vom Admin gepflegte Sperrliste (IP-Logger, Miner-Pools)
//  - uploadWarnings(): Hinweise für den Ersteller (API-Schlüssel im Code, http:// statt https://)
//  - createNetLog(): Laufzeit-Meldungen der Browser sammeln (nur Anzeige, nie automatisch offline: Meldungen lassen sich fälschen)
"use strict";
const { isText } = require("./bundle");

// Immer gesperrt, auch ohne Admin-Eintrag: IP-Logger (verraten die IP der Spieler) und bekannte Browser-Miner.
// Der Admin ergänzt eigene Einträge (Einstellung blockedHosts). Ein Eintrag sperrt die Domain samt Subdomains.
const BUILTIN_BLOCKED_HOSTS = [
  "grabify.link", "iplogger.org", "iplogger.com", "iplogger.ru", "iplogger.co", "2no.co", "yip.su", "blasze.com", "ps3cfw.com", "bmwforum.co",
  "leancoding.co", "spottyfly.com", "stopify.co", "curiouscat.club", "catsnthings.fun", "joinmy.site", "ipgrabber.ru", "ipgraber.ru", "iplis.ru",
  "coinhive.com", "coin-hive.com", "authedmine.com", "crypto-loot.org", "cryptoloot.pro", "coinimp.com", "webminepool.com", "minero.cc",
  "jsecoin.com", "monerominer.rocks", "webmine.cz", "coinblind.com", "ppoi.org", "projectpoi.com", "deepminer.net", "hashing.win",
];

const normHost = (h) => String(h || "").trim().toLowerCase().replace(/^\*\./, "").replace(/^www\./, "").replace(/\.$/, "");

// Gehört host zu einem Eintrag der Liste (gleich oder Subdomain)? Liefert den Eintrag oder null.
function blockedHost(host, extra = []) {
  const h = normHost(host).replace(/:\d+$/, "");
  if (!h) return null;
  for (const raw of [...BUILTIN_BLOCKED_HOSTS, ...extra]) {
    const b = normHost(raw);
    if (b && (h === b || h.endsWith("." + b))) return b;
  }
  return null;
}

// Fremde Server, die im Code eines Spiels stehen (URLs mit http/https/ws/wss). Eigene Hosts zählen nicht mit.
// Statisch: zusammengesetzte Adressen findet das nicht, dafür gibt es die Laufzeit-Meldungen (createNetLog).
const URL_RE = /\b(?:https?|wss?):\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(?::\d{1,5})?/gi;
function hostsIn(files, ownHosts = [], max = 50) {
  const own = ownHosts.filter(Boolean).map(h => normHost(h).replace(/:\d+$/, ""));
  const found = new Set();
  for (const [p, data] of files) {
    if (!isText(p)) continue;
    const s = data.toString("utf8");
    let m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(s))) {
      const h = normHost(m[1]);
      if (!/\.[a-z]{2,}$/.test(h)) continue; // keine Dateinamen wie "a.png" oder IPs ohne TLD
      if (own.some(o => h === o || h.endsWith("." + o))) continue;
      if (/^(?:www\.)?w3\.org$|^(?:[a-z]+\.)?schema\.org$|^example\.(?:com|org|net)$/.test(h)) continue; // Namensräume in SVG/XML, Beispiele
      found.add(h);
      if (found.size >= max) return [...found].sort();
    }
  }
  return [...found].sort();
}

// Typische geheime Schlüssel. Im Spiel kann sie jeder Spieler lesen (Quelltext im Browser) und auf Kosten des Erstellers nutzen.
const SECRET_PATTERNS = [
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI API key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/],
  ["Stripe secret key", /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["Discord webhook URL", /discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/],
  ["Discord bot token", /\b[MN][A-Za-z\d]{23,25}\.[\w-]{6}\.[\w-]{27,}/],
  ["Supabase service_role key", /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]*InJvbGUiOiJzZXJ2aWNlX3JvbGUi[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+/],
  ["Private key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
];

// Hinweise für den Ersteller beim Upload (Spiel geht trotzdem online). Kurze, verständliche Sätze, die auch die KI im Chat umsetzen kann.
function uploadWarnings(files) {
  const secrets = new Set(), insecure = new Set();
  for (const [p, data] of files) {
    if (!isText(p)) continue;
    const s = data.toString("utf8");
    for (const [label, re] of SECRET_PATTERNS) if (re.test(s)) secrets.add(`${label} (${p})`);
    // http:// und ws:// zu fremden Servern blockiert der Browser (Spiele laufen über https). localhost lassen wir in Ruhe.
    const re = /(?:fetch\(\s*|new\s+WebSocket\(\s*|new\s+EventSource\(\s*|\.open\(\s*["'`][A-Z]+["'`]\s*,\s*)["'`]((?:http|ws):\/\/(?!localhost|127\.0\.0\.1)[^"'`\s/]+)/g;
    let m;
    while ((m = re.exec(s)) && insecure.size < 5) insecure.add(m[1]);
  }
  const out = [];
  if (secrets.size) out.push(`Your game contains what looks like a secret key: ${[...secrets].slice(0, 5).join(", ")}. Every player can read it in the browser and use it at your cost. Remove it and revoke it with the provider. Call such services through your own server, or use a key that is meant to be public.`);
  if (insecure.size) out.push(`Browsers block unencrypted connections from games: ${[...insecure].join(", ")}. Use https:// and wss:// instead of http:// and ws://.`);
  return out;
}

// Sicherheitsrichtlinie für Spiele.
// sandbox ohne allow-same-origin: eigener, leerer Origin ("null"), keine Cookies, kein localStorage, kein Zugriff auf Hostjam-Seiten.
// allow-orientation-lock: Handyspiele dürfen im Vollbild Quer-/Hochformat festhalten (Multiplayer.orientation).
// connect-src: eigener Host (Dateien, Relay, Bestenliste) und jeder Server per https/wss. Kein http/ws (unverschlüsselt).
// Report-Only: dieselbe Richtlinie OHNE fremde Server, damit der Browser jede fremde Verbindung an reportPath meldet (nur Beobachtung).
const SANDBOX = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-orientation-lock allow-downloads";
function gameCsp(hostHeader, reportPath) {
  const host = String(hostHeader || "").replace(/[^A-Za-z0-9.:[\]-]/g, "");
  const own = host ? ` https://${host} http://${host} wss://${host} ws://${host}` : "";
  return {
    enforce: `${SANDBOX}; connect-src 'self'${own} https: wss: blob: data:`,
    reportOnly: reportPath ? `connect-src 'self'${own} blob: data:; report-uri ${reportPath}` : null,
  };
}

// Laufzeit-Meldungen: welche fremden Server ein Spiel im Browser wirklich anspricht.
// Gespeichert wird je Spiel nur die Liste der Hosts (max. maxHosts) mit erstem/letztem Sehen; nichts über Spieler.
// Wichtig: Jeder kann solche Meldungen schicken. Deshalb nie automatisch offline nehmen, nur anzeigen und
// bei gesperrten Hosts den Admin benachrichtigen (einmal pro Spiel und Host).
function createNetLog({ store, ownHosts = () => [], blockedExtra = () => [], notify = () => {}, maxHosts = 30, touchMs = 3600 * 1000 }) {
  function hostOfReport(body) {
    const r = body && (body["csp-report"] || body.body || body);
    const uri = r && (r["blocked-uri"] || r.blockedURL || r["blocked-url"]);
    if (!uri || typeof uri !== "string") return null;
    if (!/^(?:https?|wss?):\/\//i.test(uri)) return null; // 'inline', 'eval', data:, blob: …
    let h;
    try { h = new URL(uri).hostname; } catch { return null; }
    h = normHost(h);
    if (!h || h.length > 253 || !/^[a-z0-9.-]+$/.test(h)) return null;
    const own = ownHosts().filter(Boolean).map(o => normHost(o).replace(/:\d+$/, ""));
    if (own.some(o => h === o || h.endsWith("." + o))) return null;
    return h;
  }

  // Liefert den gemeldeten Host (oder null, wenn nichts zu tun war)
  function record(game, body) {
    const h = hostOfReport(body);
    if (!h || !game) return null;
    const list = Array.isArray(game.netHosts) ? game.netHosts.slice() : [];
    const now = Date.now();
    const i = list.findIndex(x => x.host === h);
    if (i >= 0) {
      if (now - list[i].last < touchMs) return h; // nicht bei jedem Aufruf in die Datenbank schreiben
      list[i] = { ...list[i], last: now };
    } else {
      if (list.length >= maxHosts) return h;
      const blocked = blockedHost(h, blockedExtra());
      list.push({ host: h, first: now, last: now, ...(blocked ? { blocked: true } : {}) });
      if (blocked) notify("net", `“${game.title}” connected to the blocked address ${h} (reported by a player's browser). Please take a look.`, { gameId: game.id });
    }
    store.updateGame(game.id, { netHosts: list });
    return h;
  }

  return { record, hostOfReport };
}

module.exports = { gameCsp, hostsIn, blockedHost, uploadWarnings, createNetLog, BUILTIN_BLOCKED_HOSTS, SECRET_PATTERNS };
