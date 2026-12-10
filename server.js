// Spiele-Hosting für die lokale Demo: Anmeldung, Upload, öffentliche Spiel-Links, Entdecken-Seite
// und der generische Multiplayer-Relay – alles in einem Node-Prozess.
// Start: npm install && node server.js   (Port über PORT, Standard 8080)
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createStore } = require("./lib/store");
const { createAuth, createDevMailer } = require("./lib/auth");
const { attachRelay } = require("./lib/relay");
const { createModeration, REPORT_REASONS } = require("./lib/moderation");

const CONFIG = {
  port: Number(process.env.PORT) || 8080,
  siteName: process.env.SITE_NAME || "Spielhafen", // Platzhalter, bis es einen echten Namen gibt
  dataDir: process.env.DATA_DIR || path.join(__dirname, "data"),
  baseUrl: process.env.BASE_URL || "",             // leer: aus dem Host-Header ableiten
  // Später zwei Domains: App/Login/Admin (z. B. https://spielhafen.com) und Spiele (z. B. https://spielhafen-games.net).
  // Leer lassen = alles auf einem Host (lokal). Ist GAMES_ORIGIN gesetzt, liefert dieser Host nur noch Spiele aus.
  appOrigin: (process.env.APP_ORIGIN || "").replace(/\/$/, ""),
  gamesOrigin: (process.env.GAMES_ORIGIN || "").replace(/\/$/, ""),
  adminEmails: (process.env.ADMIN_EMAILS || "").split(",").map(e => e.trim().toLowerCase()).filter(Boolean),
  killSwitch: process.env.KILL_SWITCH === "1", // Notschalter ohne Browser: KILL_SWITCH=1 node server.js
  devMode: process.env.NODE_ENV !== "production",  // lokal: Login-Link direkt anzeigen
  maxGameBytes: 2 * 1024 * 1024,
  maxGamesPerUser: 20,
  uploadsPerHour: 30,
  loginsPer10Min: 10,
  reportsPerHour: 10,
};
const PUBLIC_DIR = path.join(__dirname, "public");
const GAME_ID_RE = /^[a-z0-9]{6,16}$/;

const store = createStore(CONFIG.dataDir);
const mailer = createDevMailer();
const auth = createAuth({ store, mailer, secureCookies: !CONFIG.devMode });
const log = (s) => { if (!process.env.QUIET) console.log(new Date().toISOString().slice(11, 19), s); };
const mod = createModeration({ store, log, killSwitchEnv: CONFIG.killSwitch });
setInterval(() => store.sweep(), 10 * 60 * 1000).unref();

// ---------- kleine Helfer ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

