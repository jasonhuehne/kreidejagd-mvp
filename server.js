// Spiele-Hosting für die lokale Demo: Anmeldung, Upload, öffentliche Spiel-Links, Entdecken-Seite
// und der generische Multiplayer-Relay – alles in einem Node-Prozess.
// Start: npm install && node server.js   (Port über PORT, Standard 8080)
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { createStore } = require("./lib/store");
const { createAuth, createDevMailer } = require("./lib/auth");
const { attachRelay } = require("./lib/relay");
const { createGames, GameError } = require("./lib/games");
const { createMcpHandler } = require("./lib/mcp");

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

// Nach dem Login zurück zur Seite, von der man kam (nur eigene Seiten, z. B. /neu)
const safeNext = (n) => (typeof n === "string" && /^\/[a-z0-9-]*$/.test(n) ? n : null);

// Einfaches Zählfenster gegen Missbrauch (pro Schlüssel, z. B. IP oder Nutzer)
const windows = new Map();
function allow(key, max, ms) {
  const now = Date.now();
  const w = (windows.get(key) || []).filter(t => now - t < ms);
  if (w.length >= max) { windows.set(key, w); return false; }
  w.push(now); windows.set(key, w); return true;
}

const games = createGames({ store, config: CONFIG, allow });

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
    if (ext === ".html") data = data.toString("utf8").replaceAll("{{SITE_NAME_LC}}", CONFIG.siteName.toLowerCase()).replaceAll("{{SITE_NAME}}", CONFIG.siteName);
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
  const pages = { "/": "/index.html", "/login": "/login.html", "/dashboard": "/dashboard.html", "/entdecken": "/entdecken.html", "/neu": "/neu.html" };
  if (req.method === "GET" && pages[p]) return serveStatic(req, res, pages[p]);

  // ----- Anmeldung -----
  if (p === "/auth/login" && req.method === "POST") {
    if (!allow("login:" + ip, CONFIG.loginsPer10Min, 10 * 60 * 1000)) return fail(res, 429, "Zu viele Versuche. Bitte in ein paar Minuten noch einmal.");
    const { email, next } = await readJson(req);
    const e = auth.normalizeEmail(email);
    if (!e) return fail(res, 400, "Bitte eine gültige E-Mail-Adresse eingeben.");
    const link = await auth.requestLogin(e, baseUrl(req), safeNext(next));
    return json(res, 200, { ok: true, ...(CONFIG.devMode ? { devLink: link } : {}) });
  }
  if (p === "/auth/verify" && req.method === "GET") {
    const r = auth.verifyLogin(url.searchParams.get("token"));
    if (!r) { res.writeHead(302, { location: "/login?abgelaufen=1" }); return res.end(); }
    res.writeHead(302, { location: safeNext(url.searchParams.get("next")) || "/dashboard", "set-cookie": auth.sessionCookie(r.sid) });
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

  // ----- Upload aus dem Chat: MCP-Connector (Streamable HTTP) und Bauanleitung für die KI -----
  if (p === "/mcp") return mcp(req, res);
  if (p === "/anleitung.md" && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-cache" });
    return res.end(guideText(baseUrl(req)));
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
      const body = await readBody(req, CONFIG.maxGameBytes);
      const game = games.publish(user, body.toString("utf8"), { title: url.searchParams.get("title"), visibility: url.searchParams.get("visibility") });
      return json(res, 201, gameView(game, req));
    }
    const m = p.match(/^\/api\/games\/([a-z0-9]+)$/);
    if (m) {
      const game = games.owned(user, m[1]);
      if (req.method === "GET") return json(res, 200, gameView(game, req));
      if (req.method === "PUT") { // neue Version hochladen, Link bleibt gleich
        const body = await readBody(req, CONFIG.maxGameBytes);
        return json(res, 200, gameView(games.update(user, game.id, { html: body.toString("utf8") }), req));
      }
      if (req.method === "PATCH") {
        const b = await readJson(req);
        return json(res, 200, gameView(games.update(user, game.id, { title: b.title, visibility: b.visibility }), req));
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
    if (!res.headersSent) {
      if (e instanceof GameError) fail(res, e.status, e.message);
      else fail(res, e.status || 500, e.status === 413 ? `Datei zu groß (höchstens ${CONFIG.maxGameBytes / 1024 / 1024} MB).` : "Serverfehler.");
    }
    if (!e.status) console.error(e);
  });
});

// Bauanleitung für die KI: eine Datei, ausgeliefert per MCP-Werkzeug und unter /anleitung.md
const GUIDE_FILE = path.join(__dirname, "docs", "ki-anleitung.md");
const guideText = (base) => fs.readFileSync(GUIDE_FILE, "utf8").replaceAll("{{SITE_NAME}}", CONFIG.siteName).replaceAll("{{BASE_URL}}", base);

const mcp = createMcpHandler({
  auth, games, siteName: CONFIG.siteName, maxBytes: CONFIG.maxGameBytes,
  view: (g, req) => gameView(g, req),
  listGames: (user) => store.gamesByOwner(user.id),
  guide: (req) => guideText(baseUrl(req)),
  baseUrl,
});

const relay = attachRelay(server, {
  gameExists: (id) => id === "_lokal" || !!store.gameById(id),
  log: (s) => { if (!process.env.QUIET) console.log(new Date().toISOString().slice(11, 19), s); },
});

process.on("SIGINT", () => { store.flush(); process.exit(0); });
process.on("SIGTERM", () => { store.flush(); process.exit(0); });

server.listen(CONFIG.port, () => console.log(`${CONFIG.siteName} läuft: http://localhost:${CONFIG.port}`));
