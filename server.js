// Spiele-Hosting für die lokale Demo: Anmeldung, Upload, öffentliche Spiel-Links, Entdecken-Seite
// und der generische Multiplayer-Relay – alles in einem Node-Prozess.
// Start: npm install && node server.js   (Port über PORT, Standard 8080)
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { createStore } = require("./lib/store");
const { createAuth, createDevMailer } = require("./lib/auth");
const { attachRelay, cleanText, isOffensive } = require("./lib/relay");
const { createLeaderboards } = require("./lib/leaderboard");
const { sanitizeUi } = require("./lib/ui-config");
const { detectBlocks, classifyGame, uiForBlocks, views: viewsOf } = require("./lib/blocks");
const { createModeration, REPORT_REASONS } = require("./lib/moderation");
const { createGames, GameError } = require("./lib/games");
const { createMcpHandler } = require("./lib/mcp");
const { createOAuth, OAuthError } = require("./lib/oauth");
const { createMailer } = require("./lib/mail");
const bundle = require("./lib/bundle");
const { parseTrustProxy, createClientInfo, APP_SECURITY_HEADERS } = require("./lib/net");
const { ADDRESS_MIN, ADDRESS_MAX } = require("./lib/address");
const { createCommunity, CommunityError } = require("./lib/community");
const { createCovers } = require("./lib/cover");
const onboarding = require("./lib/onboarding");
const { PLANS, COMMUNITY, limitsFor, SERVER: SERVER_LIMITS, DEFAULT_PLAN, gameLimits: gameSizeLimits, largestGame } = require("./lib/limits");

const CONFIG = {
  port: Number(process.env.PORT) || 8080,
  siteName: process.env.SITE_NAME || "Lobbly", // Platzhalter, bis es einen echten Namen gibt
  dataDir: process.env.DATA_DIR || path.join(__dirname, "data"),
  baseUrl: (process.env.BASE_URL || "").replace(/\/$/, ""), // lokal leer: aus dem Host-Header ableiten; in Produktion Pflicht
  // Später zwei Domains: App/Login/Admin (z. B. https://lobbly.com) und Spiele (z. B. https://lobbly-games.net).
  // Leer lassen = alles auf einem Host (lokal). Ist GAMES_ORIGIN gesetzt, liefert dieser Host nur noch Spiele aus.
  appOrigin: (process.env.APP_ORIGIN || "").replace(/\/$/, ""),
  gamesOrigin: (process.env.GAMES_ORIGIN || "").replace(/\/$/, ""),
  // GAME_SUBDOMAINS=1 (nur mit GAMES_ORIGIN): jedes Spiel unter eigener Subdomain, <adresse>.<spiele-domain>.
  // Braucht Wildcard-DNS (*.<spiele-domain>) und ein Wildcard-Zertifikat. Aus = Pfade /g/<adresse>/ (z. B. Demo auf fly.dev).
  gameSubdomains: process.env.GAME_SUBDOMAINS === "1",
  adminEmails: (process.env.ADMIN_EMAILS || "").split(",").map(e => e.trim().toLowerCase()).filter(Boolean),
  killSwitch: process.env.KILL_SWITCH === "1", // Notschalter ohne Browser: KILL_SWITCH=1 node server.js
  devMode: process.env.NODE_ENV !== "production",  // lokal: Login-Link direkt anzeigen, erster Account wird Admin
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY), // Proxy/CDN davor? Dann echte Client-IP aus dessen Header (lib/net.js)
  // Alle Grenzen (Spieler, Nachrichten, Upload, Speicher …) stehen in lib/limits.js, je Plan.
};

// In Produktion darf die eigene Adresse nie aus dem Host-Header der Anfrage kommen: sonst ließen sich
// Login-Links auf fremde Domains umbiegen (Account-Übernahme).
if (!CONFIG.devMode && !CONFIG.baseUrl && !CONFIG.appOrigin) {
  console.error("NODE_ENV=production braucht BASE_URL (oder APP_ORIGIN), z. B. BASE_URL=https://lobbly.example");
  process.exit(1);
}
if (!CONFIG.devMode && !CONFIG.adminEmails.length) console.warn("Hinweis: ADMIN_EMAILS ist leer, in Produktion gibt es dann keinen Admin.");
const PUBLIC_DIR = path.join(__dirname, "public");
// Adresse eines Spiels im Link: zufällige ID (8 Zeichen) oder Wunsch-Adresse (Pro, lib/address.js)
const GAME_ADDR_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const findGame = (a) => (GAME_ADDR_RE.test(a) && store.gameByAddress(a)) || null;

const store = createStore(CONFIG.dataDir);
const mailer = createMailer({ devMailer: createDevMailer(), siteName: CONFIG.siteName, devMode: CONFIG.devMode, log: (s) => console.log(s) });
const oauth = createOAuth({ store, siteName: CONFIG.siteName });
const auth = createAuth({ store, mailer, secureCookies: !CONFIG.devMode, firstUserAdmin: CONFIG.devMode });
const client = createClientInfo(CONFIG.trustProxy);
const log = (s) => { if (!process.env.QUIET) console.log(new Date().toISOString().slice(11, 19), s); };
const mod = createModeration({ store, log, killSwitchEnv: CONFIG.killSwitch });
setInterval(() => store.sweep(), 10 * 60 * 1000).unref();

// ---------- kleine Helfer ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

function json(res, status, obj, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...APP_SECURITY_HEADERS, ...headers });
  res.end(JSON.stringify(obj));
}
const fail = (res, status, error) => json(res, status, { error });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error("too large"), { status: 413 })); req.destroy(); return; }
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
  if (CONFIG.baseUrl) return CONFIG.baseUrl;
  if (!CONFIG.devMode) return CONFIG.appOrigin; // nie dem Host-Header glauben (siehe Startprüfung)
  return `${client.proto(req)}://${req.headers.host}`;
}
const appUrl = (req) => CONFIG.appOrigin || baseUrl(req);
const gamesUrl = (req) => CONFIG.gamesOrigin || baseUrl(req);
const hostOf = (o) => { try { return o ? new URL(o).host : null; } catch { return null; } };
const GAMES_HOST = hostOf(CONFIG.gamesOrigin);
const SUBDOMAINS = !!(GAMES_HOST && CONFIG.gameSubdomains);
if (CONFIG.gameSubdomains && !GAMES_HOST) console.warn("Hinweis: GAME_SUBDOMAINS=1 braucht GAMES_ORIGIN, Spiele bleiben unter /g/<adresse>/.");
// Öffentlicher Link eines Spiels (Wunsch-Adresse, sonst ID); rest = Pfad im Spiel samt Query
function gameUrl(g, req, rest = "/") {
  const a = g.address || g.id;
  if (SUBDOMAINS) { const u = new URL(CONFIG.gamesOrigin); return `${u.protocol}//${a}.${u.host}${rest}`; }
  return `${gamesUrl(req)}/g/${a}${rest}`;
}
// Wie eine Adresse im Link aussieht (fürs Dashboard): Vorsilbe und Nachsilbe um den Namen
function addressBase(req) {
  if (SUBDOMAINS) { const u = new URL(CONFIG.gamesOrigin); return { before: `${u.protocol}//`, after: `.${u.host}/` }; }
  return { before: `${CONFIG.gamesOrigin || "" }/g/`, after: "/" };
}
// Subdomain eines Spiels aus dem Host-Header (nur im Subdomain-Modus), sonst null
function subdomainOf(req) {
  if (!SUBDOMAINS) return null;
  const h = String(req.headers.host || "").toLowerCase();
  if (!h.endsWith("." + GAMES_HOST)) return null;
  const label = h.slice(0, -GAMES_HOST.length - 1);
  return GAME_ADDR_RE.test(label) ? label : "";
}

// Admin: in Produktion nur über ADMIN_EMAILS. Lokal zusätzlich der erste Account (role "admin").
const isAdmin = (user) => !!user && (CONFIG.adminEmails.includes(user.email) || (CONFIG.devMode && user.role === "admin"));