function json(res, status, obj, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(obj));
}
const fail = (res, status, error) => json(res, status, { error });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error("zu groß"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
async function readJson(req) {
  try { return JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}"); } catch { return {}; }
}

function baseUrl(req) {
  if (CONFIG.baseUrl) return CONFIG.baseUrl.replace(/\/$/, "");
  const proto = req.headers["x-forwarded-proto"] || (req.socket.encrypted ? "https" : "http");
  return `${proto}://${req.headers.host}`;
}
const appUrl = (req) => CONFIG.appOrigin || baseUrl(req);
const gamesUrl = (req) => CONFIG.gamesOrigin || baseUrl(req);
const hostOf = (o) => { try { return o ? new URL(o).host : null; } catch { return null; } };
const GAMES_HOST = hostOf(CONFIG.gamesOrigin);

const isAdmin = (user) => user.role === "admin" || CONFIG.adminEmails.includes(user.email);

// Einfaches Zählfenster gegen Missbrauch (pro Schlüssel, z. B. IP oder Nutzer)
const windows = new Map();
function allow(key, max, ms) {
  const now = Date.now();
  const w = (windows.get(key) || []).filter(t => now - t < ms);
  if (w.length >= max) { windows.set(key, w); return false; }
  w.push(now); windows.set(key, w); return true;
}

function newGameId() {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  let id;
  do { id = [...crypto.randomBytes(8)].map(b => abc[b % abc.length]).join(""); } while (store.gameById(id));
  return id;
}

function titleFromHtml(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, " ").trim().slice(0, 80) : "";
}
function descriptionFromHtml(html) {
  const m = html.match(/<meta\s+name=["'](?:description|claude:search)["']\s+content=["']([^"']*)["']/i);
  return m ? m[1].trim().slice(0, 240) : "";
}
const cleanTitle = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 80);
const cleanVisibility = (v) => (v === "unlisted" ? "unlisted" : v === "public" ? "public" : null);

function looksLikeHtml(buf) {
  const s = buf.toString("utf8", 0, Math.min(buf.length, 4096)).toLowerCase();
  return /<(!doctype html|html|head|body|script|canvas|div|main)\b/.test(s);
}

function gameView(g, req) {
  return {
    id: g.id, title: g.title, description: g.description, visibility: g.visibility,
    url: `${gamesUrl(req)}/g/${g.id}`, views: g.views, bytes: g.bytes,
    createdAt: g.createdAt, updatedAt: g.updatedAt,
    live: relay.gameStats(g.id),
    status: g.status || "active", statusBy: g.statusBy || null,
  };
}

// SDK und Artifact-Adapter in jedes hochgeladene Spiel einsetzen
function injectRuntime(html, gameId, req) {
  const site = { name: CONFIG.siteName, app: appUrl(req), report: `${appUrl(req)}/melden?spiel=${gameId}` };
  const tags = `<script>window.MULTIPLAYER_GAME=${JSON.stringify(gameId)};window.SPIELHAFEN=${JSON.stringify(site).replace(/</g, "\\u003c")};</script>` +
    `<script src="/multiplayer.js"></script><script src="/host.js"></script>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tags);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + "<head>" + tags + "</head>");
  return tags + html;
}

// Fremdes HTML läuft ohne eigenen Origin: es kommt weder an Cookies noch an die Seiten der Plattform.
const GAME_CSP = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads";

// Seite, die statt eines Spiels erscheint (gesperrt, in Prüfung, Notschalter)
const OFFLINE_TEXT = {
  kill: [503, "Kurz offline", "Die Spiele sind gerade wegen Wartung nicht erreichbar. Bitte versuch es später noch einmal."],
  review: [503, "Wird geprüft", "Dieses Spiel ist vorübergehend offline, während wir es prüfen."],
  blocked: [410, "Nicht verfügbar", "Dieses Spiel wurde entfernt, weil es gegen unsere Regeln verstößt."],
  "owner-blocked": [410, "Nicht verfügbar", "Dieses Spiel ist nicht mehr verfügbar."],
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function sendOffline(req, res, reason) {
  let [status, title, text] = OFFLINE_TEXT[reason] || OFFLINE_TEXT.blocked;
  if (reason === "kill" && mod.settings().killMessage) text = mod.settings().killMessage;
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", ...(status === 503 ? { "retry-after": "600" } : {}) });
  res.end(`<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} – ${esc(CONFIG.siteName)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f5f1;color:#16181d;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:20px}h1{font-size:28px;margin:0 0 8px}p{color:#646a75;max-width:420px}a{color:inherit}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="${esc(appUrl(req))}/">${esc(CONFIG.siteName)}</a></p></main></body></html>`);
}

function serveStatic(req, res, rel) {
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("Nicht gefunden"); }
    const ext = path.extname(file);
    if (ext === ".html") data = data.toString("utf8").replaceAll("{{SITE_NAME}}", CONFIG.siteName);
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(data);
  });
}

