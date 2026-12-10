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

const CONFIG = {
  port: Number(process.env.PORT) || 8080,
  siteName: process.env.SITE_NAME || "Spielhafen", // Platzhalter, bis es einen echten Namen gibt
  dataDir: process.env.DATA_DIR || path.join(__dirname, "data"),
  baseUrl: process.env.BASE_URL || "",             // leer: aus dem Host-Header ableiten
  devMode: process.env.NODE_ENV !== "production",  // lokal: Login-Link direkt anzeigen
  maxGameBytes: 2 * 1024 * 1024,
  maxGamesPerUser: 20,
  uploadsPerHour: 30,
  loginsPer10Min: 10,
};
const PUBLIC_DIR = path.join(__dirname, "public");
const GAME_ID_RE = /^[a-z0-9]{6,16}$/;

const store = createStore(CONFIG.dataDir);
const mailer = createDevMailer();
const auth = createAuth({ store, mailer, secureCookies: !CONFIG.devMode });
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
    url: `${baseUrl(req)}/g/${g.id}`, views: g.views, bytes: g.bytes,
    createdAt: g.createdAt, updatedAt: g.updatedAt,
    live: relay.gameStats(g.id),
  };
}

// SDK und Artifact-Adapter in jedes hochgeladene Spiel einsetzen
function injectRuntime(html, gameId) {
  const tags = `<script>window.MULTIPLAYER_GAME=${JSON.stringify(gameId)};window.SPIELHAFEN=${JSON.stringify({ name: CONFIG.siteName })};</script>` +
    `<script src="/multiplayer.js"></script><script src="/host.js"></script>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tags);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + "<head>" + tags + "</head>");
  return tags + html;
}

// Fremdes HTML läuft ohne eigenen Origin: es kommt weder an Cookies noch an die Seiten der Plattform.
const GAME_CSP = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads";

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

// ---------- Routen ----------
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const ip = req.socket.remoteAddress || "?";

  if (p === "/health") return json(res, 200, { ok: true, ...relay.stats() });

  // Hübsche Pfade für die Plattform-Seiten
  const pages = { "/": "/index.html", "/login": "/login.html", "/dashboard": "/dashboard.html", "/entdecken": "/entdecken.html" };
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
    res.writeHead(302, { location: "/dashboard", "set-cookie": auth.sessionCookie(r.sid) });
    return res.end();
  }
  if (p === "/auth/logout" && req.method === "POST") {
    auth.logout(req);
    return json(res, 200, { ok: true }, { "set-cookie": auth.clearCookie() });
  }

  // ----- Öffentliche API -----
  if (p === "/api/discover" && req.method === "GET") {
    return json(res, 200, { games: store.publicGames().slice(0, 100).map(g => {
      const v = gameView(g, req); return { id: v.id, title: v.title, description: v.description, url: v.url, views: v.views, live: v.live, updatedAt: v.updatedAt };
    }) });
  }

  // ----- API für angemeldete Nutzer (Cookie oder API-Schlüssel) -----
  if (p.startsWith("/api/")) {
    const who = auth.identify(req);
    if (!who) return fail(res, 401, "Nicht angemeldet.");
    // Schutz gegen fremde Seiten, die mit dem Cookie des Nutzers Anfragen auslösen (CSRF)
    if (who.via === "cookie" && req.method !== "GET" && req.headers["x-requested-with"] !== "spielhafen") return fail(res, 403, "Anfrage abgelehnt.");
    const user = who.user;

    if (p === "/api/me" && req.method === "GET") {
      return json(res, 200, { email: user.email, role: user.role, plan: user.plan, apiKeyHint: user.apiKeyHint || null,
        limits: { maxGames: CONFIG.maxGamesPerUser, maxBytes: CONFIG.maxGameBytes } });
    }
    if (p === "/api/key" && req.method === "POST") {
      if (who.via !== "cookie") return fail(res, 403, "Neue Schlüssel nur über das Dashboard.");
      return json(res, 200, { apiKey: auth.newApiKey(user.id) });
    }
    if (p === "/api/games" && req.method === "GET") {
      return json(res, 200, { games: store.gamesByOwner(user.id).map(g => gameView(g, req)) });
    }
    if (p === "/api/games" && req.method === "POST") {
      if (store.gamesByOwner(user.id).length >= CONFIG.maxGamesPerUser) return fail(res, 403, `Du hast schon ${CONFIG.maxGamesPerUser} Spiele. Lösch eins, um ein neues hochzuladen.`);
      if (!allow("upload:" + user.id, CONFIG.uploadsPerHour, 3600 * 1000)) return fail(res, 429, "Zu viele Uploads in der letzten Stunde.");
      const body = await readBody(req, CONFIG.maxGameBytes);
      if (!body.length || !looksLikeHtml(body)) return fail(res, 400, "Das sieht nicht nach einer HTML-Datei aus.");
      const html = body.toString("utf8");
      const now = Date.now();
      const game = store.putGame({
        id: newGameId(), ownerId: user.id,
        title: cleanTitle(url.searchParams.get("title")) || titleFromHtml(html) || "Unbenanntes Spiel",
        description: descriptionFromHtml(html),
        visibility: cleanVisibility(url.searchParams.get("visibility")) || "public", // Free-Plan: standardmäßig öffentlich
        bytes: body.length, views: 0, createdAt: now, updatedAt: now,
      }, html);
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
        store.putGame({ ...game, bytes: body.length, updatedAt: Date.now(), description: descriptionFromHtml(html) || game.description }, html);
        return json(res, 200, gameView(store.gameById(game.id), req));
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
    const html = game && store.readGameHtml(game.id);
    if (!html) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("Dieses Spiel gibt es nicht (mehr)."); }
    store.updateGame(game.id, { views: (game.views || 0) + 1 });
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": GAME_CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-cache",
    });
    return res.end(injectRuntime(html, game.id));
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
  gameExists: (id) => id === "_lokal" || !!store.gameById(id),
  log: (s) => { if (!process.env.QUIET) console.log(new Date().toISOString().slice(11, 19), s); },
});

process.on("SIGINT", () => { store.flush(); process.exit(0); });
process.on("SIGTERM", () => { store.flush(); process.exit(0); });

server.listen(CONFIG.port, () => console.log(`${CONFIG.siteName} läuft: http://localhost:${CONFIG.port}`));