// Nach dem Login zurück zur Seite, von der man kam (nur eigene Seiten, z. B. /neu)
const safeNext = (n) => (typeof n === "string" && (/^\/[a-z0-9-]*$/.test(n) || /^\/connect\?req=[A-Za-z0-9_-]{10,64}$/.test(n) || /^\/(games\/[a-z0-9-]{1,30}|u\/[A-Za-z0-9_]{1,20})(#comments)?$/.test(n)) ? n : null);

// Einfaches Zählfenster gegen Missbrauch (pro Schlüssel, z. B. IP oder Nutzer)
const windows = new Map();
function allow(key, max, ms) {
  const now = Date.now();
  const w = (windows.get(key) || []).filter(t => now - t < ms);
  if (w.length >= max) { windows.set(key, w); return false; }
  w.push(now); windows.set(key, w); return true;
}
// Alte Zählfenster aufräumen, damit die Map nicht endlos wächst
setInterval(() => {
  const now = Date.now();
  for (const [k, w] of windows) if (!w.length || now - w[w.length - 1] > 3600 * 1000) windows.delete(k);
}, 10 * 60 * 1000).unref();

// Anlegen/Aktualisieren gemeinsam für REST-API und MCP-Connector, inklusive Prüfung (Moderation)
// Grenzen eines Spiels = Plan seines Besitzers (lib/limits.js)
const gameLimits = (gameId) => { const g = store.gameById(gameId), u = g && store.userById(g.ownerId); return limitsFor(u && u.plan); };
const leaderboards = createLeaderboards({
  store, limitsFor: gameLimits,
  cleanName: (n, max) => {
    if (isOffensive(String(n || ""), mod.settings().blockedWords || [])) return "";
    return cleanText(n || "", max, []).replace(/\[link removed\]/g, "").trim(); // Beleidigungen: Name wird abgelehnt
  },
  roomOpen: (gameId, room) => relay.hasRoom(gameId, room), // Bestenliste pro Lobby nur, solange die Lobby offen ist
});

const games = createGames({
  store, limitsFor, allow, isAdmin,
  blockedWords: () => mod.settings().blockedWords || [],
  uploadsPaused: () => mod.settings().killSwitch,
  checkUpload: (draft, files) => ({ ...mod.checkUpload(draft, files), blocks: detectBlocks(files) }), // genutzte Bausteine bei jedem Upload neu erkennen
  afterSave: (g) => { if (mod.offlineReason(g)) relay.closeGame(g.id); covers.afterUpload(g); },
});

// Spielseiten: Profile, Likes, Kommentare (lib/community.js) und Titelbilder (lib/cover.js)
const community = createCommunity({
  store, isAdmin, allow, siteName: CONFIG.siteName, log,
  blockedWords: () => mod.settings().blockedWords || [],
  notify: (kind, text, ref) => mod.notify(kind, text, ref),
});
const covers = createCovers({ store, dataDir: CONFIG.dataDir, log, localUrl: (g) => `http://127.0.0.1:${CONFIG.port}/g/${g.id}/` });
const coverUrl = (g) => g.cover && g.cover.file ? `/covers/${g.id}/${g.cover.file}` : null;
// Info-Seite eines Spiels auf der Plattform (nicht das Spiel selbst)
const pageUrl = (g, req) => `${appUrl(req)}/games/${g.address || g.id}`;
// Darf jemand die Spielseite sehen? Öffentlich und online für alle; Ersteller und Admins immer (mit Hinweis)
function pageVisible(g, viewer) {
  if (!g || !g.version) return false;
  if (viewer && (viewer.id === g.ownerId || isAdmin(viewer))) return true;
  const owner = store.userById(g.ownerId);
  return g.visibility === "public" && !mod.offlineReason(g) && !(owner && owner.blocked) && !mod.settings().killSwitch;
}
const viewer = (req) => { const w = auth.identify(req); return w && w.via === "cookie" && !w.user.blocked ? w.user : null; };

// Genutzte Bausteine eines Spiels (beim Upload erkannt; ältere Spiele werden beim ersten Bedarf nachgeprüft)
function blocksOf(g) {
  if (!g) return [];
  if (Array.isArray(g.blocks)) return g.blocks;
  let blocks = [];
  try { blocks = detectBlocks(store.readGameFiles(g.id)); } catch { /* Dateien fehlen: nichts freischalten */ }
  store.updateGame(g.id, { blocks });
  return blocks;
}

// Spieltyp (bestimmt die Größengrenze); ältere Spiele ohne gespeicherten Typ einmal nachträglich erkennen
function kindOf(g) {
  if ((g.type === "singleplayer" || g.type === "multiplayer") && g.typeReason) return { type: g.type, reason: g.typeReason };
  let kind = { type: "multiplayer", reason: "The game's files couldn't be read, so the stricter multiplayer limits apply." };
  try { kind = classifyGame(store.readGameFiles(g.id), blocksOf(g)); } catch { /* Dateien fehlen */ }
  store.updateGame(g.id, { type: kind.type, typeReason: kind.reason });
  return kind;
}
const typeOf = (g) => kindOf(g).type;
// Grenzen, die für genau dieses Spiel gelten (Plan des Besitzers + Spieltyp) – für Dashboard und Connector
function limitsOfGame(g) {
  const owner = store.userById(g.ownerId), l = limitsFor(owner && owner.plan), kind = kindOf(g), size = gameSizeLimits(l.hosting, kind.type);
  return { plan: l.plan, ...size, ...(kind.type === "multiplayer" ? { maxRoomsPerGame: l.relay.maxRoomsPerGame, maxPlayersPerRoom: l.relay.maxPlayersPerRoom,
    msgsPerSecond: l.relay.msgsPerSecond, maxMessageBytes: l.relay.maxMessageBytes, stateBytes: l.state.maxBytes } : {}), leaderboards: l.leaderboard.maxBoards };
}

function gameView(g, req) {
  const blocks = blocksOf(g);
  return {
    id: g.id, title: g.title, description: g.description, visibility: g.visibility,
    url: gameUrl(g, req), address: g.address || null, oldAddresses: g.oldAddresses || [], idUrl: gameUrl({ id: g.id }, req), views: g.views, bytes: g.bytes, fileCount: (g.files || []).length,
    createdAt: g.createdAt, updatedAt: g.updatedAt,
    live: relay.gameStats(g.id),
    leaderboards: store.leaderboardNames(g.id).length,
    blocks, type: kindOf(g).type, typeReason: kindOf(g).reason, limits: limitsOfGame(g), ui: uiForBlocks(sanitizeUi(g.ui), blocks),
    page: pageUrl(g, req), cover: coverUrl(g), coverSource: g.cover ? g.cover.source : null, descriptionCustom: !!g.descriptionCustom,
    commentsOff: !!g.commentsOff, likes: Object.keys(store.likesOf(g.id)).length,
    comments: store.commentsForGame(g.id).filter(c => c.status === "visible").length,
    status: g.status || "active", statusBy: g.statusBy || null,
    ...(g.warnings && g.warnings.length ? { warnings: g.warnings } : {}),
  };
}

// Alles für die Spielseite /games/<adresse>: öffentlich, ohne E-Mail des Erstellers
const BLOCK_LABELS = { lobby: "Lobby", chat: "Chat", leaderboard: "Leaderboard", state: "Shared game state", host: "Host controls", moderation: "Kick & mute" };
function gamePage(g, req, me) {
  const v = gameView(g, req), owner = store.userById(g.ownerId);
  const mine = !!me && me.id === g.ownerId;
  return {
    id: v.id, title: v.title, description: v.description || "", url: v.url, page: v.page, cover: v.cover, type: v.type, typeReason: v.typeReason,
    uses: v.blocks.map(b => BLOCK_LABELS[b] || b), views: v.views, live: v.live, createdAt: v.createdAt, updatedAt: v.updatedAt,
    by: owner && owner.handle && !owner.blocked ? owner.handle : null,
    ...community.likeInfo(g.id, me), comments: v.comments, commentsOff: v.commentsOff,
    viewer: me ? { signedIn: true, handle: me.handle || null, mine, admin: isAdmin(me), canComment: !v.commentsOff || mine || isAdmin(me) } : { signedIn: false },
    ...(mine || (me && isAdmin(me)) ? { notice: g.visibility !== "public" ? "unlisted" : (mod.offlineReason(g) || null) } : {}),
    limits: { commentMaxChars: COMMUNITY.commentMaxChars },
  };
}

// Grenzen des Accounts fürs Dashboard (Anzeige) und /api/me
function userLimits(user) {
  const l = limitsFor(user.plan), h = l.hosting;
  const usedBytes = store.gamesByOwner(user.id).reduce((n, g) => n + (g.bytes || 0), 0);
  const sp = gameSizeLimits(h, "singleplayer");
  return { plan: l.plan, maxGames: h.maxGamesPerUser, maxBytes: h.maxGameBytes, maxFileBytes: h.maxFileBytes, maxFiles: h.maxFiles,
    spMaxBytes: sp.maxGameBytes, spMaxFileBytes: sp.maxFileBytes, spMaxFiles: sp.maxFiles,
    maxAccountBytes: h.maxAccountBytes, usedBytes, maxPlayersPerRoom: l.relay.maxPlayersPerRoom, leaderboards: l.leaderboard.maxBoards,
    maxRoomsPerGame: l.relay.maxRoomsPerGame, maxPlayersPerGame: l.relay.maxPlayersPerGame, leaderboardEntries: l.leaderboard.maxEntries,
    customAddress: h.customAddress || isAdmin(user), addressPattern: { min: ADDRESS_MIN, max: ADDRESS_MAX }, addressBase: addressBase(),
    plans: planOverview() };
}

// Alle Grenzen für die öffentliche Seite /limits, direkt aus lib/limits.js (nichts doppelt gepflegt)
function publicLimits() {
  const plans = {};
  for (const name of Object.keys(PLANS)) { const l = limitsFor(name); plans[name] = { relay: l.relay, state: l.state, chat: l.chat, names: l.names, leaderboard: l.leaderboard, hosting: l.hosting }; }
  return { plans, server: { maxPerIp: SERVER_LIMITS.maxPerIp, connectsPerMin: SERVER_LIMITS.connectsPerMin, graceMs: SERVER_LIMITS.graceMs,
    loginsPer10Min: SERVER_LIMITS.loginsPer10Min, reportsPerHour: SERVER_LIMITS.reportsPerHour, addressChangesPerDay: SERVER_LIMITS.addressChangesPerDay }, community: COMMUNITY };
}

// Stand des Onboardings. Der Namens-Schritt erscheint erst, wenn es Profile gibt (lib/community.js, PUT /api/profile).
const PROFILES = fs.existsSync(path.join(__dirname, "lib", "community.js"));
function onboardingOf(user) {
  return onboarding.status(user, { profiles: PROFILES, hasName: !!user.handle,
    aiConnected: oauth.grantsFor(user.id).length > 0 || !!user.apiKeyHint, gameCount: store.gamesByOwner(user.id).length });
}

// Free und Pro nebeneinander (Planvergleich im Dashboard); Werte nur aus lib/limits.js
function planOverview() {
  const out = {};
  for (const name of Object.keys(PLANS)) {
    const l = PLANS[name];
    out[name] = { maxGames: l.hosting.maxGamesPerUser, maxAccountBytes: l.hosting.maxAccountBytes, maxGameBytes: l.hosting.maxGameBytes,
      maxFileBytes: l.hosting.maxFileBytes, maxFiles: l.hosting.maxFiles, spMaxGameBytes: l.hosting.singleplayer.maxGameBytes, maxRoomsPerGame: l.relay.maxRoomsPerGame,
      maxPlayersPerRoom: l.relay.maxPlayersPerRoom, msgsPerSecond: l.relay.msgsPerSecond, stateBytes: l.state.maxBytes,
      leaderboards: l.leaderboard.maxBoards, leaderboardEntries: l.leaderboard.maxEntries, customAddress: !!l.hosting.customAddress };
  }
  return out;
}

// Spielinhalt aus einer REST-Anfrage: HTML-Datei, ZIP oder JSON { files: [{ path, content, encoding }] }
// Transportgrenze = größtes Spiel im Plan des Accounts (Singleplayer); die genaue Grenze je Spieltyp prüft lib/games.js
const uploadCap = (user) => largestGame(limitsFor(user && user.plan).hosting).maxGameBytes;
async function readGameInput(req, user) {
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  const cap = uploadCap(user);
  const body = await readBody(req, type === "application/json" ? Math.ceil(cap * 1.4) + 1024 * 1024 : cap); // Base64 ist etwa 4/3 so groß
  if (type === "application/zip" || type === "application/x-zip-compressed" || (body.length > 4 && body.readUInt32LE(0) === 0x04034b50)) return { zip: body };
  if (type === "application/json") {
    let b; try { b = JSON.parse(body.toString("utf8")); } catch { throw new GameError(400, "Invalid JSON."); }
    if (!b || (b.files === undefined && b.html === undefined)) throw new GameError(400, "Send { files: [{ path, content, encoding }] } or { html }.");
    return { files: b.files, html: b.html, removeFiles: b.removeFiles, title: b.title, visibility: b.visibility, address: b.address };
  }
  return { html: body.toString("utf8") };
}

// SDK und Artifact-Adapter in jedes hochgeladene Spiel einsetzen
function injectRuntime(html, gameId, req) {
  const g = store.gameById(gameId);
  // ui: Aussehen der fertigen SDK-Ansichten aus dem Baustein-Konfigurator (gilt sofort, ohne neuen Upload)
  const site = { name: CONFIG.siteName, app: appUrl(req), report: `${appUrl(req)}/report?game=${gameId}`, ...(g && g.visibility === "public" ? { page: pageUrl(g, req) } : {}), ...(g && uiForBlocks(sanitizeUi(g.ui), blocksOf(g)) ? { ui: uiForBlocks(sanitizeUi(g.ui), blocksOf(g)) } : {}) };
  const tags = `<script>window.MULTIPLAYER_GAME=${JSON.stringify(gameId)};window.HOST_INFO=${JSON.stringify(site).replace(/</g, "\\u003c")};</script>` +
    `<script src="/multiplayer.js"></script><script src="/host.js"></script>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tags);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + "<head>" + tags + "</head>");
  return tags + html;
}

// Fremdes HTML läuft ohne eigenen Origin: es kommt weder an Cookies noch an die Seiten der Plattform.
const GAME_CSP = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads";
// Spiele dürfen nur mit ihrem eigenen Host reden (Dateien, Relay /ws, Bestenliste). Fremde Server (eigene WebSockets,
// Firebase, PeerJS-Signalisierung, Tracking) sind gesperrt: Multiplayer läuft nur über unseren Relay mit seinen Grenzen,
// Moderation und Wortfilter, und die Einstufung Singleplayer/Multiplayer lässt sich nicht umgehen.
// Bilder, Schriften, Skripte und Styles von CDNs bleiben erlaubt (nur connect-src ist eingeschränkt).
const gameCsp = (req) => {
  const host = String(req.headers.host || "").replace(/[^A-Za-z0-9.:\[\]-]/g, "");
  const own = host ? ` https://${host} http://${host} wss://${host} ws://${host}` : "";
  return `${GAME_CSP}; connect-src 'self'${own} blob: data:`;
};

// Seite, die statt eines Spiels erscheint (gesperrt, in Prüfung, Notschalter)
const OFFLINE_TEXT = {
  kill: [503, "Back in a moment", "Games are offline for maintenance right now. Please try again in a little while."],
  review: [503, "Being reviewed", "This game is offline for now while we take a look at it."],
  blocked: [410, "Not available", "This game was removed because it broke our rules."],
  "owner-blocked": [410, "Not available", "This game is no longer available."],
  missing: [404, "Game not found", "This game doesn't exist (anymore). Maybe the link has a typo?"],
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SAD_MASCOT = fs.readFileSync(path.join(PUBLIC_DIR, "img", "mascot-sad.svg"), "utf8").replace("<svg ", '<svg width="96" height="96" ');
function sendOffline(req, res, reason) {
  let [status, title, text] = OFFLINE_TEXT[reason] || OFFLINE_TEXT.blocked;
  if (reason === "kill" && mod.settings().killMessage) text = mod.settings().killMessage;
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", ...(status === 503 ? { "retry-after": "600" } : {}) });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} – ${esc(CONFIG.siteName)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f5f0;color:#1c2420;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;text-align:center;padding:24px}
h1{font-size:30px;letter-spacing:-.02em;margin:18px 0 8px}p{color:#5f6a63;max-width:420px;margin:0 auto 18px}
a{display:inline-block;color:#1c2420;font-weight:600;text-decoration:none;border:1.5px solid #cfcdc2;border-radius:10px;padding:9px 16px;background:#fff}a:hover{border-color:#1c2420}</style></head>
<body><main>${SAD_MASCOT}<h1>${esc(title)}</h1><p>${esc(text)}</p><a href="${esc(appUrl(req))}/">Go to ${esc(CONFIG.siteName)}</a></main></body></html>`);
}

// Gemeinsamer Kopf und Fuß aller Plattform-Seiten (eine Quelle, damit Navigation und Links überall gleich sind)
const PARTIALS = { header: fs.readFileSync(path.join(__dirname, "views", "header.html"), "utf8"), footer: fs.readFileSync(path.join(__dirname, "views", "footer.html"), "utf8") };

function serveStatic(req, res, rel) {
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("Nicht gefunden"); }
    const ext = path.extname(file);
    if (ext === ".html") data = data.toString("utf8").replace("{{HEADER}}", () => PARTIALS.header).replace("{{FOOTER}}", () => PARTIALS.footer)
      .replaceAll("{{SITE_NAME_LC}}", CONFIG.siteName.toLowerCase()).replaceAll("{{SITE_NAME}}", CONFIG.siteName);
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-cache", ...APP_SECURITY_HEADERS });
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
    statusAt: g.statusAt || null, statusNote: g.statusNote || "", scan: g.scan || null, files: g.files || [],
    reportsOpen: open.length, reporters: new Set(open.map(r => r.reporter)).size, reportsTotal: reports.length,
    offline: mod.offlineReason(g),
  };
}

async function handleAdmin(req, res, p, admin, url) {
  const actor = admin.email;
  const s = mod.settings();

  if (p === "/api/admin/overview" && req.method === "GET") {
    const games = store.allGames();
    return json(res, 200, {
      settings: s, killSwitchForced: CONFIG.killSwitch, reasons: REPORT_REASONS,
      counts: {
        users: store.allUsers().length, blockedUsers: store.allUsers().filter(u => u.blocked).length,
        games: games.length, review: games.filter(g => g.status === "review").length, blocked: games.filter(g => g.status === "blocked").length,
        openReports: store.allReports().filter(r => r.status === "open").length, reportedComments: community.adminList().filter(c => c.reports).length, ...relay.stats(),
      },
      unread: store.notifications().filter(n => !n.read).length,
      origins: { app: appUrl(req), games: gamesUrl(req), separate: !!GAMES_HOST },
    });
  }
  if (p === "/api/admin/reports" && req.method === "GET") {
    return json(res, 200, { reports: store.allReports().slice(0, 500).map(r => {
      const g = store.gameById(r.gameId);
      return { ...r, gameTitle: g ? g.title : "(deleted)", gameStatus: g ? (g.status || "active") : "deleted", ownerEmail: (store.userById(r.ownerId) || {}).email || "?" };
    }) });
  }
  if (p === "/api/admin/games" && req.method === "GET") return json(res, 200, { games: store.allGames().map(g => adminGame(g, req)) });
  if (p === "/api/admin/users" && req.method === "GET") {
    return json(res, 200, { users: store.allUsers().map(u => ({
      id: u.id, email: u.email, handle: u.handle || null, role: isAdmin(u) ? "admin" : "user", plan: u.plan, createdAt: u.createdAt,
      blocked: !!u.blocked, blockedNote: u.blockedNote || "", games: store.gamesByOwner(u.id).length,
      reports: store.allReports().filter(r => r.ownerId === u.id).length,
    })) });
  }
  // Gemeldete und ausgeblendete Kommentare
  if (p === "/api/admin/comments" && req.method === "GET") return json(res, 200, { comments: community.adminList() });
  const acm = p.match(/^\/api\/admin\/comments\/(c_[a-f0-9]+)$/);
  if (acm && req.method === "POST") {
    const c = store.commentById(acm[1]), game = c && store.gameById(c.gameId);
    if (!c || !game) return fail(res, 404, "Comment not found.");
    const b = await readJson(req);
    if (b.action === "dismiss") { store.clearCommentReports(c.id); if (c.status === "hidden" && c.hiddenBy === "reports") store.updateComment(c.id, { status: "visible", hiddenBy: null }); }
    else if (["hide", "show", "delete"].includes(b.action)) community.moderate(admin, c, b.action, game);
    else return fail(res, 400, "Unknown action.");
    mod.audit(actor, "comment-" + b.action, c.gameId, `${c.id} · ${c.text.slice(0, 80)}`);
    return json(res, 200, { ok: true });
  }
  if (p === "/api/admin/audit" && req.method === "GET") return json(res, 200, { audit: store.audit(300) });
  if (p === "/api/admin/notifications" && req.method === "GET") return json(res, 200, { notifications: store.notifications(100) });
  if (p === "/api/admin/notifications/read" && req.method === "POST") { store.markNotificationsRead(); return json(res, 200, { ok: true }); }

  if (p === "/api/admin/settings" && req.method === "PUT") {
    const b = await readJson(req);
    const patch = {};
    const int = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 1000 ? n : null; };
    if (b.notifyAt !== undefined) { if (int(b.notifyAt) === null) return fail(res, 400, "Invalid notify threshold."); patch.notifyAt = int(b.notifyAt); }
    if (b.autoHideAt !== undefined) { if (int(b.autoHideAt) === null) return fail(res, 400, "Invalid offline threshold."); patch.autoHideAt = int(b.autoHideAt); }
    if (b.scanMode !== undefined) { if (!["hold", "flag", "off"].includes(b.scanMode)) return fail(res, 400, "Invalid check mode."); patch.scanMode = b.scanMode; }
    if (b.blockedWords !== undefined) patch.blockedWords = (Array.isArray(b.blockedWords) ? b.blockedWords : String(b.blockedWords).split(/[\n,]/))
      .map(w => String(w).trim()).filter(Boolean).slice(0, 200);
    store.updateSettings(patch);
    mod.audit(actor, "settings", "-", JSON.stringify(patch));
    return json(res, 200, { settings: mod.settings() });
  }
  if (p === "/api/admin/killswitch" && req.method === "POST") {
    const b = await readJson(req);
    const on = !!b.on;
    if (!on && CONFIG.killSwitch) return fail(res, 409, "The kill switch is set with KILL_SWITCH=1. Restart the server without it.");
    store.updateSettings({ killSwitch: on, killMessage: on ? String(b.message || "").trim().slice(0, 300) : "" });
    if (on) relay.closeAll("maintenance");
    mod.audit(actor, on ? "kill-on" : "kill-off", "all games", on ? String(b.message || "") : "");
    if (on) mod.notify("kill", `Kill switch turned on by ${actor}: all games offline.`);
    return json(res, 200, { settings: mod.settings() });
  }

  const gm = p.match(/^\/api\/admin\/games\/([a-z0-9]+)(\/source)?$/);
  if (gm) {
    const game = store.gameById(gm[1]);
    if (!game) return fail(res, 404, "Game not found.");
    if (gm[2] && req.method === "GET") { // Quelltext ansehen, ohne ihn auszuführen (?file=pfad, Standard index.html)
      let file = "index.html";
      try { file = bundle.cleanPath(url.searchParams.get("file") || "index.html"); } catch { /* Standard */ }
      const data = store.readGameFile(game.id, file);
      if (!data) return fail(res, 404, "File not found.");
      const text = bundle.isText(file);
      res.writeHead(200, { "content-type": text ? "text/plain; charset=utf-8" : bundle.mimeOf(file), "content-security-policy": "sandbox", "x-content-type-options": "nosniff", "cache-control": "no-store",
        ...(text || /^(image|audio|video)\//.test(bundle.mimeOf(file)) && !/svg/.test(file) ? {} : { "content-disposition": "attachment" }) });
      return res.end(data);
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
      } else if (b.action === "reset-address" || b.action === "release-address") {
        // Anstößige oder irreführende Wunsch-Adresse: zurück auf die ID. "reset" lässt den Namen für dieses Spiel
        // belegt (alte Links leiten weiter), "release" gibt ihn frei und alte Links enden auf 404.
        if (!game.address && !(game.oldAddresses || []).length) return fail(res, 400, "This game has no custom address.");
        games.resetAddress(game.id, { release: b.action === "release-address" });
        mod.audit(actor, "game-" + b.action, game.id, `${game.title} · ${[game.address, ...(game.oldAddresses || [])].filter(Boolean).join(", ")}${note ? " · " + note : ""}`);
        return json(res, 200, adminGame(store.gameById(game.id), req));
      } else if (b.action === "delete") {
        closeReports("resolved");
        relay.closeGame(game.id);
        store.deleteGame(game.id);
        mod.audit(actor, "game-delete", game.id, `${game.title} · ${note}`);
        return json(res, 200, { ok: true });
      } else return fail(res, 400, "Unknown action.");
      mod.audit(actor, "game-" + b.action, game.id, `${game.title}${note ? " · " + note : ""}`);
      return json(res, 200, adminGame(store.gameById(game.id), req));
    }
  }

  const um = p.match(/^\/api\/admin\/users\/([\w-]+)$/);
  if (um && req.method === "POST") {
    const u = store.userById(um[1]);
    if (!u) return fail(res, 404, "Account not found.");
    const b = await readJson(req);
    const note = String(b.note || "").trim().slice(0, 500);
    if (b.action === "block") {
      if (u.id === admin.id) return fail(res, 400, "You can't block yourself.");
      store.updateUser(u.id, { blocked: true, blockedAt: Date.now(), blockedNote: note });
      oauth.disconnectAll(u.id); // verbundene KI-Apps verlieren sofort den Zugang
      for (const g of store.gamesByOwner(u.id)) relay.closeGame(g.id);
    } else if (b.action === "unblock") {
      store.updateUser(u.id, { blocked: false, blockedNote: note });
    } else if (b.action === "plan") {
      // Plan von Hand setzen, solange es noch keine Bezahlung gibt (z. B. Pro für Tests und Demo)
      if (!["free", "pro"].includes(b.plan)) return fail(res, 400, "Unknown plan.");
      store.updateUser(u.id, { plan: b.plan });
      mod.audit(actor, "user-plan", u.email, b.plan + (note ? " · " + note : ""));
      return json(res, 200, { ok: true });
    } else return fail(res, 400, "Unknown action.");
    mod.audit(actor, "user-" + b.action, u.email, note);
    return json(res, 200, { ok: true });
  }

  const rpm = p.match(/^\/api\/admin\/reports\/(r_[a-f0-9]+)$/);
  if (rpm && req.method === "POST") {
    const r = store.reportById(rpm[1]);
    if (!r) return fail(res, 404, "Report not found.");
    const b = await readJson(req);
    if (!["dismissed", "resolved", "open"].includes(b.status)) return fail(res, 400, "Unknown status.");
    store.updateReport(r.id, { status: b.status, closedAt: Date.now(), closedBy: actor });
    mod.audit(actor, "report-" + b.status, r.gameId, r.id);
    return json(res, 200, { ok: true });
  }
  return fail(res, 404, "Unknown admin path.");
}

// ---------- OAuth-Endpunkte für den Connector ----------
// Erlaubt Aufrufe aus dem Browser (z. B. MCP Inspector, Web-Clients): Metadaten, Registrierung und Token sind öffentlich.
const OAUTH_CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization, mcp-protocol-version", "access-control-allow-methods": "GET, POST, OPTIONS" };
async function readForm(req) {
  const type = String(req.headers["content-type"] || "").toLowerCase();
  const raw = (await readBody(req, 16 * 1024)).toString("utf8");
  if (type.startsWith("application/json")) { try { return new URLSearchParams(Object.entries(JSON.parse(raw) || {}).map(([k, v]) => [k, String(v)])); } catch { return new URLSearchParams(); } }
  return new URLSearchParams(raw);
}
function oauthFail(res, e) {
  if (!(e instanceof OAuthError)) throw e;
  return json(res, e.status, { error: e.code, error_description: e.message }, OAUTH_CORS);
}
async function handleOAuth(req, res, p, url, ip) {
  const issuer = appUrl(req);
  if (req.method === "OPTIONS") { res.writeHead(204, OAUTH_CORS); return res.end(); }
  if (req.method === "GET" && (p === "/.well-known/oauth-protected-resource" || p === "/.well-known/oauth-protected-resource/mcp"))
    return json(res, 200, oauth.resourceMetadata(issuer), OAUTH_CORS);
  if (req.method === "GET" && (p === "/.well-known/oauth-authorization-server" || p === "/.well-known/oauth-authorization-server/mcp"))
    return json(res, 200, oauth.metadata(issuer), OAUTH_CORS);

  if (p === "/oauth/register" && req.method === "POST") {
    if (!allow("oauth-register:" + ip, 20, 3600 * 1000)) return json(res, 429, { error: "slow_down", error_description: "Too many registrations." }, OAUTH_CORS);
    let body; try { body = JSON.parse((await readBody(req, 16 * 1024)).toString("utf8")); } catch { return json(res, 400, { error: "invalid_client_metadata", error_description: "Send JSON." }, OAUTH_CORS); }
    try { return json(res, 201, oauth.register(body || {}), OAUTH_CORS); } catch (e) { return oauthFail(res, e); }
  }
  if (p === "/oauth/authorize" && req.method === "GET") {
    const r = oauth.startAuthorization(url.searchParams);
    if (r.redirect) { res.writeHead(302, { location: r.redirect }); return res.end(); }
    if (r.error) { res.writeHead(302, { location: "/connect?error=" + encodeURIComponent(r.error) }); return res.end(); }
    res.writeHead(302, { location: "/connect?req=" + r.requestId }); return res.end();
  }
  if (p === "/oauth/token" && req.method === "POST") {
    if (!allow("oauth-token:" + ip, 120, 10 * 60 * 1000)) return json(res, 429, { error: "slow_down" }, OAUTH_CORS);
    try { return json(res, 200, oauth.token(await readForm(req)), { ...OAUTH_CORS, pragma: "no-cache" }); } catch (e) { return oauthFail(res, e); }
  }
  if (p === "/oauth/revoke" && req.method === "POST") {
    oauth.revoke(await readForm(req));
    return json(res, 200, {}, OAUTH_CORS);
  }
  return json(res, 404, { error: "not_found" }, OAUTH_CORS);
}

// ---------- Routen ----------
async function handle(req, res) {
  let url, p;
  // Kaputte Prozent-Kodierung (z. B. /%E0%A4%A) ist ein Fehler des Aufrufers: 400 statt 500
  try { url = new URL(req.url, "http://x"); p = url.pathname; decodeURIComponent(p); }
  catch { res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }); return res.end("Bad request"); }
  const ip = client.ip(req);

  if (p === "/health") return json(res, 200, { ok: true, version: VERSION, ...relay.stats() });

  // Subdomain pro Spiel: meinspiel.<spiele-domain>/img/a.png wird intern zu /g/meinspiel/img/a.png
  const sub = subdomainOf(req);
  if (sub === "") { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("Game not found."); }
  if (sub && !(/^\/g\//.test(p) || p === "/multiplayer.js" || p === "/host.js")) p = `/g/${sub}${p}`;

  // Getrennte Domains: Der Spiele-Host liefert nur Spiele und SDK aus, nie Login, Dashboard oder Admin.
  if (GAMES_HOST) {
    const onGamesHost = req.headers.host === GAMES_HOST || !!sub;
    const gamePath = /^\/g\//.test(p) || p === "/multiplayer.js" || p === "/host.js";
    if (onGamesHost && !gamePath) { res.writeHead(p === "/" ? 302 : 404, p === "/" ? { location: appUrl(req) + "/" } : {}); return res.end(); }
    if (!onGamesHost && /^\/g\//.test(p)) { res.writeHead(301, { location: CONFIG.gamesOrigin + req.url }); return res.end(); }
  }

  // Hübsche Pfade für die Plattform-Seiten
  if (p === "/api/limits" && req.method === "GET") return json(res, 200, publicLimits()); // alle Grenzen öffentlich (Transparenz)
  const pages = { "/limits": "/limits.html", "/": "/index.html", "/login": "/login.html", "/dashboard": "/dashboard.html", "/discover": "/discover.html", "/admin": "/admin.html", "/developers": "/developers.html", "/report": "/report.html", "/new": "/new.html", "/connect": "/connect.html", "/customize": "/customize.html", "/welcome": "/welcome.html" };
  if (req.method === "GET" && pages[p]) return serveStatic(req, res, pages[p]);
  if (req.method === "GET" && /^\/games\/[a-z0-9-]+\/?$/.test(p)) return serveStatic(req, res, "/game-page.html");
  if (req.method === "GET" && /^\/u\/[A-Za-z0-9_]{1,40}\/?$/.test(p)) return serveStatic(req, res, "/profile.html");
  // Alte deutsche Pfade (frühere Links, Tests, Anleitung) leiten auf die englischen um
  const OLD = { "/entdecken": "/discover", "/melden": "/report", "/neu": "/new", "/anleitung.md": "/guide.md" };
  if (req.method === "GET" && OLD[p]) {
    const q = new URLSearchParams(url.search);
    if (q.has("spiel")) { q.set("game", q.get("spiel")); q.delete("spiel"); }
    const qs = q.toString();
    res.writeHead(301, { location: OLD[p] + (qs ? "?" + qs : "") }); return res.end();
  }

  // ----- Anmeldung -----
  if (p === "/auth/login" && req.method === "POST") {
    // Nur JSON (wie unsere Login-Seite es schickt): ein Formular einer fremden Seite kann das nicht und löst keine Mails aus
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) return fail(res, 415, "Send JSON.");
    if (!allow("login:" + ip, SERVER_LIMITS.loginsPer10Min, 10 * 60 * 1000)) return fail(res, 429, "Too many attempts. Please try again in a few minutes.");
    const { email, next } = await readJson(req);
    const e = auth.normalizeEmail(email);
    if (!e) return fail(res, 400, "Please enter a valid email address.");
    let link;
    try { link = await auth.requestLogin(e, appUrl(req), safeNext(next)); }
    catch (err) { console.error("Mailversand fehlgeschlagen:", err.message); return fail(res, 502, "We couldn't send the email right now. Please try again in a minute."); }
    return json(res, 200, { ok: true, ...(CONFIG.devMode ? { devLink: link } : {}) });
  }
  // Login-Link: GET zeigt nur eine Seite mit „Sign in“-Knopf, der Link wird erst beim Klick eingelöst.
  // So verbrauchen Mail-Scanner (Outlook Safe Links, Firmen-Gmail), die Links vorab öffnen, ihn nicht.
  if (p === "/auth/verify" && req.method === "GET") return serveStatic(req, res, "/verify.html");
  if (p === "/auth/verify" && req.method === "POST") {
    // Nur unsere eigene Seite (eigener Header): eine fremde Seite kann niemanden in ihr Konto einloggen (Login-CSRF)
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    const b = await readJson(req);
    const r = auth.verifyLogin(b.token);
    if (!r) return fail(res, 410, "expired");
    if (r.blocked) return fail(res, 403, "blocked");
    // Neuer Account ohne besonderes Ziel (z. B. nicht mitten im Connector-Verbinden): erst das Onboarding
    const next = safeNext(b.next);
    return json(res, 200, { ok: true, next: next && !(r.isNew && next === "/dashboard") ? next : r.isNew ? "/welcome" : "/dashboard" }, { "set-cookie": auth.sessionCookie(r.sid) });
  }
  if (p === "/auth/logout" && req.method === "POST") {
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    auth.logout(req);
    return json(res, 200, { ok: true }, { "set-cookie": auth.clearCookie() });
  }

  // ----- Öffentliche API -----
  if (p === "/api/plans" && req.method === "GET") return json(res, 200, { plans: planOverview() }); // Planvergleich auf der Startseite
  if (p === "/api/discover" && req.method === "GET") {
    return json(res, 200, { games: store.publicGames().filter(g => !mod.offlineReason(g)).slice(0, 100).map(g => {
      const v = gameView(g, req), owner = store.userById(g.ownerId);
      return { id: v.id, title: v.title, description: v.description, url: v.url, page: v.page, cover: v.cover, likes: v.likes, comments: v.comments,
        type: v.type, by: owner && owner.handle && !owner.blocked ? owner.handle : null, views: v.views, live: v.live, updatedAt: v.updatedAt };
    }).filter(g => { const o = store.userById(store.gameById(g.id).ownerId); return !(o && o.blocked); }) });
  }

  // ----- Spielseiten und Profile (öffentlich lesbar, Liken/Kommentieren nur mit Account) -----
  const cv = p.match(/^\/covers\/([a-z0-9]+)\/([a-z]+-[a-z0-9]+\.(?:png|jpg|webp))$/);
  if (cv && req.method === "GET") {
    const g = store.gameById(cv[1]);
    const img = g && pageVisible(g, viewer(req)) ? covers.read(g.id, cv[2]) : null;
    if (!img) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": img.type, "cache-control": "public, max-age=86400", "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" });
    return res.end(img.data);
  }
  const gp = p.match(/^\/api\/page\/game\/([a-z0-9-]+)(\/comments|\/like)?$/);
  if (gp) {
    const found = findGame(gp[1]), game = found && found.game, me = viewer(req);
    if (!game || !pageVisible(game, me)) return fail(res, 404, "This game doesn't exist (anymore).");
    if (!gp[2] && req.method === "GET") return json(res, 200, gamePage(game, req, me));
    if (gp[2] === "/comments" && req.method === "GET") return json(res, 200, community.listComments(game, me));
    if (req.method === "POST") {
      if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
      if (!me) return fail(res, 401, "Sign in to do that.");
      const b = await readJson(req);
      if (gp[2] === "/like") return json(res, 200, community.setLike(me, game, b.on !== false));
      if (gp[2] === "/comments") { community.addComment(me, game, { text: b.text, parentId: b.parentId }); return json(res, 201, community.listComments(game, me)); }
    }
    return fail(res, 405, "Method not allowed.");
  }
  const cm = p.match(/^\/api\/comments\/(c_[a-f0-9]+)(\/report)?$/);
  if (cm && req.method === "POST") {
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    const c = store.commentById(cm[1]), game = c && store.gameById(c.gameId), me = viewer(req);
    if (!c || !game || c.status === "deleted" || !pageVisible(game, me)) return fail(res, 404, "This comment is gone.");
    const b = await readJson(req);
    if (cm[2]) { // melden geht auch ohne Account
      if (!allow("creport:" + ip, COMMUNITY.commentReportsPerHour, 3600 * 1000)) return fail(res, 429, "Too many reports. Please try again later.");
      if (!REPORT_REASONS[b.reason]) return fail(res, 400, "Please choose a reason.");
      return json(res, 200, community.report(c, game, { reason: b.reason, reporterKey: me ? "u:" + me.id : "ip:" + ip }));
    }
    if (!me) return fail(res, 401, "Sign in to do that.");
    community.moderate(me, c, b.action, game);
    return json(res, 200, community.listComments(game, me));
  }
  const up = p.match(/^\/api\/page\/user\/([A-Za-z0-9_]{1,40})$/);
  if (up && req.method === "GET") {
    const u = store.userByHandle(up[1]), pub = community.publicUser(u);
    if (!pub) return fail(res, 404, "This profile doesn't exist.");
    const me = viewer(req);
    const list = store.gamesByOwner(u.id).filter(g => g.visibility === "public" && pageVisible(g, null));
    return json(res, 200, { ...pub, me: !!me && me.id === u.id, games: list.map(g => { const v = gameView(g, req);
      return { id: v.id, title: v.title, description: v.description, page: v.page, url: v.url, cover: v.cover, likes: v.likes, comments: v.comments, type: v.type, views: v.views, live: v.live }; }) });
  }

  // ----- OAuth für den Connector (lib/oauth.js) -----
  if (p.startsWith("/.well-known/oauth-") || p.startsWith("/oauth/")) return handleOAuth(req, res, p, url, ip);

  // ----- Upload aus dem Chat: MCP-Connector (Streamable HTTP) und Bauanleitung für die KI -----
  if (p === "/mcp") return mcp(req, res);
  // Skill zum Herunterladen: dieselbe Anleitung mit Skill-Kopf, zum Einfügen in ein KI-Projekt (Claude, ChatGPT, Gemini)
  if ((p === "/SKILL.md" || p === "/skill.md") && req.method === "GET") {
    const head = `---\nname: ${CONFIG.siteName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-multiplayer-games\n` +
      `description: Build multiplayer browser games that friends can play together via one link, and put them online with ${CONFIG.siteName}. Use when the user wants to make a game to play with others or asks to put a game online.\n---\n\n`;
    res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "content-disposition": 'attachment; filename="SKILL.md"', "cache-control": "no-cache" });
    return res.end(head + guideText(appUrl(req)));
  }
  if (p === "/guide.md" && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-cache" });
    return res.end(guideText(appUrl(req)));
  }

  // ----- Melden (ohne Account) -----
  const rm = p.match(/^\/api\/report\/([a-z0-9-]+)$/);
  if (rm) {
    const found = findGame(rm[1]), game = found && found.game;
    if (!game) return fail(res, 404, "This game doesn't exist (anymore).");
    if (req.method === "GET") return json(res, 200, { id: game.id, title: game.title, reasons: REPORT_REASONS });
    if (req.method === "POST") {
      if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
      if (!allow("report:" + ip, SERVER_LIMITS.reportsPerHour, 3600 * 1000)) return fail(res, 429, "Too many reports. Please try again later.");
      const b = await readJson(req);
      if (!REPORT_REASONS[b.reason]) return fail(res, 400, "Please choose a reason.");
      const text = String(b.text || "").trim().slice(0, 2000);
      const email = b.email ? auth.normalizeEmail(b.email) : null;
      if (b.email && !email) return fail(res, 400, "That email address doesn't look right.");
      const who = auth.identify(req);
      const r = mod.report({ game, reason: b.reason, text, email, reporterKey: who ? "u:" + who.user.id : "ip:" + ip });
      if (r.hidden) relay.closeGame(game.id);
      return json(res, 201, { ok: true });
    }
  }

  // ----- API für angemeldete Nutzer (Cookie oder API-Schlüssel) -----
  if (p.startsWith("/api/")) {
    const who = auth.identify(req);
    if (!who) return fail(res, 401, "Not signed in.");
    // Schutz gegen fremde Seiten, die mit dem Cookie des Nutzers Anfragen auslösen (CSRF)
    if (who.via === "cookie" && req.method !== "GET" && req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    const user = who.user;
    if (user.blocked) return fail(res, 403, "Your account is blocked.");

    if (p.startsWith("/api/admin/")) {
      if (!isAdmin(user) || who.via !== "cookie") return fail(res, 403, "Admins only.");
      return handleAdmin(req, res, p, user, url);
    }

    if (p === "/api/me" && req.method === "GET") {
      return json(res, 200, { email: user.email, role: user.role, isAdmin: isAdmin(user), plan: user.plan, apiKeyHint: user.apiKeyHint || null,
        handle: user.handle || null, bio: user.bio || "",
        limits: userLimits(user), onboarding: onboardingOf(user) });
    }
    // Onboarding: Schritt gesehen, überspringen, fertig, Karte ausblenden, neu starten
    if (p === "/api/onboarding" && req.method === "POST") {
      try { store.updateUser(user.id, onboarding.apply(user, await readJson(req))); }
      catch (e) { if (e.status) return fail(res, e.status, e.message); throw e; }
      return json(res, 200, onboardingOf(store.userById(user.id)));
    }
    // ----- Verbundene Apps (OAuth): Zustimmungsseite und Dashboard, nur mit Cookie -----
    if (p.startsWith("/api/oauth/")) {
      if (who.via !== "cookie") return fail(res, 403, "Only in the browser.");
      const rq = p.match(/^\/api\/oauth\/requests\/([A-Za-z0-9_-]+)(\/(approve|deny))?$/);
      if (rq && req.method === "GET" && !rq[2]) {
        const info = oauth.requestInfo(rq[1]);
        if (!info) return fail(res, 410, "This request has expired. Go back to your AI app and connect again.");
        return json(res, 200, { app: info.client.name, redirectHost: info.redirectHost, loopback: info.loopback, email: user.email });
      }
      if (rq && req.method === "POST" && rq[2]) {
        const to = oauth.decide(rq[1], user, rq[3] === "approve");
        if (!to) return fail(res, 410, "This request has expired. Go back to your AI app and connect again.");
        if (rq[3] === "approve") mod.audit(user.email, "oauth-connect", "-", (oauth.grantsFor(user.id)[0] || {}).name || "");
        return json(res, 200, { redirect: to });
      }
      if (p === "/api/oauth/grants" && req.method === "GET") return json(res, 200, { apps: oauth.grantsFor(user.id) });
      const gd = p.match(/^\/api\/oauth\/grants\/(g_[A-Za-z0-9_-]+)$/);
      if (gd && req.method === "DELETE") return oauth.disconnect(user.id, gd[1]) ? json(res, 200, { ok: true }) : fail(res, 404, "Not found.");
      return fail(res, 404, "Unknown path.");
    }
    // Öffentliches Profil: Benutzername (auch Profil-Adresse /u/<name>) und kurze Info; die E-Mail bleibt privat
    if (p === "/api/profile" && req.method === "PUT") {
      if (who.via !== "cookie") return fail(res, 403, "Only in the browser.");
      const b = await readJson(req);
      const u = community.updateProfile(user, { handle: b.handle, bio: b.bio });
      return json(res, 200, { handle: u.handle, bio: u.bio || "" });
    }
    // Titelbild: eigenes Bild hochladen (PUT, Bilddatei als Body), neu aufnehmen (POST …/capture), zurück zum Pixelbild (DELETE)
    const cvm = p.match(/^\/api\/games\/([a-z0-9]+)\/cover(\/capture)?$/);
    if (cvm) {
      const game = games.owned(user, cvm[1]);
      if (cvm[2] && req.method === "POST") {
        if (!covers.available()) return fail(res, 501, "Automatic screenshots aren't available on this server. Upload your own picture instead.");
        if (!allow("capture:" + user.id, 10, 3600 * 1000)) return fail(res, 429, "That's a lot of screenshots. Please try again later.");
        const c = await covers.capture(game.id, { force: true });
        if (!c) return fail(res, 502, "We couldn't take a screenshot of this game. Upload your own picture instead.");
        return json(res, 200, gameView(store.gameById(game.id), req));
      }
      if (!cvm[2] && req.method === "PUT") {
        if (!allow("cover:" + user.id, 30, 3600 * 1000)) return fail(res, 429, "Too many uploads. Please try again later.");
        let img;
        try { img = await readBody(req, COMMUNITY.coverMaxBytes + 1024); } catch (e) { if (e.status === 413) throw new CommunityError(413, `The picture can be at most ${COMMUNITY.coverMaxBytes / 1048576} MB.`); throw e; }
        covers.upload(game, img);
        return json(res, 200, gameView(store.gameById(game.id), req));
      }
      if (!cvm[2] && req.method === "DELETE") { covers.remove(game); return json(res, 200, gameView(store.gameById(game.id), req)); }
    }
    if (p === "/api/key" && req.method === "POST") {
      if (who.via !== "cookie") return fail(res, 403, "New keys can only be created in the dashboard.");
      return json(res, 200, { apiKey: auth.newApiKey(user.id) });
    }
    if (p === "/api/games" && req.method === "GET") {
      return json(res, 200, { games: store.gamesByOwner(user.id).map(g => gameView(g, req)) });
    }
    if ((p === "/api/games" && req.method === "POST") || (/^\/api\/games\/[a-z0-9]+$/.test(p) && req.method === "PUT")) {
      if (mod.settings().killSwitch) return fail(res, 503, "Uploads are paused for maintenance right now.");
    }
    if (p === "/api/games" && req.method === "POST") {
      const input = await readGameInput(req, user);
      const game = games.publish(user, input, { title: url.searchParams.get("title") || input.title, visibility: url.searchParams.get("visibility") || input.visibility, address: url.searchParams.get("address") || input.address || undefined });
      return json(res, 201, gameView(game, req));
    }
    // Bestenlisten eines eigenen Spiels ansehen und zurücksetzen
    const lbm = p.match(/^\/api\/games\/([a-z0-9]+)\/leaderboards(?:\/([A-Za-z0-9_-]{1,32}))?$/);
    if (lbm) {
      const game = games.owned(user, lbm[1]);
      if (!lbm[2] && req.method === "GET") return json(res, 200, { leaderboards: leaderboards.list(game.id), limits: leaderboards.limits(game.id) });
      if (lbm[2] && req.method === "DELETE") { leaderboards.reset(game.id, lbm[2]); return json(res, 200, { ok: true }); }
    }
    // Wunsch-Adresse (Pro): { address: "meinspiel" } setzen/ändern, { address: null } entfernen
    const am = p.match(/^\/api\/games\/([a-z0-9]+)\/address$/);
    if (am && req.method === "PUT") {
      const game = games.owned(user, am[1]);
      const b = await readJson(req);
      if (b.address === undefined) return fail(res, 400, "Send { address: \"my-game\" } or { address: null }.");
      return json(res, 200, gameView(games.update(user, game.id, { address: b.address }), req));
    }
    const m = p.match(/^\/api\/games\/([a-z0-9]+)$/);
    if (m) {
      const game = games.owned(user, m[1]);
      if (req.method === "GET") return json(res, 200, { ...gameView(game, req), files: game.files || [] });
      if (req.method === "PUT") { // neue Version hochladen, Link bleibt gleich
        // ZIP oder Dateiliste = das ganze Spiel. Nur eine HTML-Datei = neue index.html, andere Dateien bleiben.
        // ?merge=1 bei einer Dateiliste: nur die gesendeten Dateien ersetzen (removeFiles löscht).
        const input = await readGameInput(req, user);
        const merge = input.html !== undefined && input.files === undefined && !input.zip || url.searchParams.get("merge") === "1";
        const saved = games.update(user, game.id, { html: input.html, files: input.files, zip: input.zip, removeFiles: input.removeFiles, replaceAll: !merge });
        return json(res, 200, gameView(saved, req));
      }
      if (req.method === "PATCH") {
        const b = await readJson(req);
        if (b.ui !== undefined) { // Baustein-Konfigurator: nur für Ansichten, die das Spiel wirklich nutzt
          if (b.ui !== null && !viewsOf(blocksOf(game)).length) return json(res, 409, { error: "This game doesn't use a ready-made lobby, chat or leaderboard, so there is nothing to customize." });
          store.updateGame(game.id, { ui: b.ui === null ? null : uiForBlocks(sanitizeUi(b.ui), blocksOf(game)) });
        }
        if (b.commentsOff !== undefined) store.updateGame(game.id, { commentsOff: !!b.commentsOff });
        if (b.title === undefined && b.visibility === undefined && b.description === undefined) return json(res, 200, gameView(store.gameById(game.id), req));
        return json(res, 200, gameView(games.update(user, game.id, { title: b.title, visibility: b.visibility, description: b.description }), req));
      }
      if (req.method === "DELETE") {
        store.deleteGame(game.id);
        relay.closeGame(game.id);
        return json(res, 200, { ok: true });
      }
    }
    return fail(res, 404, "Unknown API path.");
  }

  // ----- Gehostete Spiele -----
  // Ein Spiel liegt unter /g/<id>/ (Startseite index.html), seine Dateien darunter, z. B. /g/<id>/img/star.png.
  // So funktionieren relative Pfade, und später passt es 1:1 auf eine eigene Subdomain pro Spiel.
  if (p === "/g/multiplayer.js") return serveStatic(req, res, "/multiplayer.js"); // falls ein Spiel das SDK relativ einbindet
  // ----- Bestenliste eines Spiels (vom Spiel aus, ohne Account): /g/<id>/_lb/<board> -----
  // Spiele laufen in der Sandbox (Origin "null"), deshalb CORS für alle; ohne Cookies, nur öffentliche Daten.
  const lb = p.match(/^\/g\/([a-z0-9-]+)\/_lb\/([A-Za-z0-9_-]{1,32})$/);
  if (lb) {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type" };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const found = findGame(lb[1]), game = found && found.game;
    if (!game || mod.settings().killSwitch || mod.offlineReason(game)) return json(res, 404, { error: "This game doesn't exist (anymore)." }, cors);
    // Bestenlisten nur für Spiele, die den Baustein nutzen (erkannt beim Upload)
    if (!blocksOf(game).includes("leaderboard")) return json(res, 403, { error: "This game doesn't use a leaderboard. Upload a version that calls Multiplayer.leaderboard()." }, cors);
    try {
      if (req.method === "GET") {
        if (!allow(`lbget:${ip}`, 120, 60 * 1000)) return json(res, 429, { error: "Too many requests." }, cors);
        return json(res, 200, leaderboards.top(game.id, lb[2], Number(url.searchParams.get("limit")) || 10, url.searchParams.get("room")), cors);
      }
      if (req.method === "POST") {
        if (!allow(`lb:${ip}:${game.id}`, leaderboards.limits(game.id).submitsPerMin, 60 * 1000)) return json(res, 429, { error: "Too many scores. Try again in a minute." }, cors);
        const b = await readJson(req);
        return json(res, 200, leaderboards.submit(game.id, lb[2], { name: b.name, score: b.score, order: b.order, room: url.searchParams.get("room") }), cors);
      }
    } catch (e) { if (e.status) return json(res, e.status, { error: e.message }, cors); throw e; }
    return json(res, 405, { error: "Method not allowed." }, cors);
  }
  const g = p.match(/^\/g\/([a-z0-9-]+)(\/.*)?$/);
  if (g && (req.method === "GET" || req.method === "HEAD")) {
    const found = findGame(g[1]), game = found && found.game;
    if (mod.settings().killSwitch) return sendOffline(req, res, "kill");
    const notFound = (text = "This game doesn't exist (anymore).") => { res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" }); return res.end(text); };
    if (!game || !game.version) return notFound();
    // Alte Links ohne Schrägstrich am Ende: umleiten (Raum-Parameter bleiben erhalten)
    // Frühere Wunsch-Adresse (umbenannt oder zurückgesetzt): auf die aktuelle Adresse weiterleiten, Raum bleibt erhalten.
    // Im Subdomain-Modus auch /g/<adresse>/ auf dem Spiele-Host zur Subdomain.
    if (found.moved || (SUBDOMAINS && sub !== g[1])) { res.writeHead(301, { location: gameUrl(game, req, (g[2] || "/") + url.search) }); return res.end(); }
    if (!g[2]) { res.writeHead(301, { location: `/g/${g[1]}/${url.search}` }); return res.end(); }
    let rel;
    try { rel = decodeURIComponent(g[2].slice(1)); } catch { return notFound("File not found."); }
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    try { rel = bundle.cleanPath(rel); } catch { return notFound("File not found."); }
    const off = mod.offlineReason(game);
    if (off) return bundle.isHtml(rel) ? sendOffline(req, res, off) : notFound("This game is offline.");
    let data = store.readGameFile(game.id, rel);
    // SDK relativ eingebunden (z. B. <script src="multiplayer.js">), ohne eigene Datei dieses Namens
    if (!data && rel === "multiplayer.js") return serveStatic(req, res, "/multiplayer.js");
    if (!data) return notFound("File not found: " + rel);
    const etag = `"${game.version}"`;
    const headers = {
      "content-type": bundle.mimeOf(rel),
      "content-security-policy": gameCsp(req),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // Das Spiel läuft in einer Sandbox ohne eigenen Origin: fetch() und <script type=module> brauchen CORS
      "access-control-allow-origin": "*",
      "cache-control": "no-cache",
      etag,
    };
    if (bundle.isHtml(rel)) {
      if (rel === "index.html" && !covers.isShot(req)) store.updateGame(game.id, { views: (game.views || 0) + 1 });
      delete headers.etag; // HTML enthält eingesetzte Werte, immer frisch
      data = injectRuntime(data.toString("utf8"), game.id, req);
    } else if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, headers);
    return res.end(req.method === "HEAD" ? undefined : data);
  }

  if (req.method === "GET") return serveStatic(req, res, decodeURIComponent(p)); // p ist oben schon auf gültige Kodierung geprüft
  res.writeHead(405); res.end();
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!res.headersSent) {
      if (e instanceof GameError || e instanceof CommunityError) fail(res, e.status, e.message);
      else fail(res, e.status || 500, e.status === 413 ? "Upload too large for your plan. See the limits in your dashboard." : "Server error.");
    }
    if (!e.status) console.error(e);
  });
});

// Bauanleitung für die KI: eine Datei, ausgeliefert per MCP-Werkzeug und unter /guide.md
const GUIDE_FILE = path.join(__dirname, "docs", "ki-anleitung.md");
const FREE = limitsFor(DEFAULT_PLAN);
// Welcher Stand läuft? Das Deployment setzt GIT_SHA; sichtbar unter /health und in der KI-Anleitung.
const VERSION = (process.env.GIT_SHA || "local").slice(0, 7);
const TEMPLATE_FILE = path.join(__dirname, "docs", "vorlage-spiel.html"); // Spielvorlage mit Lobby, Raumzustand und Bestenliste (test/vorlage.js)
const guideText = (base) => fs.readFileSync(GUIDE_FILE, "utf8").replace("{{VERSION}}", VERSION).replace("{{TEMPLATE}}", () => fs.readFileSync(TEMPLATE_FILE, "utf8").trim()).replaceAll("{{SITE_NAME}}", CONFIG.siteName).replaceAll("{{BASE_URL}}", base)
  .replaceAll("{{MAX_GAME_MB}}", FREE.hosting.maxGameBytes / 1048576).replaceAll("{{MAX_FILE_MB}}", FREE.hosting.maxFileBytes / 1048576).replaceAll("{{MAX_FILES}}", FREE.hosting.maxFiles)
  .replaceAll("{{SP_GAME_MB}}", FREE.hosting.singleplayer.maxGameBytes / 1048576).replaceAll("{{SP_FILE_MB}}", FREE.hosting.singleplayer.maxFileBytes / 1048576).replaceAll("{{SP_FILES}}", FREE.hosting.singleplayer.maxFiles)
  .replaceAll("{{MAX_PLAYERS}}", FREE.relay.maxPlayersPerRoom).replaceAll("{{MAX_MESSAGE_KB}}", FREE.relay.maxMessageBytes / 1024).replaceAll("{{MSGS_PER_SECOND}}", FREE.relay.msgsPerSecond)
  .replaceAll("{{MAX_ROOMS}}", FREE.relay.maxRoomsPerGame)
  .replaceAll("{{LB_SUBMITS}}", FREE.leaderboard.submitsPerMin).replaceAll("{{LB_BOARDS}}", FREE.leaderboard.maxBoards).replaceAll("{{LB_ENTRIES}}", FREE.leaderboard.maxEntries).replaceAll("{{NAME_CHARS}}", FREE.names.maxChars)
  .replaceAll("{{MAX_PRESENCE_KB}}", FREE.relay.maxPresenceBytes / 1024).replaceAll("{{STATE_KB}}", FREE.state.maxBytes / 1024)
  .replaceAll("{{CHAT_CHARS}}", FREE.chat.maxChars).replaceAll("{{CHAT_PER_SECOND}}", FREE.chat.perSecond).replaceAll("{{IDLE_MIN}}", FREE.relay.idleCloseMs / 60000);

const mcp = createMcpHandler({
  auth, oauth, userById: (id) => store.userById(id), games, siteName: CONFIG.siteName, maxBytes: FREE.hosting.maxGameBytes, maxFileBytes: FREE.hosting.maxFileBytes, maxFiles: FREE.hosting.maxFiles,
  spMaxBytes: FREE.hosting.singleplayer.maxGameBytes, uploadCap,
  view: (g, req) => gameView(g, req),
  listGames: (user) => store.gamesByOwner(user.id),
  guide: (req) => guideText(appUrl(req)),
  baseUrl: appUrl,
});

const relay = attachRelay(server, {
  onRoomClosed: (gameId, room) => leaderboards.dropRoom(gameId, room),
  // Chat und Raumzustand nur für Spiele, die sie nutzen (null = keine Prüfung, z. B. lokaler Test-Raum)
  featuresOf: (gameId) => { const g = store.gameById(gameId); return g ? blocksOf(g) : null; },
  typeOf: (gameId) => { const g = store.gameById(gameId); return g ? typeOf(g) : "multiplayer"; }, // Singleplayer-Spiele bekommen keinen Raum
  blockedWords: () => mod.settings().blockedWords || [], // gleiche Wortliste wie bei der Upload-Prüfung, auch für Chat und Namen
  gameExists: (id) => {
    if (mod.settings().killSwitch) return false;
    if (id === "_lokal") return CONFIG.devMode; // offener Test-Raum ohne Spiel (alte Demo /example-game.html) nur lokal
    const game = store.gameById(id);
    return !!game && !mod.offlineReason(game);
  },
  ipOf: (req) => client.ip(req),
  // Woher darf eine Spiel-Verbindung kommen? Spiele laufen in der Sandbox ohne eigenen Origin (Browser schickt "null"),
  // dazu die eigenen Domains. Fremde Webseiten (z. B. https://irgendwas.example) werden abgewiesen.
  originAllowed: (origin, req) => {
    if (!origin || origin === "null") return true; // Sandbox-Spiele; Programme ohne Browser schicken keinen Origin
    const own = [CONFIG.appOrigin, CONFIG.gamesOrigin, CONFIG.baseUrl].filter(Boolean);
    if (!own.length || CONFIG.devMode) own.push(`${client.proto(req)}://${req.headers.host}`);
    const o = origin.replace(/\/$/, "");
    if (own.includes(o)) return true;
    // später eine Subdomain pro Spiel (<id>.lobbly-games.example)
    const gh = hostOf(CONFIG.gamesOrigin), oh = hostOf(o);
    return !!(gh && oh && oh.endsWith("." + gh));
  },
  // Grenzen eines Raums = Plan des Spiel-Besitzers (lib/limits.js); ohne Spiel (lokaler Test-Raum) gilt Free
  limits: { ...FREE.relay, maxConnections: SERVER_LIMITS.maxConnections },
  // ganzes Objekt (relay, state, chat, names …), der Relay liest daraus pro Raum
  // Lokaler Test-Raum ohne Spiel (nur im Dev-Modus): beliebig viele Räume, sonst Free-Werte
  limitsFor: (gameId) => { if (gameId === "_lokal") return { relay: { maxRoomsPerGame: 1e6, maxPlayersPerGame: 1e6 } }; return gameLimits(gameId); },
  log,
});

process.on("SIGINT", () => { store.flush(); process.exit(0); });
process.on("SIGTERM", () => { store.flush(); process.exit(0); });

server.listen(CONFIG.port, () => console.log(`${CONFIG.siteName} running: http://localhost:${CONFIG.port}`));