// ---------- Admin-Bereich (nur Admins, nur mit Cookie) ----------
function adminGame(g, req) {
  const owner = store.userById(g.ownerId);
  const reports = store.reportsForGame(g.id);
  const open = reports.filter(r => r.status === "open");
  return {
    ...gameView(g, req), ownerId: g.ownerId, ownerEmail: owner ? owner.email : "?", ownerBlocked: !!(owner && owner.blocked),
    statusAt: g.statusAt || null, statusNote: g.statusNote || "", scan: g.scan || null,
    reportsOpen: open.length, reporters: new Set(open.map(r => r.reporter)).size, reportsTotal: reports.length,
    offline: mod.offlineReason(g),
  };
}

async function handleAdmin(req, res, p, admin) {
  const actor = admin.email;
  const s = mod.settings();

  if (p === "/api/admin/overview" && req.method === "GET") {
    const games = store.allGames();
    return json(res, 200, {
      settings: s, killSwitchForced: CONFIG.killSwitch, reasons: REPORT_REASONS,
      counts: {
        users: store.allUsers().length, blockedUsers: store.allUsers().filter(u => u.blocked).length,
        games: games.length, review: games.filter(g => g.status === "review").length, blocked: games.filter(g => g.status === "blocked").length,
        openReports: store.allReports().filter(r => r.status === "open").length, ...relay.stats(),
      },
      unread: store.notifications().filter(n => !n.read).length,
      origins: { app: appUrl(req), games: gamesUrl(req), separate: !!GAMES_HOST },
    });
  }
  if (p === "/api/admin/reports" && req.method === "GET") {
    return json(res, 200, { reports: store.allReports().slice(0, 500).map(r => {
      const g = store.gameById(r.gameId);
      return { ...r, gameTitle: g ? g.title : "(gelöscht)", gameStatus: g ? (g.status || "active") : "deleted", ownerEmail: (store.userById(r.ownerId) || {}).email || "?" };
    }) });
  }
  if (p === "/api/admin/games" && req.method === "GET") return json(res, 200, { games: store.allGames().map(g => adminGame(g, req)) });
  if (p === "/api/admin/users" && req.method === "GET") {
    return json(res, 200, { users: store.allUsers().map(u => ({
      id: u.id, email: u.email, role: isAdmin(u) ? "admin" : "user", plan: u.plan, createdAt: u.createdAt,
      blocked: !!u.blocked, blockedNote: u.blockedNote || "", games: store.gamesByOwner(u.id).length,
      reports: store.allReports().filter(r => r.ownerId === u.id).length,
    })) });
  }
  if (p === "/api/admin/audit" && req.method === "GET") return json(res, 200, { audit: store.audit(300) });
  if (p === "/api/admin/notifications" && req.method === "GET") return json(res, 200, { notifications: store.notifications(100) });
  if (p === "/api/admin/notifications/read" && req.method === "POST") { store.markNotificationsRead(); return json(res, 200, { ok: true }); }

  if (p === "/api/admin/settings" && req.method === "PUT") {
    const b = await readJson(req);
    const patch = {};
    const int = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 1000 ? n : null; };
    if (b.notifyAt !== undefined) { if (int(b.notifyAt) === null) return fail(res, 400, "Benachrichtigen-Grenze ungültig."); patch.notifyAt = int(b.notifyAt); }
    if (b.autoHideAt !== undefined) { if (int(b.autoHideAt) === null) return fail(res, 400, "Offline-Grenze ungültig."); patch.autoHideAt = int(b.autoHideAt); }
    if (b.scanMode !== undefined) { if (!["hold", "flag", "off"].includes(b.scanMode)) return fail(res, 400, "Prüfmodus ungültig."); patch.scanMode = b.scanMode; }
    if (b.blockedWords !== undefined) patch.blockedWords = (Array.isArray(b.blockedWords) ? b.blockedWords : String(b.blockedWords).split(/[\n,]/))
      .map(w => String(w).trim()).filter(Boolean).slice(0, 200);
    store.updateSettings(patch);
    mod.audit(actor, "settings", "-", JSON.stringify(patch));
    return json(res, 200, { settings: mod.settings() });
  }
  if (p === "/api/admin/killswitch" && req.method === "POST") {
    const b = await readJson(req);
    const on = !!b.on;
    if (!on && CONFIG.killSwitch) return fail(res, 409, "Der Notschalter ist per KILL_SWITCH=1 gesetzt. Server ohne diese Variable neu starten.");
    store.updateSettings({ killSwitch: on, killMessage: on ? String(b.message || "").trim().slice(0, 300) : "" });
    if (on) relay.closeAll("Wartung");
    mod.audit(actor, on ? "kill-on" : "kill-off", "alle Spiele", on ? String(b.message || "") : "");
    if (on) mod.notify("kill", `Notschalter von ${actor} eingeschaltet: alle Spiele offline.`);
    return json(res, 200, { settings: mod.settings() });
  }

  const gm = p.match(/^\/api\/admin\/games\/([a-z0-9]+)(\/source)?$/);
  if (gm) {
    const game = store.gameById(gm[1]);
    if (!game) return fail(res, 404, "Spiel nicht gefunden.");
    if (gm[2] && req.method === "GET") { // Quelltext ansehen, ohne ihn auszuführen
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-security-policy": "sandbox", "x-content-type-options": "nosniff", "cache-control": "no-store" });
      return res.end(store.readGameHtml(game.id) || "");
    }
    if (req.method === "POST") {
      const b = await readJson(req);
      const note = String(b.note || "").trim().slice(0, 500);
      const closeReports = (status) => { for (const r of store.reportsForGame(game.id)) if (r.status === "open") store.updateReport(r.id, { status, closedAt: Date.now(), closedBy: actor }); };
      if (b.action === "block") {
        store.updateGame(game.id, { status: "blocked", statusBy: actor, statusAt: Date.now(), statusNote: note });
        closeReports("resolved");
        relay.closeGame(game.id);
      } else if (b.action === "approve") { // freigeben: wieder online, offene Meldungen abgewiesen
        store.updateGame(game.id, { status: "active", statusBy: actor, statusAt: Date.now(), statusNote: note, notifiedAt: null });
        closeReports("dismissed");
      } else if (b.action === "delete") {
        closeReports("resolved");
        relay.closeGame(game.id);
        store.deleteGame(game.id);
        mod.audit(actor, "game-delete", game.id, `${game.title} · ${note}`);
        return json(res, 200, { ok: true });
      } else return fail(res, 400, "Unbekannte Aktion.");
      mod.audit(actor, "game-" + b.action, game.id, `${game.title}${note ? " · " + note : ""}`);
      return json(res, 200, adminGame(store.gameById(game.id), req));
    }
  }

  const um = p.match(/^\/api\/admin\/users\/([\w-]+)$/);
  if (um && req.method === "POST") {
    const u = store.userById(um[1]);
    if (!u) return fail(res, 404, "Account nicht gefunden.");
    const b = await readJson(req);
    const note = String(b.note || "").trim().slice(0, 500);
    if (b.action === "block") {
      if (u.id === admin.id) return fail(res, 400, "Du kannst dich nicht selbst sperren.");
      store.updateUser(u.id, { blocked: true, blockedAt: Date.now(), blockedNote: note });
      for (const g of store.gamesByOwner(u.id)) relay.closeGame(g.id);
    } else if (b.action === "unblock") {
      store.updateUser(u.id, { blocked: false, blockedNote: note });
    } else return fail(res, 400, "Unbekannte Aktion.");
    mod.audit(actor, "user-" + b.action, u.email, note);
    return json(res, 200, { ok: true });
  }

  const rpm = p.match(/^\/api\/admin\/reports\/(r_[a-f0-9]+)$/);
  if (rpm && req.method === "POST") {
    const r = store.reportById(rpm[1]);
    if (!r) return fail(res, 404, "Meldung nicht gefunden.");
    const b = await readJson(req);
    if (!["dismissed", "resolved", "open"].includes(b.status)) return fail(res, 400, "Unbekannter Status.");
    store.updateReport(r.id, { status: b.status, closedAt: Date.now(), closedBy: actor });
    mod.audit(actor, "report-" + b.status, r.gameId, r.id);
    return json(res, 200, { ok: true });
  }
  return fail(res, 404, "Unbekannter Admin-Pfad.");
}

// ---------- Routen ----------
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const ip = req.socket.remoteAddress || "?";

  if (p === "/health") return json(res, 200, { ok: true, ...relay.stats() });

  // Getrennte Domains: Der Spiele-Host liefert nur Spiele und SDK aus, nie Login, Dashboard oder Admin.
  if (GAMES_HOST) {
    const onGamesHost = req.headers.host === GAMES_HOST;
    const gamePath = /^\/g\//.test(p) || p === "/multiplayer.js" || p === "/host.js";
    if (onGamesHost && !gamePath) { res.writeHead(p === "/" ? 302 : 404, p === "/" ? { location: appUrl(req) + "/" } : {}); return res.end(); }
    if (!onGamesHost && /^\/g\//.test(p)) { res.writeHead(301, { location: CONFIG.gamesOrigin + req.url }); return res.end(); }
  }

  // Hübsche Pfade für die Plattform-Seiten
  const pages = { "/": "/index.html", "/login": "/login.html", "/dashboard": "/dashboard.html", "/entdecken": "/entdecken.html", "/admin": "/admin.html", "/melden": "/melden.html" };
  if (req.method === "GET" && pages[p]) return serveStatic(req, res, pages[p]);

  // ----- Anmeldung -----
  if (p === "/auth/login" && req.method === "POST") {
    if (!allow("login:" + ip, CONFIG.loginsPer10Min, 10 * 60 * 1000)) return fail(res, 429, "Zu viele Versuche. Bitte in ein paar Minuten noch einmal.");
    const { email } = await readJson(req);
    const e = auth.normalizeEmail(email);
    if (!e) return fail(res, 400, "Bitte eine gültige E-Mail-Adresse eingeben.");
    const link = await auth.requestLogin(e, baseUrl(req));
    return json(res, 200, { ok: true, ...(CONFIG.devMode ? { devLink: link } : {}) });
  }
  if (p === "/auth/verify" && req.method === "GET") {
    const r = auth.verifyLogin(url.searchParams.get("token"));
    if (!r) { res.writeHead(302, { location: "/login?abgelaufen=1" }); return res.end(); }
    if (r.blocked) { res.writeHead(302, { location: "/login?gesperrt=1" }); return res.end(); }
    res.writeHead(302, { location: "/dashboard", "set-cookie": auth.sessionCookie(r.sid) });
    return res.end();
  }
  if (p === "/auth/logout" && req.method === "POST") {
    auth.logout(req);
    return json(res, 200, { ok: true }, { "set-cookie": auth.clearCookie() });
  }

  // ----- Öffentliche API -----
  if (p === "/api/discover" && req.method === "GET") {
    return json(res, 200, { games: store.publicGames().filter(g => !mod.offlineReason(g)).slice(0, 100).map(g => {
      const v = gameView(g, req); return { id: v.id, title: v.title, description: v.description, url: v.url, views: v.views, live: v.live, updatedAt: v.updatedAt };
    }) });
  }

  // ----- Melden (ohne Account) -----
  const rm = p.match(/^\/api\/report\/([a-z0-9]+)$/);
  if (rm) {
    const game = GAME_ID_RE.test(rm[1]) && store.gameById(rm[1]);
    if (!game) return fail(res, 404, "Dieses Spiel gibt es nicht (mehr).");
    if (req.method === "GET") return json(res, 200, { id: game.id, title: game.title, reasons: REPORT_REASONS });
    if (req.method === "POST") {
      if (req.headers["x-requested-with"] !== "spielhafen") return fail(res, 403, "Anfrage abgelehnt.");
      if (!allow("report:" + ip, CONFIG.reportsPerHour, 3600 * 1000)) return fail(res, 429, "Zu viele Meldungen. Bitte später noch einmal.");
      const b = await readJson(req);
      if (!REPORT_REASONS[b.reason]) return fail(res, 400, "Bitte einen Grund auswählen.");
      const text = String(b.text || "").trim().slice(0, 2000);
      const email = b.email ? auth.normalizeEmail(b.email) : null;
      if (b.email && !email) return fail(res, 400, "Die E-Mail-Adresse sieht nicht gültig aus.");
      const who = auth.identify(req);
      const r = mod.report({ game, reason: b.reason, text, email, reporterKey: who ? "u:" + who.user.id : "ip:" + ip });
      if (r.hidden) relay.closeGame(game.id);
      return json(res, 201, { ok: true });
    }
  }

  // ----- API für angemeldete Nutzer (Cookie oder API-Schlüssel) -----
  if (p.startsWith("/api/")) {
    const who = auth.identify(req);
    if (!who) return fail(res, 401, "Nicht angemeldet.");
    // Schutz gegen fremde Seiten, die mit dem Cookie des Nutzers Anfragen auslösen (CSRF)
    if (who.via === "cookie" && req.method !== "GET" && req.headers["x-requested-with"] !== "spielhafen") return fail(res, 403, "Anfrage abgelehnt.");
    const user = who.user;
    if (user.blocked) return fail(res, 403, "Dein Account ist gesperrt.");

    if (p.startsWith("/api/admin/")) {
      if (!isAdmin(user) || who.via !== "cookie") return fail(res, 403, "Nur für Admins.");
      return handleAdmin(req, res, p, user);
    }

    if (p === "/api/me" && req.method === "GET") {
      return json(res, 200, { email: user.email, role: user.role, isAdmin: isAdmin(user), plan: user.plan, apiKeyHint: user.apiKeyHint || null,
        limits: { maxGames: CONFIG.maxGamesPerUser, maxBytes: CONFIG.maxGameBytes } });
    }
    if (p === "/api/key" && req.method === "POST") {
      if (who.via !== "cookie") return fail(res, 403, "Neue Schlüssel nur über das Dashboard.");
      return json(res, 200, { apiKey: auth.newApiKey(user.id) });
    }
    if (p === "/api/games" && req.method === "GET") {
      return json(res, 200, { games: store.gamesByOwner(user.id).map(g => gameView(g, req)) });
    }
    if ((p === "/api/games" && req.method === "POST") || (/^\/api\/games\/[a-z0-9]+$/.test(p) && req.method === "PUT")) {
      if (mod.settings().killSwitch) return fail(res, 503, "Uploads sind gerade wegen Wartung pausiert.");
    }
    if (p === "/api/games" && req.method === "POST") {
      if (store.gamesByOwner(user.id).length >= CONFIG.maxGamesPerUser) return fail(res, 403, `Du hast schon ${CONFIG.maxGamesPerUser} Spiele. Lösch eins, um ein neues hochzuladen.`);
      if (!allow("upload:" + user.id, CONFIG.uploadsPerHour, 3600 * 1000)) return fail(res, 429, "Zu viele Uploads in der letzten Stunde.");
      const body = await readBody(req, CONFIG.maxGameBytes);
      if (!body.length || !looksLikeHtml(body)) return fail(res, 400, "Das sieht nicht nach einer HTML-Datei aus.");
      const html = body.toString("utf8");
      const now = Date.now();
      const draft = {
        id: newGameId(), ownerId: user.id,
        title: cleanTitle(url.searchParams.get("title")) || titleFromHtml(html) || "Unbenanntes Spiel",
        description: descriptionFromHtml(html),
        visibility: cleanVisibility(url.searchParams.get("visibility")) || "public", // Free-Plan: standardmäßig öffentlich
        bytes: body.length, views: 0, createdAt: now, updatedAt: now,
      };
      const game = store.putGame({ ...draft, ...mod.checkUpload(draft, html) }, html);
      return json(res, 201, gameView(game, req));
    }
    const m = p.match(/^\/api\/games\/([a-z0-9]+)$/);
    if (m) {
      const game = store.gameById(m[1]);
      if (!game || (game.ownerId !== user.id && user.role !== "admin")) return fail(res, 404, "Spiel nicht gefunden.");
      if (req.method === "GET") return json(res, 200, gameView(game, req));
      if (req.method === "PUT") { // neue Version hochladen, Link bleibt gleich
        if (!allow("upload:" + user.id, CONFIG.uploadsPerHour, 3600 * 1000)) return fail(res, 429, "Zu viele Uploads in der letzten Stunde.");
        const body = await readBody(req, CONFIG.maxGameBytes);
        if (!body.length || !looksLikeHtml(body)) return fail(res, 400, "Das sieht nicht nach einer HTML-Datei aus.");
        const html = body.toString("utf8");
        const next = { ...game, bytes: body.length, updatedAt: Date.now(), description: descriptionFromHtml(html) || game.description };
        const saved = store.putGame({ ...next, ...mod.checkUpload(next, html) }, html);
        if (mod.offlineReason(saved)) relay.closeGame(saved.id);
        return json(res, 200, gameView(saved, req));
      }
      if (req.method === "PATCH") {
        const b = await readJson(req);
        const patch = {};
        if (b.title !== undefined) { const t = cleanTitle(b.title); if (!t) return fail(res, 400, "Titel fehlt."); patch.title = t; }
        if (b.visibility !== undefined) { const v = cleanVisibility(b.visibility); if (!v) return fail(res, 400, "Sichtbarkeit muss public oder unlisted sein."); patch.visibility = v; }
        return json(res, 200, gameView(store.updateGame(game.id, { ...patch, updatedAt: Date.now() }), req));
      }
      if (req.method === "DELETE") {
        store.deleteGame(game.id);
        relay.closeGame(game.id);
        return json(res, 200, { ok: true });
      }
    }
    return fail(res, 404, "Unbekannter API-Pfad.");
  }

  // ----- Gehostete Spiele -----
  if (p === "/g/multiplayer.js") return serveStatic(req, res, "/multiplayer.js"); // falls ein Spiel das SDK relativ einbindet
  const g = p.match(/^\/g\/([a-z0-9]+)\/?$/);
  if (g && req.method === "GET") {
    const game = GAME_ID_RE.test(g[1]) && store.gameById(g[1]);
    if (mod.settings().killSwitch) return sendOffline(req, res, "kill");
    const html = game && store.readGameHtml(game.id);
    if (!html) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("Dieses Spiel gibt es nicht (mehr)."); }
    const off = mod.offlineReason(game);
    if (off) return sendOffline(req, res, off);
    store.updateGame(game.id, { views: (game.views || 0) + 1 });
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": GAME_CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-cache",
    });
    return res.end(injectRuntime(html, game.id, req));
  }

  if (req.method === "GET") return serveStatic(req, res, decodeURIComponent(p));
  res.writeHead(405); res.end();
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!res.headersSent) fail(res, e.status || 500, e.status === 413 ? `Datei zu groß (höchstens ${CONFIG.maxGameBytes / 1024 / 1024} MB).` : "Serverfehler.");
    if (!e.status) console.error(e);
  });
});

const relay = attachRelay(server, {
  gameExists: (id) => {
    if (mod.settings().killSwitch) return false;
    if (id === "_lokal") return true;
    const game = store.gameById(id);
    return !!game && !mod.offlineReason(game);
  },
  log,
});

process.on("SIGINT", () => { store.flush(); process.exit(0); });
process.on("SIGTERM", () => { store.flush(); process.exit(0); });

server.listen(CONFIG.port, () => console.log(`${CONFIG.siteName} läuft: http://localhost:${CONFIG.port}`));
