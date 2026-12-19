// Spiele-Hosting für die lokale Demo: Anmeldung, Upload, öffentliche Spiel-Links, Entdecken-Seite
// und der generische Multiplayer-Relay – alles in einem Node-Prozess.
// Start: npm install && node server.js   (Port über PORT, Standard 8080)
"use strict";
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { createStore } = require("./lib/store");
const { createAuth, createDevMailer, token: randomToken } = require("./lib/auth");
const { createGoogleLogin } = require("./lib/google");
const { attachRelay, cleanText, isOffensive } = require("./lib/relay");
const QR = require("./public/qr.js");
const { createLeaderboards } = require("./lib/leaderboard");
const { createScoring } = require("./lib/scoring");
const { sanitizeUi } = require("./lib/ui-config");
const { detectBlocks, classifyGame, uiForBlocks } = require("./lib/blocks");
const gameSettings = require("./lib/game-settings");
const { createModeration, REPORT_REASONS } = require("./lib/moderation");
const netguard = require("./lib/netguard");
const { hostsIn } = netguard;
const { createGames, GameError } = require("./lib/games");
const { createMcpHandler } = require("./lib/mcp");
const { createMetrics } = require("./lib/metrics");
const { createOAuth, OAuthError } = require("./lib/oauth");
const { createMailer, createSender } = require("./lib/mail");
const { createAccount } = require("./lib/account");
const { createLegal, legalInfo, ORDER: LEGAL_ORDER } = require("./lib/legal");
const { createComms, slugify } = require("./lib/comms");
const blog = require("./lib/blog");
const { createJams } = require("./lib/jams");
const { createAnnouncements } = require("./lib/announcements");
const auditLog = require("./lib/audit");
const markdown = require("./lib/markdown");
const bundle = require("./lib/bundle");
const { parseTrustProxy, createClientInfo, APP_SECURITY_HEADERS } = require("./lib/net");
const { ADDRESS_MIN, ADDRESS_MAX } = require("./lib/address");
const { createCommunity, CommunityError, cleanMultiline } = require("./lib/community");
const { createPerks } = require("./lib/perks");
const { createCovers } = require("./lib/cover");
const { createMedia } = require("./lib/media");
const { createAvatars } = require("./lib/avatar");
const { createInbox, InboxError } = require("./lib/inbox");
const onboarding = require("./lib/onboarding");
const beta = require("./lib/beta"); // Beta-Modus: Pro und sichtbare Grenzen ausgeklammert (BETA_MODE=0 schaltet ab)
const BETA = beta.on();
const { createBackups, backupConfig, applyStagedRestore, writePidFile } = require("./lib/backup");
const { createCleanup } = require("./lib/cleanup");
const { loggerFromEnv } = require("./lib/logger");
const { checkEnv } = require("./lib/config");
const { createLifecycle } = require("./lib/lifecycle");
const { createErrorLog } = require("./lib/errorlog");
const { createFeedback } = require("./lib/feedback");
const { createBilling, BillingError } = require("./lib/billing");
const { PLANS, priceText, COMMUNITY, BOOST, limitsFor, SERVER: SERVER_LIMITS, DEFAULT_PLAN, gameLimits: gameSizeLimits, largestGame } = require("./lib/limits");

// Strukturierte Logs (lib/logger.js): online JSON-Zeilen, lokal lesbarer Text
const log = loggerFromEnv(process.env);
// Fehlerübersicht (lib/errorlog.js): log.error/log.fatal landen zusätzlich in Admin > Overview
const errorLog = createErrorLog();
errorLog.wrap(log);

// Startprüfung aller Einstellungen (lib/config.js): Fehler halten den Start an, Warnungen stehen im Log
{
  const dataDir = process.env.DATA_DIR || path.join(__dirname, "data");
  const { errors, warnings } = checkEnv(process.env, { dataDir });
  for (const w of warnings) log.warn(`Hinweis: ${w}`);
  if (errors.length) {
    for (const e of errors) log.error(`Einstellung fehlt oder ist ungültig: ${e}`);
    log.fatal(`Start abgebrochen: ${errors.length} Einstellung(en) prüfen (siehe oben, Liste im README unter "Einstellungen").`);
    process.exit(1);
  }
}

const CONFIG = {
  port: Number(process.env.PORT) || 8080,
  siteName: process.env.SITE_NAME || "Hostjam", // Name seit 2026-12-12 (vorher Arbeitsname Lobbly)
  dataDir: process.env.DATA_DIR || path.join(__dirname, "data"),
  baseUrl: (process.env.BASE_URL || "").replace(/\/$/, ""), // lokal leer: aus dem Host-Header ableiten; in Produktion Pflicht
  // Später zwei Domains: App/Login/Admin (https://hostjam.io) und Spiele (https://<spiel>.hostjam.gg).
  // Leer lassen = alles auf einem Host (lokal). Ist GAMES_ORIGIN gesetzt, liefert dieser Host nur noch Spiele aus.
  appOrigin: (process.env.APP_ORIGIN || "").replace(/\/$/, ""),
  gamesOrigin: (process.env.GAMES_ORIGIN || "").replace(/\/$/, ""),
  // GAME_SUBDOMAINS=1 (nur mit GAMES_ORIGIN): jedes Spiel unter eigener Subdomain, <adresse>.<spiele-domain>.
  // Braucht Wildcard-DNS (*.<spiele-domain>) und ein Wildcard-Zertifikat. Aus = Pfade /g/<adresse>/ (z. B. Demo auf fly.dev).
  gameSubdomains: process.env.GAME_SUBDOMAINS === "1",
  adminEmails: (process.env.ADMIN_EMAILS || "").split(",").map(e => e.trim().toLowerCase()).filter(Boolean),
  killSwitch: process.env.KILL_SWITCH === "1", // Notschalter ohne Browser: KILL_SWITCH=1 node server.js
  // Wartungsmodus für die ganze Plattform (z. B. während einer Umstellung): Seiten zeigen "Back in a moment", API antwortet 503,
  // Spiele sind offline. Admins kommen weiter durch (Anmelden geht), /health bleibt erreichbar. MAINTENANCE_MESSAGE = eigener Text.
  maintenance: process.env.MAINTENANCE === "1",
  maintenanceMessage: String(process.env.MAINTENANCE_MESSAGE || "").trim().slice(0, 300),
  devMode: process.env.NODE_ENV !== "production",  // lokal: Login-Link direkt anzeigen, erster Account wird Admin
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY), // Proxy/CDN davor? Dann echte Client-IP aus dessen Header (lib/net.js)
  // Alle Grenzen (Spieler, Nachrichten, Upload, Speicher …) stehen in lib/limits.js, je Plan.
};

// In Produktion darf die eigene Adresse nie aus dem Host-Header der Anfrage kommen: sonst ließen sich
// Login-Links auf fremde Domains umbiegen (Account-Übernahme). Geprüft oben in checkEnv (BASE_URL Pflicht).
const PUBLIC_DIR = path.join(__dirname, "public");
// Adresse eines Spiels im Link: zufällige ID (8 Zeichen) oder Wunsch-Adresse (Pro, lib/address.js)
const GAME_ADDR_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
// Nur der aktuelle Link gilt: ID-Link und aktuelle Wunsch-Adresse. Frühere Wunsch-Adressen führen ins Leere
// (Jason 2026-12-12), bleiben aber für andere gesperrt (store.addressTaken), damit niemand einen alten Link kapert.
const findGame = (a) => { const f = GAME_ADDR_RE.test(a) && store.gameByAddress(a); return f && !f.moved ? f : null; };

// Eine mit scripts/restore.js vorbereitete Wiederherstellung wird hier übernommen, bevor die Datenbank öffnet
applyStagedRestore(CONFIG.dataDir, (s) => log.always(s));
const removePidFile = writePidFile(CONFIG.dataDir);
const store = createStore(CONFIG.dataDir, { onError: (err) => log.error("Datenbank: Schreiben fehlgeschlagen, versuche erneut", { err }) });
errorLog.attach(store);
const feedback = createFeedback({ store }); // Feedback/Support aus der Beta (Admin > Feedback)
const mailer = createMailer({ devMailer: createDevMailer(), siteName: CONFIG.siteName, devMode: CONFIG.devMode, log: (s) => log.warn(s) });
const oauth = createOAuth({ store, siteName: CONFIG.siteName });
const metrics = createMetrics({ store }); // Kennzahlen für Beta/Investoren (Admin > Overview)
const auth = createAuth({ store, mailer, secureCookies: !CONFIG.devMode, firstUserAdmin: CONFIG.devMode });
// Schnell-Anmeldung mit Google: aus, bis GOOGLE_CLIENT_ID und GOOGLE_CLIENT_SECRET gesetzt sind (docs/go-live.md)
const google = createGoogleLogin({ store, secureCookies: !CONFIG.devMode });
const GOOGLE_G = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;
const GOOGLE_BUTTON = google.enabled ? `<a class="btn big google-btn" id="googleBtn" href="/auth/google">${GOOGLE_G}<span>Continue with Google</span></a><div class="or-line"><span>or</span></div>` : "";
const client = createClientInfo(CONFIG.trustProxy);
const mod = createModeration({ store, log, killSwitchEnv: CONFIG.killSwitch || CONFIG.maintenance, onNotify: (...a) => onModNotify(...a) }); // onModNotify weiter unten (braucht comms)
// Fremde Server, die Spiele im Browser ansprechen (Meldungen der Browser, lib/netguard.js)
// Fehlerprotokoll pro Spiel (Edit-Seite, test_game) und Mehrspieler-Testansicht /test/<spiel>
const { createGameErrors } = require("./lib/game-errors");
const { checkApi } = require("./lib/api-check");
const gameErrors = createGameErrors({ store });
const testRunLib = require("./lib/testrun");
const testRuns = testRunLib.createTestRuns({ store });
const netLog = netguard.createNetLog({ store, ownHosts: () => OWN_HOSTS, blockedExtra: () => mod.settings().blockedHosts || [], notify: (...a) => mod.notify(...a) });
// Mails vom Admin (einzeln, Newsletter, Service-Hinweise) und Blog (lib/comms.js)
// Tägliche Sicherung von Datenbank und Spieldateien (lib/backup.js, BACKUP_* in der Umgebung)
const backups = createBackups({ dataDir: CONFIG.dataDir, config: backupConfig(process.env, CONFIG.dataDir), store, log, audit: (by, action, target, detail) => mod.audit(by === "schedule" ? "system" : by, action, target, detail) });
backups.start();
// ---------- Moderation per Mail: Admins alarmieren, Ersteller informieren (Einspruch: Dashboard) ----------
// Admins (ADMIN_EMAILS) bekommen Meldungen, automatische Offline-Nahmen, angehaltene Uploads und Einsprüche als Mail,
// höchstens 10 pro Stunde und Admin (der Rest steht in Admin > Overview > Notifications). Abschaltbar unter Rules.
const mailBase = () => CONFIG.appOrigin || CONFIG.baseUrl || `http://localhost:${CONFIG.port}`;
const ADMIN_MAIL_KINDS = { reports: "Game reported", net: "Game contacted a blocked server", "auto-hide": "Game taken offline", scan: "Upload waits for approval", appeal: "New appeal", feedback: "New feedback" };
function onModNotify(kind, text, ref = {}) {
  const game = ref.gameId && store.gameById(ref.gameId);
  if (kind === "auto-hide" && game) tellOwner(game, "offline");
  if (!ADMIN_MAIL_KINDS[kind] || !mod.settings().emailAdmins) return;
  const base = mailBase();
  for (const email of CONFIG.adminEmails) {
    const admin = store.userByEmail(email);
    if (!admin || !allow("adminmail:" + email, 10, 3600 * 1000)) continue;
    comms.sendSystem(admin, { subject: `${ADMIN_MAIL_KINDS[kind]}: ${game ? game.title : CONFIG.siteName}`,
      body: `${text}\n\n[Open the admin area](${base}/admin#${kind === "feedback" ? "feedback" : kind === "reports" ? "reports" : "games"})\n\nYou get these emails because you are an admin. Turn them off under Admin > Overview > Rules.` }, base, "admin-alert").catch(() => {});
  }
}
// Ersteller per Mail informieren: offline genommen (Meldungen), gesperrt, wieder online, Einspruch entschieden
function tellOwner(game, what, note = "") {
  const owner = store.userById(game.ownerId);
  if (!owner || owner.blocked) return;
  const base = mailBase(), dash = `${base}/dashboard`;
  const why = note ? `\n\nReason from our team: ${note}` : "";
  const T = {
    offline: [`“${game.title}” is offline for now`, `Your game “${game.title}” got several reports and is offline until a person from our team has looked at it. Most checks are done within a day.\n\nIf you think this is a mistake, you can appeal in your [dashboard](${dash}).`],
    blocked: [`“${game.title}” was removed`, `Our team removed your game “${game.title}” because it breaks our [guidelines](${base}/legal/guidelines).${why}\n\nIf you think this is a mistake, you can appeal once in your [dashboard](${dash}). A person reads every appeal.`],
    approved: [`“${game.title}” is online again`, `Good news: our team checked your game “${game.title}” and it is online again.${why}`],
    "appeal-accepted": [`Your appeal for “${game.title}” was accepted`, `We looked at your appeal again. “${game.title}” is online again.${why}`],
    "appeal-rejected": [`Your appeal for “${game.title}” was declined`, `We looked at your appeal and the decision stays: “${game.title}” stays offline.${why}\n\nYou can upload a changed version that follows the [guidelines](${base}/legal/guidelines).`],
  }[what];
  if (T) comms.sendSystem(owner, { subject: T[0], body: T[1] }, base, "moderation").catch(() => {});
  try { inbox.moderation(game, what); } catch (e) { log("inbox: " + e.message); } // dazu in die Glocke (lib/inbox.js)
}
const jams = createJams({ store, audit: mod.audit, slugify, tagMaxChars: COMMUNITY.tagMaxChars }); // Game Jams über Tags (lib/jams.js)
const announcements = createAnnouncements({ store, audit: mod.audit }); // Ankündigungs-Banner unter der Navigation (lib/announcements.js)
const blogMedia = blog.createBlogMedia({ dataDir: CONFIG.dataDir });
const comms = createComms({ store, sender: createSender({ siteName: CONFIG.siteName, log: (s) => log.always(s) }), siteName: CONFIG.siteName, audit: mod.audit, log });
const legal = createLegal({ siteName: CONFIG.siteName, gamesOrigin: CONFIG.gamesOrigin, info: legalInfo(process.env) });
if (process.env.NODE_ENV === "production") {
  const open = legal.openTodos();
  if (Object.keys(open).length) log.warn(`Hinweis: Rechtsseiten enthalten noch Platzhalter (${Object.entries(open).map(([k, n]) => `${k} ${n}`).join(", ")}), sie zeigen "Draft". Angaben per LEGAL_* setzen (README, docs/go-live.md) und Texte vor dem Start prüfen lassen.`);
}
const account = createAccount({ store, auth, oauth, mod, relay: { closeGame: (id) => relay.closeGame(id) }, siteName: CONFIG.siteName, extraExport: (u) => inbox.exportFor(u) }); // relay entsteht weiter unten
// Pro-Abo über Stripe (lib/billing.js); ohne BILLING=1 und Schlüssel ist Kaufen aus
const billing = createBilling({ store, audit: mod.audit, log });
setInterval(() => store.sweep(), 10 * 60 * 1000).unref();
const cleanup = createCleanup({ store, dataDir: CONFIG.dataDir });

// ---------- kleine Helfer ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".ts": "text/plain; charset=utf-8" };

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
async function readJson(req, limit = 64 * 1024) {
  try { return JSON.parse((await readBody(req, limit)).toString("utf8") || "{}"); } catch { return {}; }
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
// Kommt die Anfrage aus einem Spiel? Spiele laufen in der Sandbox (Browser schickt Origin "null") oder später mit eigenem
// Origin auf der Spiele-Domain (<adresse>.hostjam.gg).
function fromGame(req) {
  const o = String(req.headers.origin || "");
  if (o === "null") return true;
  if (!GAMES_HOST || !o) return false;
  const h = hostOf(o);
  return !!h && (h === GAMES_HOST || h.endsWith("." + GAMES_HOST));
}
// Eigene Domains (zählen nicht als "fremde Server" eines Spiels)
const OWN_HOSTS = [hostOf(CONFIG.appOrigin), hostOf(CONFIG.gamesOrigin), hostOf(CONFIG.baseUrl), "localhost", "127.0.0.1"].filter(Boolean);
const SUBDOMAINS = !!(GAMES_HOST && CONFIG.gameSubdomains);
// Öffentlicher Link eines Spiels (Wunsch-Adresse, sonst ID); rest = Pfad im Spiel samt Query
// Private Spiele: der geheime Schlüssel steht im Pfad (/g/<adresse>/~<schlüssel>/), so tragen auch relative Pfade
// zu Bildern und Skripten ihn mit, ganz ohne Cookies (die Sandbox-Spiele ohnehin nicht bekommen).
const keyPath = (g) => (g.visibility === "private" && g.accessKey ? `/~${g.accessKey}` : "");
function keyOk(g, key) {
  if (!g.accessKey || typeof key !== "string" || key.length !== g.accessKey.length) return false;
  return crypto.timingSafeEqual(Buffer.from(key), Buffer.from(g.accessKey));
}
// Darf diese Anfrage (Spieldatei, Relay, Bestenliste) auf das Spiel zugreifen? Öffentlich/Link: ja; privat: nur mit Schlüssel.
const accessOk = (g, key) => g.visibility !== "private" || keyOk(g, key);
function gameUrl(g, req, rest) {
  if (rest === undefined) rest = keyPath(g) + "/";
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

// Nach dem Login zurück zur Seite, von der man kam (nur eigene Seiten, z. B. /publish)
const safeNext = (n) => (typeof n === "string" && (/^\/[a-z0-9-]*(#[a-z0-9-]{1,30})?$/.test(n) || /^\/dashboard\?welcome(=[a-z]+)?$/.test(n) || /^\/connect\?req=[A-Za-z0-9_-]{10,64}$/.test(n) || /^\/(games\/[a-z0-9-]{1,30}|u\/[A-Za-z0-9_]{1,20})(#comments)?$/.test(n)
  || /^\/(blog|jams|legal)\/[a-z0-9-]{1,80}$/.test(n) || /^\/games\/[a-z0-9-]{1,30}\/edit$/.test(n)) ? n : null); // Rückweg nach dem Anmelden (keine Sackgassen)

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
// Schlüssel für die Spiel-Tokens der Bestenliste: LB_SECRET oder einmal erzeugt im Datenordner (bleibt über Neustarts gültig)
function lbSecret() {
  if (process.env.LB_SECRET) return process.env.LB_SECRET;
  const f = path.join(CONFIG.dataDir, "lb-secret");
  try { return fs.readFileSync(f, "utf8").trim(); } catch {}
  const s = require("crypto").randomBytes(32).toString("hex");
  try { fs.mkdirSync(CONFIG.dataDir, { recursive: true }); fs.writeFileSync(f, s, { mode: 0o600 }); } catch {}
  return s;
}
// Punkte-Regeln: Server zählt Punkte aus Ereignissen des Spiels (lib/scoring.js, Game setting lbPoints)
const scoring = createScoring({ rulesFor: (gameId) => { const g = store.gameById(gameId); return g ? gameSettings.leaderboardRules(settingsOfGame(g)).points : null; } });
const leaderboards = createLeaderboards({
  store, limitsFor: gameLimits, secret: lbSecret(), scoring,
  // Game settings: Wertung, automatischer Neustart, erlaubter Bereich (lib/game-settings.js)
  rulesFor: (gameId) => { const g = store.gameById(gameId); return g ? gameSettings.leaderboardRules(settingsOfGame(g)) : {}; },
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
  // genutzte Bausteine und fremde Server (für Admin und Spielseite) bei jedem Upload neu erkennen
  checkUpload: (draft, files) => ({ ...mod.checkUpload(draft, files), blocks: detectBlocks(files), codeSettings: gameSettings.fromCode(files), codeUse: gameSettings.codeUse(files), codeHosts: hostsIn(files, OWN_HOSTS) }),
  afterSave: (g) => { if (mod.offlineReason(g)) relay.closeGame(g.id); covers.afterUpload(g); },
  tagsChanged: (g, tags, vis) => jams.tagsChanged(g, tags, vis),
});

// Spielseiten: Profile, Likes, Kommentare (lib/community.js) und Titelbilder (lib/cover.js)
const avatars = createAvatars({ store, dataDir: CONFIG.dataDir });
const community = createCommunity({
  store, avatarUrl: avatars.url, isAdmin, allow, siteName: CONFIG.siteName, log,
  ownHosts: [hostOf(CONFIG.appOrigin), hostOf(CONFIG.gamesOrigin), hostOf(CONFIG.baseUrl)].map(h => h && h.replace(/:\d+$/, "").replace(/^www\./, "")),
  blockedWords: () => mod.settings().blockedWords || [],
  notify: (kind, text, ref) => mod.notify(kind, text, ref),
});
// Benachrichtigungen für alle (Glocke) und Folgen (lib/inbox.js). Offizieller Account: user.official (Admin > Official)
const inbox = createInbox({ store, publicUser: community.publicUser, gameVisible: (g, u) => pageVisible(g, u) });
const officialUser = () => store.allUsers().find(u => u.official && !u.blocked) || null;
// Fehler der Glocke dürfen Upload, Kommentar oder Like nie scheitern lassen
const tellInbox = (fn) => { try { fn(); } catch (e) { log("inbox: " + e.message); } };
// Pro-Vorteile: Boost auf Discover, Statistik, PRO-Abzeichen (lib/perks.js)
const perks = createPerks({ store, limitsFor });
const covers = createCovers({ store, dataDir: CONFIG.dataDir, log, localUrl: (g) => `http://127.0.0.1:${CONFIG.port}/g/${g.id}${keyPath(g)}/` });
// Galerie der Spielseite (lib/media.js): Bilder und Videos, nur auf der Edit-Seite hochladbar
const media = createMedia({ store, dataDir: CONFIG.dataDir });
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
// Sitemap: öffentliche Seiten, Spielseiten öffentlicher Spiele, Profile mit Namen, Blog, Jams, Rechtsseiten
function sitemapEntries(req) {
  const base = appUrl(req), out = [];
  for (const pg of Object.values(seo.PAGES)) if (pg.index && pg.path) out.push({ loc: base + pg.path });
  const games = store.publicGames().filter((g) => pageVisible(g, null)), owners = new Map();
  for (const g of games) {
    out.push({ loc: pageUrl(g, req), lastmod: g.updatedAt || g.createdAt });
    const pu = community.publicUser(store.userById(g.ownerId));
    if (pu && (!owners.has(pu.handle) || owners.get(pu.handle) < (g.updatedAt || 0))) owners.set(pu.handle, g.updatedAt || g.createdAt);
  }
  for (const [h, t] of owners) out.push({ loc: `${base}/u/${h}`, lastmod: t });
  const posts = comms.published();
  out.push({ loc: `${base}/blog` });
  for (const p of posts) out.push({ loc: `${base}/blog/${p.slug}`, lastmod: p.updatedAt || p.publishedAt });
  for (const [t, n] of blogTags(posts)) if (n >= 2) out.push({ loc: `${base}/blog/tag/${t}` }); // Tag-Seiten mit nur einem Artikel sind dünn (noindex)
  const js = jams.listPublic();
  if (js.length) out.push({ loc: `${base}/jams` });
  for (const j of js) out.push({ loc: `${base}/jams/${j.slug}` });
  for (const k of LEGAL_ORDER) out.push({ loc: `${base}/legal/${k}` });
  return out;
}
// VideoGame-Schema für die Spielseite
function seoGameLd(g, req, url, description, image) {
  const pu = community.publicUser(store.userById(g.ownerId));
  return seo.gameLd({ base: appUrl(req), site: CONFIG.siteName, url, title: g.title, description, image, author: pu && pu.handle, authorUrl: pu && `${appUrl(req)}/u/${pu.handle}`,
    multiplayer: typeOf(g) !== "singleplayer", created: g.createdAt, updated: g.updatedAt });
}
// Spiel kann gerade gespielt werden: existiert, kein Notschalter, nicht von der Moderation offline genommen
const reachable = (g) => !!g && !mod.settings().killSwitch && !mod.offlineReason(g);
const viewer = (req) => { const w = auth.identify(req); return w && w.via === "cookie" && !w.user.blocked ? w.user : null; };
// Jeder Upload und jede Änderung landet im Audit-Log (REST, Dashboard und Connector laufen alle hier durch)
{
  const publish = games.publish, update = games.update;
  games.publish = (user, ...args) => {
    const g = publish(user, ...args);
    mod.audit(user.email, "game-upload", g.id, `${g.title} · ${Math.round((g.bytes || 0) / 1024)} KB${g.status === "review" ? " · held for review" : ""}`, { userId: user.id, gameId: g.id });
    tellInbox(() => inbox.gamePublished(g)); // Follower des Erstellers, nur wenn öffentlich und online
    return g;
  };
  games.update = (user, id, o = {}) => {
    const cur = store.gameById(id), before = cur && { ...cur }; // Kopie: der Speicher ändert Objekte direkt
    const g = update(user, id, o);
    const refs = { userId: user.id, gameId: g.id };
    if ([o.html, o.files, o.zip, o.removeFiles].some(x => x !== undefined)) mod.audit(user.email, "game-update", g.id, `${g.title} · new version · ${Math.round((g.bytes || 0) / 1024)} KB`, refs);
    if (before && before.title !== g.title) mod.audit(user.email, "game-title", g.id, `${before.title} → ${g.title}`, refs);
    if (before && before.visibility !== g.visibility) mod.audit(user.email, "game-visibility", g.id, `${g.title} · ${g.visibility}`, refs);
    if (before && before.visibility !== "private" && g.visibility === "private") relay.closeGame(g.id); // ab jetzt nur noch mit geheimem Link
    if (before && (before.address || null) !== (g.address || null)) mod.audit(user.email, "game-address", g.id, `${g.title} · ${before.address || "random"} → ${g.address || "random"}`, refs);
    // Glocke: neue Version für Follower des Spiels, erstmals öffentlich für Follower des Erstellers
    if ([o.html, o.files, o.zip, o.removeFiles, o.edits].some(x => x !== undefined)) tellInbox(() => inbox.gameUpdated(g));
    else if (before && before.visibility !== "public" && g.visibility === "public") tellInbox(() => inbox.gamePublished(g));
    return g;
  };
}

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

// "Make your own": Knopf im Spiel und auf der Spielseite, der Spieler zu einem eigenen Spiel führt.
// Ausblenden ist ein Pro-Vorteil; fällt Pro weg, erscheint er wieder.
// Hostjam-Banner im Spiel (Jason 2026-12-12): Pro kann ihn pro Spiel ausblenden. Dann fehlen "Hosted with", "Make your own"
// und "Like"; "Report" (und Einladen/Verbindungsstatus) bleibt immer. Ältere Spiele haben noch hideMakeYourOwn (gleiche Bedeutung).
const bannerOff = (g) => !!(g && (g.hideBanner || g.hideMakeYourOwn));
function showBanner(g) { return !(bannerOff(g) && perks.perksOf(store.userById(g.ownerId)).hideBanner); }
const showMakeOwn = showBanner;
function makeUrl(g, req) { return `${appUrl(req)}/make?game=${g.id}`; }

// Spiel-Einstellungen (lib/game-settings.js): Vorlage aus dem Spieltyp + im Dashboard Gespeichertes, gekappt auf den Plan
const settingsOfGame = (g) => gameSettings.effectiveSettings({ ...g, codeUse: codeUseOf(g) }, blocksOf(g), gameLimits(g.id));
// Liest der Code die Einstellungen (Teams, Rundenzeit, Start/Sperre)? Beim Upload geprüft, ältere Spiele einmal nachträglich
function codeUseOf(g) {
  if (g.codeUse && g.codeUse.v === gameSettings.CODE_USE_VERSION) return g.codeUse;
  let use = { v: gameSettings.CODE_USE_VERSION, ignores: {} };
  try { use = gameSettings.codeUse(store.readGameFiles(g.id)); } catch { /* Dateien fehlen: keine Hinweise */ }
  store.updateGame(g.id, { codeUse: use });
  return use;
}
// Bausteine, die der Server für ein Spiel bedient: aus dem Code plus per Game settings nachgerüstete (Chat)
const activeBlocks = (g, eff = settingsOfGame(g)) => {
  const b = blocksOf(g);
  return eff.values.addChat && !b.includes("chat") && typeOf(g) === "multiplayer" ? [...b, "chat"] : b;
};
// Game settings speichern (Dashboard und Connector). wanted: alle gespeicherten Werte (Dashboard) bzw. nur Änderungen (merge,
// Connector: "max. 6 Spieler" lässt den Rest stehen). null = zurück zur Vorlage. Pro-Werte nur mit Pro, sonst GameError 403.
function saveSettings(user, game, wanted, { merge = false, source = "dashboard" } = {}) {
  const l = limitsFor(user.plan), cap = l.relay.maxPlayersPerRoom;
  if (wanted !== null && (typeof wanted !== "object" || Array.isArray(wanted))) throw new GameError(400, "Settings must be an object.");
  if (wanted && wanted.players && Number(wanted.players.max) > cap) throw new GameError(403, beta.proOnly(`More than ${cap} players per lobby`, { beta: BETA }));
  if (wanted && wanted.reconnect === 300 && l.plan !== "pro") throw new GameError(403, beta.proOnly("Keeping a spot for 5 minutes", { beta: BETA }));
  if (wanted && ["daily", "weekly", "monthly"].includes(wanted.lbReset) && !l.leaderboard.autoReset) throw new GameError(403, beta.proOnly("Starting the leaderboard fresh every day, week or month", { beta: BETA }));
  if (wanted && Number(wanted.teamCount) > l.party.maxTeams) throw new GameError(403, beta.proOnly(`More than ${l.party.maxTeams} teams`, { beta: BETA }));
  if (wanted && Number(wanted.watchers) > l.party.maxSpectatorsPerRoom) throw new GameError(403, beta.proOnly(`More than ${l.party.maxSpectatorsPerRoom} watchers per lobby`, { beta: BETA }));
  if (wanted && Number(wanted.screens) > l.party.maxScreensPerRoom) throw new GameError(403, beta.proOnly(`More than ${l.party.maxScreensPerRoom} screens per lobby`, { beta: BETA }));
  // Nur Einstellungen für das, was das Spiel nutzt: Singleplayer nur Bestenliste, ohne Bestenliste keine lb*-Werte
  const blocks = blocksOf(game), multi = typeOf(game) === "multiplayer", lb = blocks.includes("leaderboard");
  if (wanted !== null && !multi && !lb) throw new GameError(409, "This singleplayer game has no settings yet. Add multiplayer or a leaderboard first.");
  if (wanted && merge) wanted = { ...(gameSettings.savedOf(game) || {}), ...wanted };
  let clean = wanted === null ? null : gameSettings.sanitizeSettings(wanted, cap);
  if (clean) clean = Object.fromEntries(Object.entries(clean).filter(([k]) => (k.startsWith("lb") ? lb : multi)));
  if (clean && !Object.keys(clean).length) clean = null;
  if (wanted !== null && !clean && Object.keys(wanted).length && !gameSettings.sanitizeSettings(wanted, cap)) throw new GameError(400, "These settings aren't valid.");
  const before = settingsOfGame(game).values;
  store.updateGame(game.id, { settings: clean, ui: null });
  const saved = store.gameById(game.id);
  metrics.settingsChanged(user, before, settingsOfGame(saved).values, { source, reset: wanted === null }); // Beta-Kennzahlen: was Ersteller ändern
  return saved;
}

// Für die fertigen Ansichten des SDK (Lobby, Chat, Bestenliste), nur die, die das Spiel nutzt
const viewUi = (g, eff = settingsOfGame(g)) => uiForBlocks(gameSettings.toUi(eff.values), activeBlocks(g, eff));

function gameView(g, req) {
  const blocks = blocksOf(g);
  return {
    id: g.id, title: g.title, description: g.description, visibility: g.visibility, tags: g.tags || [],
    url: gameUrl(g, req), address: g.address || null, oldAddresses: g.oldAddresses || [], idUrl: gameUrl({ id: g.id, visibility: g.visibility, accessKey: g.accessKey }, req), views: g.views, bytes: g.bytes, fileCount: (g.files || []).length,
    createdAt: g.createdAt, updatedAt: g.updatedAt,
    live: relay.gameStats(g.id),
    leaderboards: store.leaderboardNames(g.id).length,
    blocks, type: kindOf(g).type, typeReason: kindOf(g).reason, limits: limitsOfGame(g), settings: settingsOfGame(g),
    page: pageUrl(g, req), cover: coverUrl(g), coverSource: g.cover ? g.cover.source : null, media: media.view(g), mediaLimits: { max: COMMUNITY.mediaMax, imageMaxBytes: COMMUNITY.mediaImageMaxBytes, videoMaxBytes: COMMUNITY.mediaVideoMaxBytes }, descriptionCustom: !!g.descriptionCustom,
    commentsOff: !!g.commentsOff, hideBanner: bannerOff(g), banner: showBanner(g), makeOwn: showMakeOwn(g), likes: Object.keys(store.likesOf(g.id)).length,
    comments: store.commentsForGame(g.id).filter(c => c.status === "visible").length,
    status: g.status || "active", statusBy: g.statusBy || null,
    ...(g.status && g.status !== "active" ? { moderation: { by: g.statusBy === "scan" ? "scan" : g.statusBy === "reports" ? "reports" : "team", note: g.statusNote || "", at: g.statusAt || null,
      appeal: g.appeal && g.appeal.statusAt === g.statusAt ? { status: g.appeal.status, at: g.appeal.at, text: g.appeal.text, answer: g.appeal.answer || "" } : null,
      canAppeal: !(g.appeal && g.appeal.statusAt === g.statusAt) } } : {}),
    jams: jams.ofGame(g).map(j => ({ slug: j.slug, title: j.title, tag: j.tag })),
    boosted: !!(g.boostedUntil && g.boostedUntil > Date.now()), boostedUntil: g.boostedUntil > Date.now() ? g.boostedUntil : null, pro: !BETA && perks.isPro(store.userById(g.ownerId)),
    ...(g.warnings && g.warnings.length ? { warnings: g.warnings } : {}),
  };
}

// Fremde Server eines Spiels für die öffentliche Spielseite: nur was im Code steht. Die Meldungen der Browser (netHosts)
// sieht nur der Admin, denn die kann jeder fälschen (sonst ließen sich beliebige Namen auf fremde Spielseiten schreiben).
const externalHosts = (g) => (g.codeHosts || []).slice(0, 50);
// Alles für die Spielseite /games/<adresse>: öffentlich, ohne E-Mail des Erstellers
const BLOCK_LABELS = { lobby: "Lobby", chat: "Chat", leaderboard: "Leaderboard", state: "Shared game state", host: "Host controls", moderation: "Kick & mute",
  screen: "Screen + phones", timer: "Timers", secret: "Secret player info", submit: "Submissions & votes", spectate: "Spectators", teams: "Teams", turns: "Turn order" };
function gamePage(g, req, me) {
  const v = gameView(g, req), owner = store.userById(g.ownerId);
  const mine = !!me && me.id === g.ownerId;
  return {
    id: v.id, title: v.title, description: v.description || "", tags: v.tags, visibility: v.visibility, url: v.url, page: v.page, cover: v.cover, media: v.media, type: v.type, typeReason: v.typeReason, status: v.status,
    uses: v.blocks.map(b => BLOCK_LABELS[b] || b), jams: v.jams, external: externalHosts(g), views: v.views, live: v.live, createdAt: v.createdAt, updatedAt: v.updatedAt,
    by: owner && owner.handle && !owner.blocked ? owner.handle : null, byAvatar: avatars.url(owner), pro: v.pro, ...(owner && owner.official && owner.handle && !owner.blocked ? { official: true } : {}),
    following: inbox.isFollowing(me, { gameId: g.id }), followers: inbox.followerCount({ gameId: g.id }),
    ...community.likeInfo(g.id, me), comments: v.comments, commentsOff: v.commentsOff, ...(v.makeOwn ? { make: makeUrl(g, req) } : {}),
    // newcomer: angemeldet, aber noch kein eigenes Spiel. Nur dann (oder abgemeldet) zeigt die Spielseite den Hinweis
    // "You made a game? We put it online." (Jason 2026-12-19)
    viewer: me ? { signedIn: true, handle: me.handle || null, mine, admin: isAdmin(me), canComment: !v.commentsOff || mine || isAdmin(me), newcomer: store.gamesByOwner(me.id).length === 0 } : { signedIn: false, newcomer: true },
    ...(mine || (me && isAdmin(me)) ? { notice: g.visibility === "private" ? "private" : g.visibility !== "public" ? "unlisted" : (mod.offlineReason(g) || null) } : {}),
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
    perks: l.perks, boostNextAt: user.lastBoostAt && user.lastBoostAt + BOOST.cooldownMs > Date.now() ? user.lastBoostAt + BOOST.cooldownMs : null, boostHours: BOOST.durationMs / 3600000, boostActive: (() => { const a = perks.activeBoost(user); return a ? { id: a.id, title: a.title, until: a.boostedUntil } : null; })(),
    customAddress: h.customAddress || isAdmin(user), privateGames: !!h.privateGames || isAdmin(user), addressPattern: { min: ADDRESS_MIN, max: ADDRESS_MAX }, addressBase: addressBase(),
    plans: planOverview(), prices: PRICE_TEXT, billing: { enabled: billing.enabled } };
}

// Admin sieht sich gerade als Test-Nutzer um? Dann zeigt jede Seite ein Banner mit "Back to admin".
function viewAsOf(req, user) {
  if (!user.test) return null;
  const parked = auth.parkedAdmin(req);
  return parked && isAdmin(parked.user) ? { admin: parked.user.email } : null;
}

// Stand des Onboardings. Der Namens-Schritt erscheint erst, wenn es Profile gibt (lib/community.js, PUT /api/profile).
const WELCOME = "/dashboard?welcome"; // neuer Account: Dashboard mit Onboarding-Overlay
const PROFILES = fs.existsSync(path.join(__dirname, "lib", "community.js"));
function onboardingOf(user) {
  return onboarding.status(user, { profiles: PROFILES, beta: BETA, hasName: !!user.handle,
    aiConnected: oauth.grantsFor(user.id).length > 0 || !!user.apiKeyHint, gameCount: store.gamesByOwner(user.id).length });
}

// Preise nur aus lib/limits.js: im HTML als {{PRO_PRICE}} ($9/month or $79/year), {{PRO_PRICE_MONTHLY}}, {{PRO_PRICE_YEARLY}}
const PRICE_TEXT = priceText();
const PRICE_VARS = BETA ? { BOTH: "", MONTHLY: "", YEARLY: "" } : { BOTH: PRICE_TEXT.both, MONTHLY: PRICE_TEXT.monthly, YEARLY: PRICE_TEXT.yearly }; // Beta: kein Preis im HTML
// FAQ der Startseite (lib/faq.js): Akkordeon + FAQPage-JSON-LD, einmal beim Start gerendert
const seo = require("./lib/seo");
const FAQ = require("./lib/faq").render({ site: CONFIG.siteName, price: PRICE_TEXT.both, beta: BETA });
// Free und Pro nebeneinander (Planvergleich im Dashboard); Werte nur aus lib/limits.js
function planOverview() {
  const out = {};
  for (const name of Object.keys(PLANS)) {
    const l = PLANS[name];
    out[name] = { maxGames: l.hosting.maxGamesPerUser, maxAccountBytes: l.hosting.maxAccountBytes, maxGameBytes: l.hosting.maxGameBytes,
      maxFileBytes: l.hosting.maxFileBytes, maxFiles: l.hosting.maxFiles, spMaxGameBytes: l.hosting.singleplayer.maxGameBytes, maxRoomsPerGame: l.relay.maxRoomsPerGame,
      maxPlayersPerRoom: l.relay.maxPlayersPerRoom, msgsPerSecond: l.relay.msgsPerSecond, stateBytes: l.state.maxBytes,
      leaderboards: l.leaderboard.maxBoards, leaderboardEntries: l.leaderboard.maxEntries, customAddress: !!l.hosting.customAddress, privateGames: !!l.hosting.privateGames,
      maxMessageBytes: l.relay.maxMessageBytes, maxPresenceBytes: l.relay.maxPresenceBytes, roomMsgsPerSecond: l.relay.roomMsgsPerSecond, idleCloseMin: l.relay.idleCloseMs / 60000,
      chatChars: l.chat.maxChars, chatPerSecond: l.chat.perSecond, chatHistory: l.chat.historySize, nameChars: l.names.maxChars, lbSubmitsPerMin: l.leaderboard.submitsPerMin,
      maxScreensPerRoom: l.party.maxScreensPerRoom, maxSpectatorsPerRoom: l.party.maxSpectatorsPerRoom, secretBytes: l.party.secretBytes, submitKeys: l.party.submitKeys, submitBytes: l.party.submitBytes, ...l.perks };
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
    if (!b || (b.files === undefined && b.html === undefined && !(Array.isArray(b.edits) && b.edits.length))) throw new GameError(400, "Send { files: [{ path, content, encoding }] }, { html } or (to change an existing game) { edits: [{ file, find, replace }] }.");
    return { files: b.files, html: b.html, removeFiles: b.removeFiles, edits: b.edits, title: b.title, visibility: b.visibility, address: b.address };
  }
  return { html: body.toString("utf8") };
}

// SDK und Artifact-Adapter in jedes hochgeladene Spiel einsetzen
function injectRuntime(html, gameId, req) {
  const g = store.gameById(gameId);
  // ui + settings: Spiel-Einstellungen aus dem Dashboard (gelten sofort, ohne neuen Upload); ui für die fertigen Ansichten
  const eff = g && settingsOfGame(g), ui = g && viewUi(g, eff);
  const site = { name: CONFIG.siteName, app: appUrl(req), report: `${appUrl(req)}/report?game=${gameId}`, ...(g && g.visibility === "public" && showBanner(g) ? { page: pageUrl(g, req) } : {}), ...(g && showMakeOwn(g) ? { make: makeUrl(g, req) } : {}), ...(g && !showBanner(g) ? { banner: false } : {}), ...(ui ? { ui } : {}), ...(g && typeOf(g) === "multiplayer" ? { settings: gameSettings.forGame(eff) } : {}) };
  const key = g && g.visibility === "private" && g.accessKey ? `window.MULTIPLAYER_KEY=${JSON.stringify(g.accessKey)};` : "";
  // Spiel-Token der Bestenliste: Startzeit = Laden der Seite (lib/leaderboard.js, Schutz gegen erfundene Punkte)
  const run = g && blocksOf(g).includes("leaderboard") ? `window.MULTIPLAYER_RUN=${JSON.stringify(leaderboards.run(g.id))};` : "";
  // Ohne Viewport-Zeile zeigen Handys die Seite als winzige Desktop-Seite (980 px breit): dann setzen wir sie ein.
  // viewport-fit=cover: Spiel nutzt den ganzen Bildschirm, die fertigen Bausteine halten per env(safe-area-inset-*) Abstand zu Notch und Wischleiste.
  const viewport = /<meta[^>]+name\s*=\s*["']?viewport/i.test(html) ? "" : `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`;
  const tags = viewport + `<script>window.MULTIPLAYER_GAME=${JSON.stringify(gameId)};${key}${run}window.HOST_INFO=${JSON.stringify(site).replace(/</g, "\\u003c")};</script>` +
    `<script src="/qr.js"></script><script src="/multiplayer.js"></script><script src="/host.js"></script>`;
  // <head> oder <head …>, aber nicht <header>
  if (/<head(\s[^>]*)?>/i.test(html)) return html.replace(/<head(\s[^>]*)?>/i, (m) => m + tags);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + "<head>" + tags + "</head>");
  return tags + html;
}

// Fremdes HTML läuft ohne eigenen Origin (Sandbox): es kommt weder an Cookies noch an die Seiten der Plattform.
// Fremde Server per https/wss sind erlaubt (Jason 2026-12-13: KI-APIs, Firebase, eigene Backends). Welche Server ein
// Spiel wirklich anspricht, melden die Browser über die Report-Only-Richtlinie an /g/<id>/_net (lib/netguard.js).

// Seite, die statt eines Spiels erscheint (gesperrt, in Prüfung, Notschalter)
const OFFLINE_TEXT = {
  kill: [503, "Back in a moment", "Games are offline for maintenance right now. Please try again in a little while."],
  review: [503, "Being reviewed", "This game is offline for now while we take a look at it."],
  blocked: [410, "Not available", "This game was removed because it broke our rules."],
  "owner-blocked": [410, "Not available", "This game is no longer available."],
  private: [404, "This game is private", "Only people with the creator's secret link can play it. Ask them to send you the link."],
  missing: [404, "Game not found", "This game doesn't exist (anymore). Maybe the link has a typo?"],
};
const { esc } = require("./lib/html");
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

// ---------- Fehlerseiten der Plattform (404, 500, Wartung) im normalen Look mit Kopf und Fuß ----------
// Nur für Browser, die eine Seite wollen (GET + Accept: text/html). API, Skripte und Bilder bekommen weiter kurze Antworten.
const wantsHtml = (req) => (req.method === "GET" || req.method === "HEAD") && /text\/html/i.test(String(req.headers.accept || ""));
const ERROR_PAGES = {
  404: { title: "Page not found", face: "think", text: "Hmm, nothing lives here. Maybe the link has a typo, or the page moved on.", actions: [["/", "Go to the start page", true], ["/discover", "Discover games"]] },
  500: { title: "Something went wrong", face: "sad", text: "That's on us, not you. Please try again in a moment. If it keeps happening, let us know.", actions: [["", "Try again", true], ["/", "Go to the start page"]] },
  503: { title: "Back in a moment", face: "sleep", text: "We're tidying up behind the scenes. Try again in a few minutes. Your games and account are safe.", actions: [["", "Try again", true]] },
};
function sendErrorPage(req, res, status, { text, title } = {}) {
  const e = ERROR_PAGES[status] || ERROR_PAGES[500];
  const here = esc(String(req.url || "/").split("#")[0]);
  const btns = e.actions.map(([href, label, primary]) => `<a class="btn${primary ? " primary" : ""}" href="${href ? esc(href) : here}">${esc(label)}</a>`).join("");
  sendPage(req, res, { status, title: title || e.title, noindex: true, extraHead: status === 503 ? '<meta http-equiv="refresh" content="120">' : "",
    headers: { "cache-control": "no-store", ...(status === 503 ? { "retry-after": "120" } : {}) },
    body: `<div class="wrap narrow error-page"><img class="error-mascot" src="/img/mascot-${e.face}.svg" alt="" width="112" height="112"><h1>${esc(title || e.title)}</h1><p class="muted">${esc(text || e.text)}</p><div class="row error-actions">${btns}</div></div>` });
}

// Beta-Modus: <html data-beta="1">, damit Stylesheet und ui.js Pro-Stellen und Grenzen ausblenden (lib/beta.js)
// <!--pro-->…<!--/pro--> (Preise, Planvergleich, Pro-Hinweise) fällt in der Beta ganz aus dem HTML, nicht nur aus der Ansicht.
// <!--limits-->…<!--/limits--> (Zahlen zu Grenzen, z. B. auf /developers) fällt in der Beta ebenfalls weg; der Guide für die KI behält sie.
// Umgekehrt steht Beta-Inhalt als Kommentar <!--beta: … :beta--> im HTML: ohne Beta unsichtbar, in der Beta ausgepackt.
const betaAttr = (html) => BETA ? html.replace('<html lang="en">', '<html lang="en" data-beta="1">').replace(/<!--limits-->[\s\S]*?<!--\/limits-->/g, "").replace(/<!--pro-->[\s\S]*?<!--\/pro-->/g, "").replace(/<!--beta:([\s\S]*?):beta-->/g, "$1") : html;
// Gemeinsamer Kopf und Fuß aller Plattform-Seiten (eine Quelle, damit Navigation und Links überall gleich sind)
const PARTIALS = { header: fs.readFileSync(path.join(__dirname, "views", "header.html"), "utf8"), footer: fs.readFileSync(path.join(__dirname, "views", "footer.html"), "utf8") };

const FONT_PRELOAD = ["inter-latin-400-normal", "bricolage-grotesque-latin-700-normal"].map((f) => `<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`).join("");
const COMPRESSIBLE = new Set([".html", ".css", ".js", ".svg", ".json", ".md", ".txt", ".xml"]);
function serveStatic(req, res, rel, meta = null) {
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      if (wantsHtml(req)) return sendErrorPage(req, res, 404);
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" }); return res.end("Not found");
    }
    const ext = path.extname(file);
    // meta: { title, head } für Vorschauen beim Teilen (Titel und og:-Angaben schon im HTML, nicht erst per Skript)
    if (ext === ".html" && meta) data = data.toString("utf8").replace(/<title>[^<]*<\/title>/, () => `<title>${esc(meta.title)}</title>`).replace("</head>", () => (meta.head || "") + "</head>");
    // Suchmaschinen: Beschreibung, Canonical, noindex (lib/seo.js); Startseite zusätzlich WebSite/Organization-Schema
    const seoRel = "/" + path.relative(PUBLIC_DIR, file).split(path.sep).join("/");
    if (ext === ".html" && seo.PAGES[seoRel]) {
      const html = data.toString("utf8"), base = appUrl(req);
      // Schriften für Fließtext und Überschriften früh laden (weniger Layout-Springen, besseres LCP)
      let add = FONT_PRELOAD + seo.headFor(seoRel, { base, hasDescription: html.includes('name="description"'), hasCanonical: html.includes('rel="canonical"'), hasRobots: html.includes('name="robots"') });
      if (seoRel === "/index.html") add += seo.siteLd({ base, site: CONFIG.siteName, description: (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || "" });
      data = html.replace("</head>", () => add + "</head>");
    }
    if (ext === ".html") data = betaAttr(data.toString("utf8").replace("{{HEADER}}", () => PARTIALS.header).replace("{{FOOTER}}", () => PARTIALS.footer))
      .replaceAll("{{SITE_NAME_LC}}", CONFIG.siteName.toLowerCase()).replaceAll("{{SITE_NAME}}", CONFIG.siteName).replace(/\{\{PRO_PRICE(?:_([A-Z]+))?\}\}/g, (m, k) => PRICE_VARS[k || "BOTH"] || m)
      .replace("{{GOOGLE_LOGIN}}", () => GOOGLE_BUTTON).replace("{{FAQ}}", () => FAQ.html).replace("{{FAQ_JSONLD}}", () => FAQ.jsonld);
    // Schriften und Bilder ändern sich selten: einen Tag cachen; Text komprimieren, wenn der Browser es kann
    const cache = /^\/(fonts|img)\//.test(seoRel) ? "public, max-age=86400" : "no-cache";
    const headers = { "content-type": MIME[ext] || "application/octet-stream", "cache-control": cache, ...APP_SECURITY_HEADERS, ...(seo.noindex(seoRel) ? { "x-robots-tag": "noindex" } : {}) };
    if (COMPRESSIBLE.has(ext) && data.length > 1024) {
      headers.vary = "Accept-Encoding";
      if (/\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) { data = zlib.gzipSync(data); headers["content-encoding"] = "gzip"; }
    }
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : data);
  });
}

// ---------- Serverseitig gerenderte Seiten (Blog, Abmelden) mit gemeinsamem Kopf und Fuß ----------
function sendPage(req, res, { title, ogTitle = "", description = "", body, noindex = false, canonical = "", og = {}, status = 200, extraHead = "", headers = {} }) {
  const desc = description ? `<meta name="description" content="${esc(description)}">` : "";
  const ogTags = Object.entries({ "og:site_name": CONFIG.siteName, "og:title": ogTitle || title, ...(description ? { "og:description": description } : {}), ...og })
    .map(([k, v]) => `<meta ${k.startsWith("twitter:") ? "name" : "property"}="${esc(k)}" content="${esc(v)}">`).join("");
  const html = `<!doctype html><html lang="en"${BETA ? ' data-beta="1"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} – ${esc(CONFIG.siteName)}</title>${desc}${noindex ? '<meta name="robots" content="noindex">' : ""}${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ""}${ogTags}
<link rel="icon" href="/img/mark.svg"><link rel="stylesheet" href="/style.css">
<link rel="alternate" type="application/rss+xml" title="${esc(CONFIG.siteName)} blog" href="/blog/rss.xml">${extraHead}</head>
<body>${betaAttr(PARTIALS.header)}<main class="page" id="main">${body}</main>${betaAttr(PARTIALS.footer)}<script src="/ui.js"></script></body></html>`
    .replaceAll("{{SITE_NAME_LC}}", CONFIG.siteName.toLowerCase()).replaceAll("{{SITE_NAME}}", CONFIG.siteName).replace(/\{\{PRO_PRICE(?:_([A-Z]+))?\}\}/g, (m, k) => PRICE_VARS[k || "BOTH"] || m);
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", ...APP_SECURITY_HEADERS, ...headers });
  res.end(req.method === "HEAD" ? undefined : html);
}
const BLOG_CSS = `<style>
.blog-head{margin:28px 0 26px}.blog-head h1{margin:8px 0 6px}
.posts{display:grid;gap:16px;margin-bottom:48px}.post-card{display:grid;grid-template-columns:1fr;gap:0;text-decoration:none;padding:0;overflow:hidden}.post-card:hover{border-color:var(--line-strong);color:inherit}
.post-card .pc-text{padding:20px 24px}.post-card .pc-img{display:block;width:100%;aspect-ratio:2/1;object-fit:cover;background:var(--sunk);border-bottom:1px solid var(--line)}
@media (min-width:700px){.post-card.has-img{grid-template-columns:260px 1fr}.post-card.has-img .pc-img{align-self:center;margin-left:16px;border:1px solid var(--line);border-radius:var(--radius-sm)}}
.post-card h2{margin:4px 0 6px;font:700 var(--h3)/1.2 var(--display);letter-spacing:-.01em}.post-card p{margin:0;color:var(--muted)}.post-date{color:var(--faint);font-size:14px}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0;padding:0;list-style:none}.tags a,.tags span{display:inline-block;font-size:13px;padding:3px 10px;border-radius:999px;background:var(--signal-soft);color:var(--signal-deep);text-decoration:none}.tags a:hover{background:var(--signal);color:#fff}.tags a.on{background:var(--signal);color:#fff}
article.post{margin:28px auto 56px}article.post h1{font:700 var(--h1)/1.1 var(--display);letter-spacing:-.02em;margin:10px 0 10px}
article.post .cover{display:block;width:100%;height:auto;border-radius:12px;border:1px solid var(--line);margin:18px 0 8px}
article.post .body{font-size:17.5px;line-height:1.7}article.post .body h2{font:700 var(--h2)/1.25 var(--display);margin:36px 0 10px}article.post .body h3{font:700 var(--h3)/1.3 var(--display);margin:28px 0 8px}
article.post .body img{max-width:100%;height:auto;border-radius:var(--radius);border:1px solid var(--line)}article.post .body blockquote{margin:18px 0;padding:6px 18px;border-left:3px solid var(--signal);color:var(--muted)}
article.post .body pre{background:var(--sunk);padding:14px;border-radius:var(--radius-sm);overflow-x:auto}article.post .body code{font-family:var(--mono);font-size:.9em}
.post-foot{margin-top:40px;padding-top:20px;border-top:1px solid var(--line);display:flex;gap:12px;flex-wrap:wrap;align-items:center}
.related{margin-top:36px}.related h2{font:700 var(--h2)/1.2 var(--display);margin:0 0 12px}.related .posts{margin-bottom:0}
</style>`;
const fmtDate = (t) => new Date(t).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
const absUrl = (req, u) => (u && u.startsWith("/") ? appUrl(req) + u : u || "");
// Tags aller veröffentlichten Artikel mit Anzahl, häufigste zuerst
function blogTags(posts) {
  const m = new Map();
  for (const p of posts) for (const t of p.tags || []) m.set(t, (m.get(t) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
const tagChips = (tags, active = "") => tags && tags.length ? `<ul class="tags">${tags.map(t => `<li><a href="/blog/tag/${esc(t)}"${t === active ? ' class="on" aria-current="page"' : ""} rel="tag">#${esc(blog.tagLabel(t))}</a></li>`).join("")}</ul>` : "";
const postCard = (p, heading = "h2") => `<a class="card post-card${p.cover ? " has-img" : ""}" href="/blog/${esc(p.slug)}">${p.cover ? `<img class="pc-img" src="${esc(p.cover)}" alt="${esc(p.coverAlt || "")}" loading="lazy" decoding="async">` : ""}<div class="pc-text"><span class="post-date">${fmtDate(p.publishedAt)} · ${blog.readingMinutes(p.body)} min read</span><${heading}>${esc(p.title)}</${heading}><p>${esc(comms.postExcerpt(p))}</p>${(p.tags || []).length ? `<div class="tags">${p.tags.map(t => `<span>#${esc(blog.tagLabel(t))}</span>`).join("")}</div>` : ""}</div></a>`;
function sendBlogIndex(req, res, tag = "") {
  const all = comms.published();
  const posts = tag ? all.filter(p => (p.tags || []).includes(tag)) : all;
  if (tag && !posts.length) return sendPage(req, res, { status: 404, title: "Tag not found", noindex: true, body: `<div class="wrap narrow error-page"><img class="error-mascot" src="/img/mascot-sad.svg" alt="" width="112" height="112"><h1>No posts with this tag</h1><p class="muted">Maybe it was renamed.</p><div class="row error-actions"><a class="btn primary" href="/blog">All posts</a></div></div>` });
  const list = posts.length ? posts.map(p => postCard(p)).join("") : `<div class="card empty-state"><p class="muted">No posts yet. Check back soon.</p></div>`;
  const tags = blogTags(all).map(([t]) => t);
  const base = appUrl(req), url = tag ? `${base}/blog/tag/${tag}` : `${base}/blog`;
  const label = tag ? blog.tagLabel(tag) : "";
  const title = tag ? `Posts about ${label}` : "Blog";
  const description = tag ? `Blog posts about ${label} on ${CONFIG.siteName}: tips and ideas for making multiplayer browser games with AI.` : `News, updates and stories from ${CONFIG.siteName}. Tips for making multiplayer browser games with AI, game ideas and what's new.`;
  const ld = seo.jsonLd({ "@context": "https://schema.org", "@type": tag ? "CollectionPage" : "Blog", name: tag ? `${CONFIG.siteName} blog: ${label}` : `${CONFIG.siteName} blog`, url, description,
    blogPost: posts.slice(0, 20).map(p => ({ "@type": "BlogPosting", headline: p.title, url: `${base}/blog/${p.slug}`, datePublished: new Date(p.publishedAt).toISOString() })) });
  sendPage(req, res, { title, description, canonical: url, noindex: !!tag && posts.length < 2, extraHead: BLOG_CSS + ld, og: { "og:url": url },
    body: `<div class="wrap narrow"><div class="blog-head">${tag ? `<a class="post-date" href="/blog">← All posts</a>` : ""}<h1>${tag ? `#${esc(label)}` : "News and updates"}</h1><p class="muted">${tag ? `${posts.length} post${posts.length === 1 ? "" : "s"} about ${esc(label)}.` : `What's new on ${esc(CONFIG.siteName)}, tips for building games with AI, and games we love.`} <a href="/blog/rss.xml">RSS</a></p>${tagChips(tags, tag)}</div><div class="posts">${list}</div></div>` });
}
function sendPost(req, res, slug) {
  const p = store.postBySlug(slug);
  if (!p || p.status !== "published") return sendPage(req, res, { status: 404, title: "Post not found", noindex: true, body: `<div class="wrap narrow error-page"><img class="error-mascot" src="/img/mascot-sad.svg" alt="" width="112" height="112"><h1>Post not found</h1><p class="muted">This post doesn't exist (anymore).</p><div class="row error-actions"><a class="btn primary" href="/blog">Back to the blog</a></div></div>` });
  const base = appUrl(req), url = `${base}/blog/${p.slug}`;
  const cover = absUrl(req, p.cover), desc = comms.postExcerpt(p), tags = p.tags || [], mins = blog.readingMinutes(p.body);
  const ld = seo.postLd({ base, site: CONFIG.siteName, url, title: p.title, description: desc, image: cover, published: p.publishedAt, updated: p.updatedAt, tags: tags.map(blog.tagLabel), words: blog.words(p.body) })
    + seo.jsonLd({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "Blog", item: `${base}/blog` },
      ...(tags[0] ? [{ "@type": "ListItem", position: 2, name: blog.tagLabel(tags[0]), item: `${base}/blog/tag/${tags[0]}` }] : []),
      { "@type": "ListItem", position: tags[0] ? 3 : 2, name: p.title, item: url }] });
  const og = { "og:type": "article", "og:url": url, "article:published_time": new Date(p.publishedAt).toISOString(), ...(p.updatedAt ? { "article:modified_time": new Date(p.updatedAt).toISOString() } : {}),
    "twitter:card": cover ? "summary_large_image" : "summary", ...(cover ? { "og:image": cover, "twitter:image": cover, ...(p.coverAlt ? { "og:image:alt": p.coverAlt } : {}) } : {}) };
  const tagMeta = tags.map(t => `<meta property="article:tag" content="${esc(blog.tagLabel(t))}">`).join("");
  const rel = blog.related(p, comms.published());
  sendPage(req, res, { title: p.seoTitle || p.title, ogTitle: p.title, description: desc, canonical: url, extraHead: BLOG_CSS + tagMeta + ld, og,
    body: `<div class="wrap narrow"><article class="post"><a class="post-date" href="/blog">← Blog</a> <span class="post-date">· <time datetime="${new Date(p.publishedAt).toISOString()}">${fmtDate(p.publishedAt)}</time> · ${mins} min read</span><h1>${esc(p.title)}</h1>${tagChips(tags)}
${p.cover ? `<img class="cover" src="${esc(p.cover)}" alt="${esc(p.coverAlt || "")}" fetchpriority="high">` : ""}<div class="body">${markdown.render(p.body, { lazy: true })}</div>
<div class="post-foot"><span class="muted">Want updates by email?</span><a class="btn small" href="/account#email">Get the newsletter</a><a class="btn small ghost" href="/blog/rss.xml">RSS</a></div>
${rel.length ? `<nav class="related" aria-label="More posts"><h2>Keep reading</h2><div class="posts">${rel.map(r => postCard(r, "h3")).join("")}</div></nav>` : ""}</article></div>` });
}
function sendRss(req, res) {
  const base = appUrl(req);
  const x = (s) => esc(s);
  const items = comms.published().slice(0, 30).map(p => `<item><title>${x(p.title)}</title><link>${x(base)}/blog/${x(p.slug)}</link><guid>${x(base)}/blog/${x(p.slug)}</guid><pubDate>${new Date(p.publishedAt).toUTCString()}</pubDate>${(p.tags || []).map(t => `<category>${x(blog.tagLabel(t))}</category>`).join("")}<description>${x(comms.postExcerpt(p))}</description>${p.cover ? `<enclosure url="${x(absUrl(req, p.cover))}" type="${/\.png$/i.test(p.cover) ? "image/png" : /\.webp$/i.test(p.cover) ? "image/webp" : "image/jpeg"}" length="0"/>` : ""}</item>`).join("");
  res.writeHead(200, { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "no-cache" });
  res.end(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${x(CONFIG.siteName)} blog</title><link>${x(base)}/blog</link><description>News and updates from ${x(CONFIG.siteName)}</description>${items}</channel></rss>`);
}

// ---------- Game Jams: öffentliche Seiten /jams und /jams/<slug> ----------
const jamVisible = (g) => g.visibility === "public" && !mod.offlineReason(g) && !(store.userById(g.ownerId) || {}).blocked;
const adminJam = (j) => ({ ...j, phase: jams.phase(j), entries: jams.entries(j, jamVisible).length, joined: Object.keys(jams.entriesRaw(j)).length });
const JAM_CSS = `<style>
.jam-head{margin:28px 0 22px}.jam-head h1{margin:8px 0 8px}.jam-when{display:flex;gap:10px;align-items:center;flex-wrap:wrap;color:var(--muted)}
.jam-phase{display:inline-block;font-size:13px;font-weight:600;padding:2px 10px;border-radius:999px;background:var(--sunk);color:var(--muted)}
.jam-phase.open{background:var(--signal);color:var(--ink)}.jam-phase.upcoming{background:var(--signal-soft);color:var(--ink)}
.jam-list{display:grid;gap:14px;margin-bottom:28px}.jam-card{display:block;text-decoration:none;padding:20px 22px}.jam-card:hover{border-color:var(--line-strong);color:inherit}
.jam-card h3{margin:6px 0 4px;font:700 var(--h3)/1.2 var(--display)}.jam-card p{margin:0;color:var(--muted)}
.jam-join{padding:20px 22px;margin:0 0 24px}.jam-join ol{margin:8px 0 0;padding-left:20px}.jam-join li{margin:4px 0}
.jam-tag{font-family:var(--mono);background:var(--signal-soft);padding:1px 8px;border-radius:999px;color:var(--ink)}
.jam-body{font-size:17px;line-height:1.65;margin-bottom:28px}.jam-body h2,.jam-body h3{font:700 var(--h2)/1.25 var(--display);margin:28px 0 8px}
h2.jam-sec{font:700 var(--h2)/1.25 var(--display);margin:30px 0 12px}
</style>`;
const jamTime = (t) => `<time datetime="${new Date(t).toISOString()}" data-local>${esc(jams.fmt(t))}</time>`;
const PHASE_TEXT = { open: "Open now", upcoming: "Coming up", ended: "Ended" };
function jamCard(j) {
  const n = jams.entries(j, jamVisible).length;
  return `<a class="card jam-card" href="/jams/${esc(j.slug)}"><span class="jam-phase ${jams.phase(j)}">${PHASE_TEXT[jams.phase(j)]}</span> <span class="post-date muted small">${jamTime(j.startsAt)} – ${jamTime(j.endsAt)}</span>
<h3>${esc(j.title)}</h3><p>${esc(j.summary || "")}</p><p class="small" style="margin-top:6px">Tag <span class="jam-tag">${esc(j.tag)}</span> · ${n} ${n === 1 ? "entry" : "entries"}</p></a>`;
}
function sendJamIndex(req, res) {
  const list = jams.listPublic();
  const group = (ph, h) => { const l = list.filter(j => jams.phase(j) === ph); return l.length ? `<h2 class="jam-sec">${h}</h2><div class="jam-list">${l.map(jamCard).join("")}</div>` : ""; };
  const body = list.length ? group("open", "Open now") + group("upcoming", "Coming up") + group("ended", "Past jams")
    : `<div class="card empty-state"><img src="/img/mascot.svg" alt=""><h2>No jams yet</h2><p class="muted">The first game jam is coming. Follow the <a href="/blog">blog</a> to hear about it.</p></div>`;
  sendPage(req, res, { title: "Game jams", description: `Make a game in a set time, tag it and join. Game jams on ${CONFIG.siteName}.`, canonical: `${appUrl(req)}/jams`, extraHead: JAM_CSS,
    body: `<div class="wrap narrow"><div class="jam-head"><h1>Make a game, join the jam</h1><p class="muted">Every jam has a tag. Put your game online, add the tag while the jam is open, and you're in. No sign-up form.</p></div>${body}</div>` });
}
function sendJam(req, res, slug) {
  const j = store.jamBySlug(slug);
  if (!j || j.status !== "published") return sendErrorPage(req, res, 404);
  const ph = jams.phase(j), post = j.postId && store.postById(j.postId);
  const join = ph === "ended" ? `<div class="card jam-join"><strong>This jam has ended.</strong> Entries are closed. Thanks to everyone who joined!</div>`
    : `<div class="card jam-join"><strong>How to join</strong><ol>
<li>Make a game with your AI chat. <a href="/#ways">How it works</a></li>
<li>Put it online and keep it <b>public</b>.</li>
<li>${ph === "open" ? "Now, while the jam is open" : `Once the jam opens (${jamTime(j.startsAt)})`}, add the tag <span class="jam-tag">${esc(j.tag)}</span> to your game: <a href="/dashboard">Dashboard</a> › + Detailed info › Tags.</li></ol>
<p class="muted small" style="margin:10px 0 0">The tag only works between ${jamTime(j.startsAt)} and ${jamTime(j.endsAt)}. Remove it and your game leaves the jam.</p></div>`;
  const url = `${appUrl(req)}/jams/${j.slug}`;
  sendPage(req, res, { title: j.title, description: j.summary || `Game jam on ${CONFIG.siteName}. Tag your game “${j.tag}” to join.`, canonical: url, extraHead: JAM_CSS + BLOG_CSS, og: { "og:url": url },
    body: `<div class="wrap"><div class="jam-head"><a class="post-date" href="/jams">← All jams</a><h1>${esc(j.title)}</h1>
<div class="jam-when"><span class="jam-phase ${ph}">${PHASE_TEXT[ph]}</span><span>${jamTime(j.startsAt)} – ${jamTime(j.endsAt)}</span></div>${j.summary ? `<p class="muted" style="font-size:18px;margin:12px 0 0">${esc(j.summary)}</p>` : ""}</div>
${join}${j.body ? `<div class="jam-body">${markdown.render(j.body)}</div>` : ""}${post && post.status === "published" ? `<p><a href="/blog/${esc(post.slug)}">Read the announcement on the blog →</a></p>` : ""}
<h2 class="jam-sec">Entries <span class="muted" id="jamCount"></span></h2><div class="ggrid" id="jamEntries" data-jam="${esc(j.slug)}"></div></div>
<script src="/jams.js" defer></script>` });
}

// ---------- Admin-Bereich (nur Admins, nur mit Cookie) ----------
function adminGame(g, req) {
  const owner = store.userById(g.ownerId);
  const reports = store.reportsForGame(g.id);
  const open = reports.filter(r => r.status === "open");
  return {
    ...gameView(g, req), ownerId: g.ownerId, ownerEmail: owner ? owner.email : "?", ownerBlocked: !!(owner && owner.blocked), ownerAdmin: !!(owner && isAdmin(owner)), ownerOfficial: !!(owner && owner.official),
    statusAt: g.statusAt || null, statusNote: g.statusNote || "", scan: g.scan || null, files: g.files || [], appeal: g.appeal || null,
    codeHosts: g.codeHosts || [], netHosts: g.netHosts || [],
    reportsOpen: open.length, reporters: new Set(open.map(r => r.reporter)).size, reportsTotal: reports.length,
    offline: mod.offlineReason(g),
  };
}

async function handleAdmin(req, res, p, admin, url) {
  const actor = admin.email;
  const s = mod.settings();

  if (p === "/api/admin/metrics" && req.method === "GET") return json(res, 200, metrics.summary());
  if (p === "/api/admin/overview" && req.method === "GET") {
    const games = store.allGames();
    return json(res, 200, {
      settings: s, killSwitchForced: CONFIG.killSwitch, reasons: REPORT_REASONS,
      counts: {
        users: store.allUsers().filter(u => !u.test).length, testUsers: store.allUsers().filter(u => u.test).length, // Test-Accounts zählen nicht mit
        blockedUsers: store.allUsers().filter(u => u.blocked && !u.test).length,
        games: games.length, review: games.filter(g => g.status === "review").length, blocked: games.filter(g => g.status === "blocked").length,
        openReports: store.allReports().filter(r => r.status === "open").length, reportedComments: community.adminList().filter(c => c.reports).length, ...relay.stats(),
        feedback: feedback.openCount(), errors24h: errorLog.summary().last24h,
      },
      unread: store.notifications().filter(n => !n.read).length,
      origins: { app: appUrl(req), games: gamesUrl(req), separate: !!GAMES_HOST },
    });
  }
  // Sicherungen: Stand, Liste, jetzt sichern
  // ?remote=1 fragt zusätzlich den S3-Speicher ab (langsamer); sonst nur lokale Sicherungen
  // Aufräumen (lib/cleanup.js): GET zählt nur, POST räumt auf. Optional: alte Adressen freigeben, alte pre-restore-Ordner löschen.
  if (p === "/api/admin/cleanup") {
    const opts = req.method === "POST" ? await readJson(req) : { releaseOldAddresses: url.searchParams.get("releaseOldAddresses") === "1", oldRestores: url.searchParams.get("oldRestores") === "1" };
    const o = { releaseOldAddresses: !!opts.releaseOldAddresses, oldRestores: !!opts.oldRestores };
    if (req.method === "GET") return json(res, 200, { found: cleanup.check(o) });
    if (req.method === "POST") {
      const r = cleanup.run(o);
      const parts = Object.entries(r.done).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`);
      mod.audit(actor, "cleanup", "data", `${parts.join(", ") || "nothing to clean"} · ${Math.round(r.bytes / 1024)} KB freed`);
      return json(res, 200, { ...r, found: cleanup.check(o) });
    }
  }
  if (p === "/api/admin/backups" && req.method === "GET") return json(res, 200, { ...backups.info(), ...(await backups.list({ remote: url.searchParams.get("remote") === "1" })) });
  if (p === "/api/admin/backups" && req.method === "POST") {
    if (backups.info().running) return json(res, 409, { error: "A backup is already running" });
    backups.run({ by: actor }).catch(() => {});
    return json(res, 202, { ok: true });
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
      lastLoginAt: u.lastLoginAt || null, lastActive: comms.lastActive(u), newsletter: !!u.newsletter,
      blocked: !!u.blocked, blockedNote: u.blockedNote || "", games: store.gamesByOwner(u.id).length,
      reports: store.allReports().filter(r => r.ownerId === u.id).length, test: !!u.test, official: !!u.official, wantsMore: u.proInterestAt || null, avatar: u.avatar && u.avatar.file ? `/api/admin/users/${u.id}/avatar` : null,
    })) });
  }
  // ----- Test-Accounts: neuen Nutzer ohne Mail anlegen und sich darin umsehen (Onboarding, Dashboard) -----
  // Nur Test-Accounts lassen sich so betreten, nie echte Nutzer. Die eigene Admin-Sitzung wird gemerkt ("Back to admin").
  const viewAs = (u, note) => {
    const parked = auth.currentSid(req);
    mod.audit(actor, note, u.email, "", { userId: u.id });
    return json(res, 200, { ok: true, next: WELCOME, email: u.email },
      { "set-cookie": [auth.sessionCookie(auth.sessionFor(u.id)), auth.adminCookie(parked)] });
  };
  if (p === "/api/admin/test-users" && req.method === "POST") {
    if (store.allUsers().filter(u => u.test).length >= 50) return fail(res, 409, "There are already 50 test accounts. Delete some first.");
    const tag = randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x");
    const u = store.createUser({ id: "u_" + randomToken(9), email: `test-${tag}@test.invalid`, role: "user", plan: "free", test: true, createdBy: actor, createdAt: Date.now() });
    return viewAs(u, "account-test-create");
  }
  const tu = p.match(/^\/api\/admin\/test-users\/([\w-]+)(\/view)?$/);
  if (tu) {
    const u = store.userById(tu[1]);
    if (!u || !u.test) return fail(res, 404, "Test account not found.");
    if (tu[2] && req.method === "POST") return viewAs(u, "account-test-view");
    if (!tu[2] && req.method === "DELETE") {
      for (const g of store.gamesByOwner(u.id)) relay.closeGame(g.id);
      avatars.remove(u.id);
      store.deleteUser(u.id);
      mod.audit(actor, "account-test-delete", u.email, "", { userId: u.id });
      return json(res, 200, { ok: true });
    }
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
  // Audit-Log: ?category=games,accounts&q=…&from=<ms>&to=<ms>&sort=asc|desc&offset=&limit=
  if ((p === "/api/admin/audit" || p === "/api/admin/audit.csv") && req.method === "GET") {
    const f = Object.fromEntries(url.searchParams);
    if (p.endsWith(".csv")) {
      const { entries } = auditLog.query(store.allAudit(), { ...f, offset: 0, limit: 1e9 });
      res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store", ...APP_SECURITY_HEADERS });
      return res.end(auditLog.toCsv(entries));
    }
    const r = auditLog.query(store.allAudit(), f);
    return json(res, 200, { audit: r.entries, total: r.total, categories: auditLog.CATEGORIES });
  }
  // Verlauf eines Accounts bzw. Spiels: alle Einträge, Mails, Spiele
  const hu = p.match(/^\/api\/admin\/users\/([\w-]+)\/history$/);
  if (hu && req.method === "GET") {
    const u = store.userById(hu[1]);
    if (!u) return fail(res, 404, "Account not found.");
    return json(res, 200, {
      user: { id: u.id, email: u.email, plan: u.plan || "free", paid: u.billing && u.billing.subscriptionId ? { status: u.billing.status, interval: u.billing.interval, ends: u.billing.cancelAtPeriodEnd ? u.billing.periodEnd : null } : null, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null, newsletter: !!u.newsletter, blocked: !!u.blocked, test: !!u.test, official: !!u.official },
      games: store.gamesByOwner(u.id).map(g => ({ id: g.id, title: g.title, status: g.status || "active", createdAt: g.createdAt, updatedAt: g.updatedAt, url: gameUrl(g, req) })),
      audit: auditLog.query(store.allAudit(), { userId: u.id, email: u.email, limit: 500 }).entries,
      mails: store.mails({ userId: u.id, limit: 100 }).map(m => ({ id: m.id, at: m.at, kind: m.kind, subject: m.subject, status: m.status, by: m.by })),
    });
  }
  const hg = p.match(/^\/api\/admin\/games\/([a-z0-9]+)\/history$/);
  if (hg && req.method === "GET") {
    const g = store.gameById(hg[1]);
    const entries = auditLog.query(store.allAudit(), { gameId: hg[1], limit: 500 }).entries;
    if (!g && !entries.length) return fail(res, 404, "Game not found.");
    const owner = g && store.userById(g.ownerId);
    return json(res, 200, { game: g ? { id: g.id, title: g.title, status: g.status || "active", ownerEmail: owner ? owner.email : "?", ownerId: g.ownerId, createdAt: g.createdAt, url: gameUrl(g, req) } : { id: hg[1], title: "(deleted)", status: "deleted" }, audit: entries });
  }

  // ----- Mails -----
  // Profilbild ansehen (auch bei gesperrten Accounts oder ohne Benutzernamen), entfernen über action "remove-avatar"
  const avu = p.match(/^\/api\/admin\/users\/([\w-]+)\/avatar$/);
  if (avu && req.method === "GET") {
    const u = store.userById(avu[1]);
    const img = avatars.readFor(u);
    if (!img) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": img.type, "cache-control": "no-store", "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff" });
    return res.end(img.data);
  }
  const mu = p.match(/^\/api\/admin\/users\/([\w-]+)\/mail$/);
  if (mu && req.method === "POST") {
    const u = store.userById(mu[1]);
    if (!u) return fail(res, 404, "Account not found.");
    const b = await readJson(req);
    try { return json(res, 200, { mail: await comms.sendDirect(admin, u, b, appUrl(req)) }); }
    catch (e) { return fail(res, e.status || 500, e.message); }
  }
  if (p === "/api/admin/mails" && req.method === "GET") {
    const kind = url.searchParams.get("kind");
    return json(res, 200, { mails: store.mails({ limit: 1000 }).filter(m => !kind || m.kind === kind).slice(0, 300).map(m => ({ id: m.id, at: m.at, to: m.to, kind: m.kind, subject: m.subject, status: m.status, by: m.by, userId: m.userId, campaignId: m.campaignId })) });
  }
  if (p === "/api/admin/mail/preview" && req.method === "POST") {
    const b = await readJson(req);
    const m = comms.preview(["newsletter", "notice"].includes(b.kind) ? b.kind : "direct", { subject: String(b.subject || ""), body: String(b.body || "") }, appUrl(req));
    return json(res, 200, { subject: m.subject, html: m.html, text: m.text });
  }
  if (p === "/api/admin/campaigns" && req.method === "GET") {
    return json(res, 200, { campaigns: store.allCampaigns(), audience: comms.audienceCounts(), segments: comms.SEGMENTS, kinds: comms.KINDS,
      sender: CONFIG.devMode && !process.env.RESEND_API_KEY ? "log" : (process.env.RESEND_API_KEY ? "resend" : "none") });
  }
  try {
    if (p === "/api/admin/campaigns" && req.method === "POST") return json(res, 201, { campaign: comms.saveCampaign(admin, await readJson(req)) });
    const cm = p.match(/^\/api\/admin\/campaigns\/(c_[a-f0-9]+)(?:\/(test|send))?$/);
    if (cm) {
      const c = store.campaignById(cm[1]);
      if (!c) return fail(res, 404, "Mail not found.");
      if (!cm[2] && req.method === "PUT") return json(res, 200, { campaign: comms.saveCampaign(admin, await readJson(req), c) });
      if (!cm[2] && req.method === "DELETE") {
        if (c.status !== "draft") return fail(res, 409, "Sent mails stay in the list.");
        store.deleteCampaign(c.id); return json(res, 200, { ok: true });
      }
      if (cm[2] === "test" && req.method === "POST") return json(res, 200, await comms.testCampaign(admin, c, appUrl(req)));
      if (cm[2] === "send" && req.method === "POST") return json(res, 200, { campaign: await comms.sendCampaign(admin, c, appUrl(req)) });
    }
    // ----- Blog -----
    if (p === "/api/admin/posts" && req.method === "GET") return json(res, 200, { posts: store.allPosts() });
    if (p === "/api/admin/posts" && req.method === "POST") return json(res, 201, { post: comms.savePost(admin, await readJson(req, 512 * 1024)) });
    // .md-Datei einlesen: Felder (Titel, Slug, Summary, Tags, Cover …) und Text zurück, gespeichert wird erst im Editor
    if (p === "/api/admin/posts/import" && req.method === "POST") return json(res, 200, { fields: blog.parseMarkdownFile((await readJson(req, 512 * 1024)).markdown) });
    // Bild für den Blog hochladen (Cover oder im Text): Bilddatei als Body, Antwort { url }
    if (p === "/api/admin/blog/media" && req.method === "POST") {
      let img;
      try { img = await readBody(req, blog.MEDIA_MAX_BYTES + 1024); } catch (e) { if (e.status === 413) return fail(res, 413, `The picture can be at most ${blog.MEDIA_MAX_BYTES / 1048576} MB.`); throw e; }
      try { const m = blogMedia.save(img); mod.audit(admin.email, "post-media", m.file, `${Math.round(m.bytes / 1024)} KB`); return json(res, 201, m); } catch (e) { return fail(res, e.status || 400, e.message); }
    }
    if (p === "/api/admin/markdown" && req.method === "POST") return json(res, 200, { html: markdown.render(String((await readJson(req)).body || "")) });
    const pm = p.match(/^\/api\/admin\/posts\/(p_[a-f0-9]+)(\/newsletter)?$/);
    if (pm) {
      const post = store.postById(pm[1]);
      if (!post) return fail(res, 404, "Post not found.");
      if (!pm[2] && req.method === "PUT") return json(res, 200, { post: comms.savePost(admin, await readJson(req, 512 * 1024), post) });
      if (!pm[2] && req.method === "DELETE") { comms.deletePost(admin, post); return json(res, 200, { ok: true }); }
      if (pm[2] && req.method === "POST") return json(res, 201, { campaign: comms.campaignFromPost(admin, post, appUrl(req)) });
    }
    // ----- Game Jams und Ankündigungsleiste -----
    if (p === "/api/admin/jams" && req.method === "GET") return json(res, 200, { jams: store.allJams().map(adminJam), current: jams.current() });
    if (p === "/api/admin/jams" && req.method === "POST") return json(res, 201, { jam: adminJam(jams.save(admin, await readJson(req))) });
    const jm = p.match(/^\/api\/admin\/jams\/(j_[a-f0-9]+)(\/post)?$/);
    if (jm) {
      const jam = store.jamById(jm[1]);
      if (!jam) return fail(res, 404, "Jam not found.");
      if (!jm[2] && req.method === "PUT") return json(res, 200, { jam: adminJam(jams.save(admin, await readJson(req), jam)) });
      if (!jm[2] && req.method === "DELETE") { jams.remove(admin, jam); return json(res, 200, { ok: true }); }
      if (jm[2] && req.method === "POST") {
        // Blog-Entwurf zum Jam (Ankündigung); danach im Blog-Reiter prüfen und veröffentlichen
        const base = appUrl(req);
        const post = comms.savePost(admin, { title: `Game jam: ${jam.title}`, excerpt: jam.summary || `Make a game, tag it “${jam.tag}” and join the jam.`,
          body: `${jam.summary ? jam.summary + "\n\n" : ""}**When:** ${jams.fmt(jam.startsAt)} to ${jams.fmt(jam.endsAt)}\n\n## How to join\n\n1. Make a game with your AI chat.\n2. Put it online and keep it public.\n3. While the jam is open, add the tag **${jam.tag}** to your game (Dashboard > + Detailed info > Tags). That's it, you're in.\n\n${jam.body ? "## Rules\n\n" + jam.body + "\n\n" : ""}[See the jam and all entries](${base}/jams/${jam.slug})` });
        store.putJam({ ...store.jamById(jam.id), postId: post.id });
        return json(res, 201, { post });
      }
    }
    // ----- Ankündigungs-Banner (Admin > Announcements) -----
    // Offizieller Account und Systemupdates an alle (Admin > Official)
    if (p === "/api/admin/official" && req.method === "GET") {
      const o = officialUser();
      return json(res, 200, { official: o ? { id: o.id, email: o.email, handle: o.handle || null, avatar: avatars.url(o), games: store.gamesByOwner(o.id).map(g => ({ id: g.id, title: g.title, visibility: g.visibility, status: g.status || "active", page: pageUrl(g, req) })),
        followers: inbox.followerCount({ userId: o.id }) } : null, siteName: CONFIG.siteName, broadcasts: inbox.allBroadcasts() });
    }
    if (p === "/api/admin/broadcasts" && req.method === "POST") {
      const b = inbox.broadcast(admin, await readJson(req));
      mod.audit(actor, "broadcast", b.id, b.title);
      return json(res, 201, { broadcast: b });
    }
    const bcm = p.match(/^\/api\/admin\/broadcasts\/(bc_[a-f0-9]+)$/);
    if (bcm && req.method === "DELETE") { inbox.deleteBroadcast(bcm[1]); mod.audit(actor, "broadcast-delete", bcm[1], ""); return json(res, 200, { ok: true }); }
    if (p === "/api/admin/announcements" && req.method === "GET") return json(res, 200, { announcements: announcements.list(), live: announcements.active() });
    if (p === "/api/admin/announcements" && req.method === "POST") return json(res, 201, { announcement: announcements.create(admin, await readJson(req)) });
    const anm = p.match(/^\/api\/admin\/announcements\/([a-z0-9_]+)$/);
    if (anm && req.method === "PUT") return json(res, 200, { announcement: announcements.update(admin, anm[1], await readJson(req)) });
    if (anm && req.method === "DELETE") { announcements.remove(admin, anm[1]); return json(res, 200, { ok: true }); }
  } catch (e) { if (e.status) return fail(res, e.status, e.message); throw e; }
  // Feedback (lib/feedback.js): Liste, erledigt/neu, löschen, per Mail antworten (nur an Konten)
  if (p === "/api/admin/feedback" && req.method === "GET") return json(res, 200, { feedback: feedback.list({ status: url.searchParams.get("status") || "new" }), kinds: feedback.KINDS });
  const fbm = p.match(/^\/api\/admin\/feedback\/(f_[a-f0-9]+)$/);
  if (fbm && req.method === "POST") {
    const f = feedback.get(fbm[1]);
    if (!f) return fail(res, 404, "Feedback not found.");
    const b = await readJson(req);
    if (b.action === "done" || b.action === "reopen") { feedback.setStatus(f.id, b.action === "done" ? "done" : "new"); return json(res, 200, { ok: true }); }
    if (b.action === "delete") { feedback.remove(f.id); mod.audit(admin.email, "feedback-delete", f.id, f.email || ""); return json(res, 200, { ok: true }); }
    if (b.action === "reply") {
      const u = f.userId && store.userById(f.userId);
      if (!u) return fail(res, 400, "This person has no account. Write to them from your own mailbox.");
      try {
        const mail = await comms.sendDirect(admin, u, { subject: b.subject, body: b.body }, appUrl(req));
        feedback.addReply(f.id, { by: admin.email, subject: String(b.subject || "").slice(0, 200) });
        return json(res, 200, { mail });
      } catch (e) { return fail(res, e.status || 500, e.message); }
    }
    return fail(res, 400, "Unknown action.");
  }
  // Fehlerübersicht (lib/errorlog.js)
  if (p === "/api/admin/errors" && req.method === "GET") return json(res, 200, errorLog.summary());
  if (p === "/api/admin/errors/clear" && req.method === "POST") { errorLog.clear(); mod.audit(admin.email, "errors-clear", "", ""); return json(res, 200, { ok: true }); }
  if (p === "/api/admin/notifications" && req.method === "GET") return json(res, 200, { notifications: store.notifications(100) });
  if (p === "/api/admin/notifications/read" && req.method === "POST") { store.markNotificationsRead(); return json(res, 200, { ok: true }); }

  if (p === "/api/admin/settings" && req.method === "PUT") {
    const b = await readJson(req);
    const patch = {};
    const int = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 1000 ? n : null; };
    if (b.notifyAt !== undefined) { if (int(b.notifyAt) === null) return fail(res, 400, "Invalid notify threshold."); patch.notifyAt = int(b.notifyAt); }
    if (b.autoHideAt !== undefined) { if (int(b.autoHideAt) === null) return fail(res, 400, "Invalid offline threshold."); patch.autoHideAt = int(b.autoHideAt); }
    for (const [k, label, max] of [["minSignedIn", "trusted reporters", 1000], ["reporterMinAgeHours", "account age", 8760], ["ignoreAfterDismissed", "dismissed reports", 1000], ["protectDaysAfterReview", "protection days", 365]]) {
      if (b[k] === undefined) continue;
      const n = int(b[k]);
      if (n === null || n > max) return fail(res, 400, `Invalid ${label}.`);
      patch[k] = n;
    }
    if (b.emailAdmins !== undefined) patch.emailAdmins = !!b.emailAdmins;
    if (b.scanMode !== undefined) { if (!["hold", "flag", "off"].includes(b.scanMode)) return fail(res, 400, "Invalid check mode."); patch.scanMode = b.scanMode; }
    if (b.blockedWords !== undefined) patch.blockedWords = (Array.isArray(b.blockedWords) ? b.blockedWords : String(b.blockedWords).split(/[\n,]/))
      .map(w => String(w).trim()).filter(Boolean).slice(0, 200);
    if (b.blockedHosts !== undefined) patch.blockedHosts = (Array.isArray(b.blockedHosts) ? b.blockedHosts : String(b.blockedHosts).split(/[\n,\s]+/))
      .map(w => String(w).trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:].*$/, "").replace(/^\*\./, "")).filter(w => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(w)).slice(0, 500);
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
      // Offener Einspruch wird mit der Entscheidung geschlossen; der Ersteller bekommt eine Mail
      const appealOpen = game.appeal && game.appeal.status === "open";
      const wasOffline = game.status && game.status !== "active";
      if (appealOpen) store.updateGame(game.id, { appeal: { ...game.appeal, status: b.action === "approve" ? "accepted" : "rejected", decidedAt: Date.now(), decidedBy: actor, answer: note } });
      if (b.action === "block") {
        store.updateGame(game.id, { status: "blocked", statusBy: actor, statusAt: appealOpen ? game.statusAt : Date.now(), statusNote: note });
        closeReports("resolved");
        relay.closeGame(game.id);
        tellOwner(game, appealOpen ? "appeal-rejected" : "blocked", note);
      } else if (b.action === "approve") { // freigeben: wieder online, offene Meldungen abgewiesen
        store.updateGame(game.id, { status: "active", statusBy: actor, statusAt: Date.now(), statusNote: note, notifiedAt: null, reviewedAt: Date.now() });
        closeReports("dismissed");
        if (appealOpen) tellOwner(game, "appeal-accepted", note); else if (wasOffline && game.statusBy !== "scan") tellOwner(game, "approved", note);
        tellInbox(() => inbox.gamePublished(store.gameById(game.id))); // nach Prüfung beim Upload: jetzt erst an Follower
      } else if (b.action === "to-official") {
        // Starter-Katalog: Spiele des Teams (Admin-Accounts) unter den offiziellen Account schieben. Nie fremde Spiele.
        const o = officialUser(), owner = store.userById(game.ownerId);
        if (!o) return fail(res, 400, "There's no official account yet. Set one up under Official.");
        if (game.ownerId === o.id) return fail(res, 400, "This game already belongs to the official account.");
        if (!owner || !isAdmin(owner)) return fail(res, 403, "Only games of admin accounts can move to the official account.");
        store.updateGame(game.id, { ownerId: o.id, movedFrom: owner.id, announcedAt: game.announcedAt || null });
        mod.audit(actor, "game-to-official", game.id, `${game.title} · ${owner.email} → ${o.email}`, { gameId: game.id });
        tellInbox(() => inbox.gamePublished(store.gameById(game.id)));
        return json(res, 200, adminGame(store.gameById(game.id), req));
      } else if (b.action === "reset-address" || b.action === "release-address") {
        // Anstößige oder irreführende Wunsch-Adresse: zurück auf die ID. "reset" lässt den Namen für dieses Spiel
        // reserviert, "release" gibt ihn frei. Links mit dem alten Namen enden in beiden Fällen auf 404 (PR 42).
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
      auth.endAllSessions(u.id); // und alle Geräte sind abgemeldet
      for (const g of store.gamesByOwner(u.id)) relay.closeGame(g.id);
    } else if (b.action === "remove-avatar") {
      avatars.remove(u.id);
      mod.audit(actor, "user-avatar-remove", u.email, note, { userId: u.id });
      return json(res, 200, { ok: true });
    } else if (b.action === "unblock") {
      store.updateUser(u.id, { blocked: false, blockedNote: note });
    } else if (b.action === "official") {
      // Offizieller Account (Jason 2026-12-19): genau einer, heißt wie die Plattform, Maskottchen als Bild, Abzeichen "Official"
      if (b.on === false) {
        store.updateUser(u.id, { official: false });
        mod.audit(actor, "user-official-off", u.email, note, { userId: u.id });
        return json(res, 200, { ok: true });
      }
      const cur = officialUser();
      if (cur && cur.id !== u.id) return fail(res, 409, `${cur.email} is already the official account. Remove that first.`);
      if (u.blocked || u.test) return fail(res, 400, "Blocked and test accounts can't be the official account.");
      const name = CONFIG.siteName.replace(/[^A-Za-z0-9_]/g, "").slice(0, 20) || "official";
      const taken = store.userByHandle(name);
      if (taken && taken.id !== u.id) return fail(res, 409, `The username ${name} belongs to ${taken.email}. Change it there first.`);
      store.updateUser(u.id, { official: true, officialAt: Date.now(), handle: name, bio: u.bio || "Party games we made for you to try with friends, plus news from the team." });
      mod.audit(actor, "user-official", u.email, note, { userId: u.id });
      return json(res, 200, { ok: true });
    } else if (b.action === "plan") {
      // Plan von Hand setzen, solange es noch keine Bezahlung gibt (z. B. Pro für Tests und Demo)
      if (!["free", "pro"].includes(b.plan)) return fail(res, 400, "Unknown plan.");
      store.updateUser(u.id, { plan: b.plan, planSource: "admin" }); // von Hand vergebenes Pro entzieht ein Abo-Ende nicht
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

// Wartungsmodus: was trotzdem durchkommt. Dateien für Kopf/Fuß und Fehlerseite, Anmelden (damit Admins reinkommen),
// und alles für angemeldete Admins. Spiele, WebSockets und Uploads bleiben aus (Notschalter, siehe createModeration).
const MAINTENANCE_OPEN = /^\/(?:style\.css|ui\.js|fonts\/.*|img\/.*|login|auth\/(?:login|verify|logout|google|google\/callback)|api\/me)$/;
const maintenancePass = (req, p) => MAINTENANCE_OPEN.test(p) || isAdmin(viewer(req));

// ---------- Routen ----------
async function handle(req, res) {
  let url, p;
  // Kaputte Prozent-Kodierung (z. B. /%E0%A4%A) ist ein Fehler des Aufrufers: 400 statt 500
  try { url = new URL(req.url, "http://x"); p = url.pathname; decodeURIComponent(p); }
  catch { res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }); return res.end("Bad request"); }
  const ip = client.ip(req);

  if (p === "/health") { const h = health(); return json(res, h.ok ? 200 : 503, h); }
  // Stripe-Webhook (lib/billing.js): eigene Signatur statt Cookie, läuft auch im Wartungsmodus weiter
  if (p === "/api/billing/webhook" && req.method === "POST") {
    let raw; try { raw = await readBody(req, 512 * 1024); } catch { return fail(res, 413, "Too large."); }
    const r = await billing.webhook(raw, req.headers["stripe-signature"]);
    return json(res, r.status, r.body);
  }
  // Nur für test/fehlerseiten.js: löst einen echten Serverfehler aus (lokal und mit TEST_ERROR_ROUTE=1, nie in Produktion)
  if (p === "/__test/error" && CONFIG.devMode && process.env.TEST_ERROR_ROUTE === "1") throw new Error("Testfehler");
  if (CONFIG.maintenance && !maintenancePass(req, p)) {
    if (wantsHtml(req)) return sendErrorPage(req, res, 503, { text: CONFIG.maintenanceMessage || undefined });
    return json(res, 503, { error: CONFIG.maintenanceMessage || "We're doing some maintenance. Please try again in a few minutes.", maintenance: true }, { "retry-after": "120" });
  }

  // Subdomain pro Spiel: meinspiel.<spiele-domain>/img/a.png wird intern zu /g/meinspiel/img/a.png
  const sub = subdomainOf(req);
  if (sub === "") { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("Game not found."); }
  if (sub && !(/^\/g\//.test(p) || p === "/multiplayer.js" || p === "/host.js" || p === "/qr.js")) p = `/g/${sub}${p}`;

  // Getrennte Domains: Der Spiele-Host liefert nur Spiele und SDK aus, nie Login, Dashboard oder Admin.
  if (GAMES_HOST) {
    const onGamesHost = req.headers.host === GAMES_HOST || !!sub;
    const gamePath = /^\/g\//.test(p) || p === "/multiplayer.js" || p === "/host.js" || p === "/qr.js";
    if (onGamesHost && !gamePath) { res.writeHead(p === "/" ? 302 : 404, p === "/" ? { location: appUrl(req) + "/" } : {}); return res.end(); }
    if (!onGamesHost && /^\/g\//.test(p)) { res.writeHead(301, { location: CONFIG.gamesOrigin + req.url }); return res.end(); }
  }

  // Spiele dürfen fremde Server ansprechen (https/wss), also technisch auch unsere eigene Hauptdomain. Anfragen aus einem
  // Spiel (Sandbox-Origin "null" oder ein Spiele-Host) an Konto, Login, API, Connector und Formulare der Plattform weisen
  // wir ab: kein Login-Mail-Spam, keine Meldungen gegen fremde Spiele über die Browser der Spieler, kein Ausprobieren von Konten.
  // Cookies schickt der Browser aus der Sandbox ohnehin nicht mit (SameSite=Lax); das hier ist die zweite Sicherung.
  if (fromGame(req) && !/^\/(?:g\/|ws(?:\/|$|\?))/.test(p) && (!["GET", "HEAD", "OPTIONS"].includes(req.method) || /^\/(?:api|auth|oauth|mcp|admin|billing|unsubscribe)(?:\/|$)/.test(p))) {
    return json(res, 403, { error: "Games can't call this address." });
  }

  // Hübsche Pfade für die Plattform-Seiten
  const pages = { "/": "/index.html", "/login": "/login.html", "/dashboard": "/dashboard.html", "/discover": "/discover.html", "/admin": "/admin.html", "/developers": "/developers.html", "/report": "/report.html", "/connect": "/connect.html", "/publish": "/publish.html", "/account": "/account.html", "/make": "/make.html" };
  if (req.method === "GET" && pages[p]) return serveStatic(req, res, pages[p]);
  // Onboarding ist ein Overlay über dem Dashboard (Jason 2026-12-13). Alte Links /welcome?step=… öffnen es dort.
  if (req.method === "GET" && (p === "/welcome" || p === "/welcome.html")) {
    const step = new URL(req.url, "http://x").searchParams.get("step");
    const to = WELCOME + (step && /^[a-z]+$/.test(step) ? "=" + step : "");
    res.writeHead(302, { location: viewer(req) ? to : "/login?next=" + encodeURIComponent(to), "cache-control": "no-store" }); return res.end();
  }
  // Spielseite und Profil: gibt es sie nicht (oder sind sie nicht öffentlich), gleich die 404-Seite mit echtem Status
  // Edit-Seite eines eigenen Spiels: alle Optionen an einem Ort (Jason 2026-12-12). Nur für den Ersteller.
  const gem = req.method === "GET" && p.match(/^\/games\/([a-z0-9-]+)\/edit\/?$/);
  if (gem) {
    const found = findGame(gem[1]), me = viewer(req);
    if (!me) { res.writeHead(302, { location: "/login?next=" + encodeURIComponent(p) }); return res.end(); }
    if (!found || !found.game || found.game.ownerId !== me.id) return sendErrorPage(req, res, 404, { title: "Game not found", text: "This game doesn't exist (anymore), or it isn't yours to edit." });
    return serveStatic(req, res, "/game-edit.html");
  }
  // Customize lebt jetzt auf der Edit-Seite
  if (req.method === "GET" && p === "/customize") {
    const g = store.gameById(url.searchParams.get("game") || "");
    res.writeHead(302, { location: g ? `/games/${g.address || g.id}/edit#settings` : "/dashboard" }); return res.end();
  }
  const gpm = req.method === "GET" && p.match(/^\/games\/([a-z0-9-]+)\/?$/);
  if (gpm) {
    const found = findGame(gpm[1]);
    if (!found || !found.game || !pageVisible(found.game, viewer(req))) return sendErrorPage(req, res, 404, { title: "Game not found", text: "This game doesn't exist (anymore), or it isn't public. Maybe the link has a typo?" });
    const g = found.game, pageLink = pageUrl(g, req), cover = coverUrl(g);
    const tags = { "og:site_name": CONFIG.siteName, "og:type": "website", "og:title": g.title, "og:url": pageLink,
      "og:description": g.description || `A ${typeOf(g) === "singleplayer" ? "" : "multiplayer "}game made in chat. Play it in your browser on ${CONFIG.siteName}.`,
      ...(cover ? { "og:image": appUrl(req) + cover } : {}), "twitter:card": cover ? "summary_large_image" : "summary" };
    const head = Object.entries(tags).map(([k, v]) => `<meta ${k.startsWith("twitter:") ? "name" : "property"}="${esc(k)}" content="${esc(v)}">`).join("") +
      `<meta name="description" content="${esc(tags["og:description"])}"><link rel="canonical" href="${esc(pageLink)}">` + seoGameLd(g, req, pageLink, tags["og:description"], tags["og:image"]);
    return serveStatic(req, res, "/game-page.html", { title: `${g.title} – ${CONFIG.siteName}`, head });
  }
  const upm = req.method === "GET" && p.match(/^\/u\/([A-Za-z0-9_]{1,40})\/?$/);
  if (upm) {
    const pu = community.publicUser(store.userByHandle(upm[1]));
    if (!pu) return sendErrorPage(req, res, 404, { title: "Profile not found", text: "There's nobody with this username. Maybe the link has a typo?" });
    // Titel, Beschreibung, Canonical und ProfilePage-Schema schon im HTML (Suchmaschinen, Vorschau beim Teilen)
    const purl = `${appUrl(req)}/u/${pu.handle}`, pdesc = pu.bio || `Games by @${pu.handle}, made with AI and playable in your browser on ${CONFIG.siteName}.`;
    const phead = `<meta name="description" content="${esc(pdesc)}"><link rel="canonical" href="${esc(purl)}">` +
      Object.entries({ "og:site_name": CONFIG.siteName, "og:type": "profile", "og:title": `@${pu.handle}`, "og:description": pdesc, "og:url": purl }).map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`).join("") +
      seo.profileLd({ url: purl, handle: pu.handle, bio: pu.bio, since: pu.since });
    return serveStatic(req, res, "/profile.html", { title: `@${pu.handle} – ${CONFIG.siteName}`, head: phead });
  }
  // Alte deutsche Pfade (frühere Links, Tests, Anleitung) leiten auf die englischen um
  const OLD = { "/entdecken": "/discover", "/melden": "/report", "/neu": "/publish", "/new": "/publish", "/anleitung.md": "/guide.md" }; // /new: alte Einfüge-Seite, 2026-12-19 entfernt
  if (req.method === "GET" && OLD[p]) {
    const q = new URLSearchParams(url.search);
    if (q.has("spiel")) { q.set("game", q.get("spiel")); q.delete("spiel"); }
    const qs = q.toString();
    res.writeHead(301, { location: OLD[p] + (qs ? "?" + qs : "") }); return res.end();
  }

  // ----- Rechtsseiten (lib/legal.js, Gerüst mit Platzhaltern). Kurze Adressen /imprint, /privacy … leiten weiter -----
  if (req.method === "GET" || req.method === "HEAD") {
    const short = p.match(/^\/(imprint|privacy|terms|cookies|guidelines)\/?$/);
    if (short) { res.writeHead(301, { location: "/legal/" + short[1] }); return res.end(); }
    const lm = p.match(/^\/legal(?:\/([a-z]{1,20}))?\/?$/);
    if (lm && !lm[1]) return sendPage(req, res, { title: "Legal", description: `Imprint, privacy, terms and guidelines of ${CONFIG.siteName}.`, canonical: `${appUrl(req)}/legal`, body: legal.index() });
    if (lm && legal.has(lm[1])) { const m = legal.meta(lm[1]); return sendPage(req, res, { title: m.title, description: m.description, canonical: `${appUrl(req)}/legal/${lm[1]}`, body: legal.page(lm[1]) }); }
  }

  // ----- Blog (öffentlich, serverseitig gerendert für Suchmaschinen und Link-Vorschauen) -----
  const jr = p.match(/^\/jams(?:\/([a-z0-9-]{1,80}))?\/?$/);
  if (jr && req.method === "GET") return jr[1] ? sendJam(req, res, jr[1]) : sendJamIndex(req, res);
  if (p === "/api/jams" && req.method === "GET") return json(res, 200, { jams: jams.listPublic().map(j => jams.publicView(j)) });
  const ja = p.match(/^\/api\/jams\/([a-z0-9-]{1,80})$/);
  if (ja && req.method === "GET") {
    const j = store.jamBySlug(ja[1]);
    if (!j || j.status !== "published") return fail(res, 404, "Jam not found.");
    return json(res, 200, { jam: jams.publicView(j), games: jams.entries(j, jamVisible).map(g => {
      const v = gameView(g, req), owner = store.userById(g.ownerId);
      return { id: v.id, title: v.title, description: v.description, tags: v.tags, jams: v.jams, url: v.url, page: v.page, cover: v.cover, likes: v.likes, type: v.type, views: v.views, live: v.live,
        by: owner && owner.handle ? owner.handle : null, joinedAt: g.jamEntries[j.id] };
    }) });
  }
  if (p === "/api/announcement" && req.method === "GET") { const list = announcements.active(); return json(res, 200, { banner: list[0] || null, banners: list, jam: jams.current() }); }
  if (p === "/blog/rss.xml" && req.method === "GET") return sendRss(req, res);
  if (p === "/robots.txt" && req.method === "GET") { res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" }); return res.end(seo.robots(appUrl(req))); }
  if (p === "/sitemap.xml" && req.method === "GET") { res.writeHead(200, { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" }); return res.end(seo.sitemap(sitemapEntries(req))); }
  const btm = p.match(/^\/blog\/tag\/([a-z0-9-]{1,24})\/?$/);
  if (btm && req.method === "GET") return sendBlogIndex(req, res, btm[1]);
  const bmm = p.match(/^\/blog-media\/([a-z0-9.]{1,40})$/);
  if (bmm && (req.method === "GET" || req.method === "HEAD")) {
    const img = blogMedia.read(bmm[1]);
    if (!img) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
    res.writeHead(200, { "content-type": img.type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff", "content-length": img.data.length });
    return res.end(req.method === "HEAD" ? undefined : img.data);
  }
  const bm = p.match(/^\/blog(?:\/([a-z0-9-]{1,80}))?\/?$/);
  if (bm && req.method === "GET") return bm[1] ? sendPost(req, res, bm[1]) : sendBlogIndex(req, res);

  // ----- Newsletter abbestellen (Link in jeder Newsletter-Mail; POST = Ein-Klick-Abmeldung aus dem Mailprogramm) -----
  if (p === "/unsubscribe" && (req.method === "GET" || req.method === "POST")) {
    const uid = url.searchParams.get("u") || "", t = url.searchParams.get("t") || "";
    const u = store.userById(uid);
    const valid = !!u && comms.checkToken(uid, t);
    if (req.method === "POST") {
      if (valid) comms.setNewsletter(u, false, "unsubscribe-link");
      if (/application\/json/.test(String(req.headers.accept || ""))) return json(res, valid ? 200 : 400, valid ? { ok: true } : { error: "invalid link" });
      res.writeHead(valid ? 200 : 400, { "content-type": "text/plain; charset=utf-8" }); return res.end(valid ? "Unsubscribed." : "Invalid link.");
    }
    return sendPage(req, res, { title: "Unsubscribe", noindex: true, body: valid
      ? `<div class="wrap narrow"><h1>Unsubscribe from updates</h1><p class="muted">${esc(u.email)} will stop getting newsletter emails from ${esc(CONFIG.siteName)}. Important service messages about your account still arrive.</p>
<form method="post" id="unsub"><button class="btn primary" type="submit">Unsubscribe</button></form><p id="unsubDone" class="notice" hidden>Done. You won't get newsletter emails anymore. You can switch them back on in your <a href="/account#email">account settings</a>.</p>
<script>document.getElementById("unsub").addEventListener("submit",async(e)=>{e.preventDefault();const r=await fetch(location.href,{method:"POST",headers:{accept:"application/json"}});if(r.ok){e.target.hidden=true;document.getElementById("unsubDone").hidden=false;}});</script></div>`
      : `<div class="wrap narrow"><h1>Link not valid</h1><p class="muted">This unsubscribe link doesn't work. You can switch off emails in your <a href="/account#email">account settings</a>.</p></div>` });
  }

  // ----- Anmeldung -----
  if (p === "/auth/login" && req.method === "POST") {
    // Nur JSON (wie unsere Login-Seite es schickt): ein Formular einer fremden Seite kann das nicht und löst keine Mails aus
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) return fail(res, 415, "Send JSON.");
    if (!allow("login:" + ip, SERVER_LIMITS.loginsPer10Min, 10 * 60 * 1000)) return fail(res, 429, "Too many attempts. Please try again in a few minutes.");
    const { email, next, ref } = await readJson(req);
    const e = auth.normalizeEmail(email);
    if (!e) return fail(res, 400, "Please enter a valid email address.");
    if (e.endsWith("@test.invalid")) return fail(res, 400, "Test accounts can't sign in by email. Open them from the admin panel.");
    // Pro Adresse begrenzt: sonst könnte jemand mit wechselnden IPs fremde Postfächer mit Login-Mails fluten (und unser Mail-Kontingent leeren)
    if (!allow("login-mail:" + e, SERVER_LIMITS.loginMailsPerHour, 3600 * 1000)) return fail(res, 429, "We already sent several sign-in links to this address. Check your inbox and spam folder, or try again in an hour.");
    let link;
    const refGame = typeof ref === "string" && /^[a-z0-9-]{3,40}$/.test(ref) && findGame(ref) ? findGame(ref).game.id : null; // über welches Spiel jemand kam
    try { link = await auth.requestLogin(e, appUrl(req), safeNext(next), refGame); }
    catch (err) { log.error("Mailversand fehlgeschlagen", { err: { message: err.message } }); return fail(res, 502, "We couldn't send the email right now. Please try again in a minute."); }
    return json(res, 200, { ok: true, ...(CONFIG.devMode ? { devLink: link } : {}) });
  }
  // Login-Link: GET zeigt nur eine Seite mit „Sign in“-Knopf, der Link wird erst beim Klick eingelöst.
  // So verbrauchen Mail-Scanner (Outlook Safe Links, Firmen-Gmail), die Links vorab öffnen, ihn nicht.
  // ----- Beitrittsseite für Handys (Bildschirm + Handys, Jackbox-Stil) -----
  // /join: Code eintippen. /join/<CODE>: weiter ins Spiel, in genau diesen Raum. /join/<CODE>.svg: QR-Code dazu.
  // Codes gibt es nur, solange der Raum offen ist (lib/relay.js). Raten wird pro IP gebremst.
  if (req.method === "GET" && p === "/join") return serveStatic(req, res, "/join.html");
  // ----- Mehrspieler-Test: das Spiel mehrmals nebeneinander, jeder Rahmen ein echter Spieler (lib/testrun.js) -----
  // Zugang: Ersteller (angemeldet) oder signierter Link aus dem MCP-Werkzeug test_game (24 h gültig)
  if (req.method === "GET" && /^\/test\/[a-z0-9-]+$/.test(p)) return serveStatic(req, res, "/test.html");
  const tm = req.method === "GET" && p.match(/^\/api\/test\/([a-z0-9-]+)$/);
  if (tm) {
    const found = findGame(tm[1]), game = found && found.game, who = auth.identify(req);
    const mine = game && who && who.user && who.user.id === game.ownerId;
    if (!game || !(mine || testRuns.linkOk(game.id, url.searchParams.get("t")))) return fail(res, 403, "This test link is invalid or expired. Open the test from your game's edit page, or ask the AI for a new test link.");
    if (!reachable(game)) return fail(res, 409, "This game is offline right now, so it can't be tested.");
    if (!allow(`test:${ip}`, 60, 60 * 1000)) return fail(res, 429, "Too many requests.");
    const players = Math.max(1, Math.min(testRunLib.MAX_TEST_PLAYERS, Number(url.searchParams.get("players")) || 3));
    const want = String(url.searchParams.get("room") || "").toUpperCase();
    const room = testRuns.validRoom(want) ? want : testRuns.newRoom();
    const tok = testRuns.roomToken(game.id, room);
    const frame = (i) => ({ name: `Tester ${i}`, url: gameUrl(game, req, `${keyPath(game)}/?room=${room}&hjtest=${encodeURIComponent(tok)}&hjname=${encodeURIComponent("Tester " + i)}`) });
    const from = Math.max(1, Number(url.searchParams.get("from")) || 1);
    return json(res, 200, { id: game.id, title: game.title, type: kindOf(game).type, room, maxPlayers: testRunLib.MAX_TEST_PLAYERS,
      edit: mine ? pageUrl(game, req) + "/edit#errors" : null, frames: Array.from({ length: players }, (_, i) => frame(from + i)) });
  }
  const jm = req.method === "GET" && p.match(/^\/join\/([A-Za-z0-9]{1,12})(\.svg)?$/);
  if (jm) {
    const code = jm[1].toUpperCase();
    if (jm[2]) { // QR-Code: nur die Adresse der Beitrittsseite, keine Daten aus dem Raum
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" });
      return res.end(QR.svg(`${appUrl(req)}/join/${code}`, { title: "QR code to join" }));
    }
    if (!allow(`join:${client.ip(req)}`, 30, 60 * 1000)) return sendErrorPage(req, res, 429, { title: "Slow down", text: "Too many codes tried. Wait a minute and try again." });
    const hit = relay.findCode(code), game = hit && store.gameById(hit.gameId);
    if (!reachable(game) || !game.version) { res.writeHead(302, { location: `/join?code=${encodeURIComponent(code)}&missing=1` }); return res.end(); }
    // Private Spiele: der Link enthält den Schlüssel. Wer den Code vom Bildschirm sieht, ist eingeladen (Code verfällt mit dem Raum).
    res.writeHead(302, { location: gameUrl(game, req, `${keyPath(game)}/?room=${encodeURIComponent(hit.roomId)}`), "referrer-policy": "no-referrer" });
    return res.end();
  }
  if (p === "/auth/verify" && req.method === "GET") return serveStatic(req, res, "/verify.html");
  if (p === "/auth/verify" && req.method === "POST") {
    // Nur unsere eigene Seite (eigener Header): eine fremde Seite kann niemanden in ihr Konto einloggen (Login-CSRF)
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    const b = await readJson(req);
    const r = auth.verifyLogin(b.token, req);
    if (!r) return fail(res, 410, "expired");
    if (r.blocked) return fail(res, 403, "blocked");
    if (r.taken) return fail(res, 409, "This email address already belongs to another account.");
    if (r.emailChanged) {
      mod.audit(r.emailChanged.to, "account-email", r.emailChanged.to, `${r.emailChanged.from} → ${r.emailChanged.to}`, { userId: r.user.id });
      return json(res, 200, { ok: true, next: "/account?email=changed#account" }, { "set-cookie": auth.sessionCookie(r.sid) });
    }
    if (!r.user.lastLoginAt) mod.audit(r.user.email, "account-create", r.user.email, "", { userId: r.user.id });
    mod.audit(r.user.email, "login", r.user.email, "", { userId: r.user.id });
    store.updateUser(r.user.id, { lastLoginAt: Date.now() });
    // Neuer Account ohne besonderes Ziel (z. B. nicht mitten im Connector-Verbinden): erst das Onboarding
    const next = safeNext(b.next);
    return json(res, 200, { ok: true, next: next && !(r.isNew && next === "/dashboard") ? next : r.isNew ? WELCOME : "/dashboard" }, { "set-cookie": auth.sessionCookie(r.sid) });
  }
  if (p === "/auth/logout" && req.method === "POST") {
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    auth.logout(req);
    return json(res, 200, { ok: true }, { "set-cookie": [auth.clearCookie(), auth.clearAdminCookie()] });
  }
  // ----- Anmelden mit Google (lib/google.js) -----
  // GET /auth/google?next=…&ref=… leitet zu Google, /auth/google/callback kommt zurück. ?link=1 (angemeldet): Google nur verknüpfen.
  if (p === "/auth/google" && req.method === "GET") {
    if (!google.enabled) return sendErrorPage(req, res, 404);
    if (!allow("glogin:" + ip, SERVER_LIMITS.loginsPer10Min * 3, 10 * 60 * 1000)) return sendErrorPage(req, res, 429, { title: "Slow down", text: "Too many sign-in attempts. Please try again in a few minutes." });
    const ref = url.searchParams.get("ref") || "";
    const refGame = /^[a-z0-9-]{3,40}$/.test(ref) && findGame(ref) ? findGame(ref).game.id : null;
    const me = url.searchParams.get("link") === "1" ? viewer(req) : null;
    if (url.searchParams.get("link") === "1" && (!me || me.test)) { res.writeHead(302, { location: "/login?next=/account" }); return res.end(); }
    const st = google.start({ appUrl: appUrl(req), next: me ? "/account" : safeNext(url.searchParams.get("next")), ref: refGame, linkTo: me ? me.id : null });
    res.writeHead(302, { location: st.location, "set-cookie": st.cookie, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    return res.end();
  }
  if (p === "/auth/google/callback" && req.method === "GET") {
    if (!google.enabled) return sendErrorPage(req, res, 404);
    const back = (where) => { res.writeHead(302, { location: where, "set-cookie": google.clearCookie(), "cache-control": "no-store", "referrer-policy": "no-referrer" }); return res.end(); };
    let g;
    try {
      if (url.searchParams.get("error")) throw new Error("cancelled");
      g = await google.finish({ appUrl: appUrl(req), code: url.searchParams.get("code"), state: url.searchParams.get("state"), cookieState: google.stateCookie(req) });
    } catch (e) {
      const why = ["cancelled", "state", "unverified"].includes(e.message) ? e.message : "failed";
      if (why === "failed") log.warn("Google-Anmeldung fehlgeschlagen", { err: { message: e.message } });
      return back("/login?google=" + why);
    }
    // Nur verknüpfen (Konto > Sign-in): gleicher Browser, gleicher Account
    if (g.linkTo) {
      const me = viewer(req);
      if (!me || me.id !== g.linkTo) return back("/login?google=state");
      const other = store.userByGoogleSub(g.sub);
      if (other && other.id !== me.id) return back("/account?google=taken#profile");
      store.updateUser(me.id, { googleSub: g.sub, googleLinkedAt: Date.now() });
      mod.audit(me.email, "account-google", me.email, "connected", { userId: me.id });
      return back("/account?google=connected#profile");
    }
    const e = auth.normalizeEmail(g.email);
    if (!e || e.endsWith("@test.invalid")) return back("/login?google=failed");
    const r = auth.signInWithGoogle({ ...g, email: e }, req);
    if (r.blocked) return back("/login?blocked=1");
    if (r.isNew) mod.audit(r.user.email, "account-create", r.user.email, "via Google", { userId: r.user.id });
    if (r.linkedGoogle) mod.audit(r.user.email, "account-google", r.user.email, "connected at sign-in", { userId: r.user.id });
    mod.audit(r.user.email, "login", r.user.email, "Google", { userId: r.user.id });
    store.updateUser(r.user.id, { lastLoginAt: Date.now() });
    const next = safeNext(g.next);
    res.writeHead(302, { location: next && !(r.isNew && next === "/dashboard") ? next : r.isNew ? WELCOME : "/dashboard",
      "set-cookie": [auth.sessionCookie(r.sid), google.clearCookie()], "cache-control": "no-store", "referrer-policy": "no-referrer" });
    return res.end();
  }
  // Admin war als Test-Nutzer unterwegs: zurück in die eigene Sitzung
  if (p === "/auth/return" && req.method === "POST") {
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    const parked = auth.parkedAdmin(req), who = auth.identify(req);
    if (!parked || !isAdmin(parked.user) || parked.user.blocked) return json(res, 403, { error: "Please sign in again." }, { "set-cookie": auth.clearAdminCookie() });
    if (who && who.user.test) auth.logout(req); // Sitzung des Test-Accounts beenden
    return json(res, 200, { ok: true, next: "/admin#users" }, { "set-cookie": [auth.sessionCookie(parked.sid), auth.clearAdminCookie()] });
  }

  // ----- Öffentliche API -----
  if (p === "/api/plans" && req.method === "GET") return json(res, 200, BETA ? { plans: { free: planOverview().free }, beta: true } : { plans: planOverview(), prices: PRICE_TEXT, beta: false }); // Planvergleich auf der Startseite
  if (p === "/api/discover" && req.method === "GET") {
    // Sortieren und Filtern (Discover-Seite): sort=popular|playing|new (ohne: zuletzt aktualisiert), tag, type, q, offset
    const sort = url.searchParams.get("sort") || "";
    let tag = (url.searchParams.get("tag") || "").toLowerCase().trim().replace(/^#\s*/, "");
    const type = url.searchParams.get("type") || "";
    let q = (url.searchParams.get("q") || "").toLowerCase().trim().slice(0, 60);
    // Suche nach "#tag" = genau dieser Tag (wie der Tag-Filter); sonst durchsucht q Titel, Beschreibung und Tags
    if (q.startsWith("#")) { const t = q.replace(/^#\s*/, "").trim(); if (t && !tag) tag = t; q = ""; }
    const offset = Math.max(0, Math.min(10000, parseInt(url.searchParams.get("offset"), 10) || 0)), PAGE = 48;
    let list = store.publicGames().filter(g => !mod.offlineReason(g)).filter(g => { const o = store.userById(g.ownerId); return !(o && o.blocked); });
    // Beliebt: Likes zählen viel, dazu Aufrufe und Raum-Beitritte der letzten 7 Tage, neue Spiele bekommen etwas Rückenwind
    const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10), scores = new Map();
    const popScore = (g) => {
      if (scores.has(g.id)) return scores.get(g.id);
      let plays = 0; for (const [d, v] of Object.entries(store.statsOf(g.id))) if (d >= since) plays += (v.plays || 0) + (v.joins || 0);
      const ageDays = (Date.now() - (g.createdAt || 0)) / 86400000, sc = Object.keys(store.likesOf(g.id)).length * 5 + plays + Math.max(0, 14 - ageDays);
      scores.set(g.id, sc); return sc;
    };
    // Beliebte Tags (Chips auf Discover): je Spiel 10 Punkte plus dessen Beliebtheit, damit gespielte Tags vor bloß häufigen stehen
    const tagCounts = {}, tagPop = {};
    for (const g of list) for (const t of g.tags || []) { tagCounts[t] = (tagCounts[t] || 0) + 1; tagPop[t] = (tagPop[t] || 0) + 10 + popScore(g); }
    if (tag) list = list.filter(g => (g.tags || []).includes(tag));
    if (type === "multiplayer" || type === "singleplayer") list = list.filter(g => typeOf(g) === type);
    if (q) list = list.filter(g => (g.title + " " + (g.description || "") + " " + (g.tags || []).join(" ")).toLowerCase().includes(q));
    if (sort === "new") list.sort((a, b) => b.createdAt - a.createdAt);
    if (sort === "playing") list.sort((a, b) => ((relay.gameStats(b.id) || {}).players || 0) - ((relay.gameStats(a.id) || {}).players || 0) || b.updatedAt - a.updatedAt);
    if (sort === "popular") list.sort((a, b) => popScore(b) - popScore(a) || b.updatedAt - a.updatedAt);
    // Boost: oben, aber nur in der ungefilterten Hauptliste (beliebt / Standard), nie beim Suchen
    const order = !tag && !q && !type && (sort === "" || sort === "popular") ? perks.discoverOrder(list) : { games: list, boosted: new Set() };
    const topTags = Object.entries(tagCounts).sort((a, b) => tagPop[b[0]] - tagPop[a[0]] || b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10).map(([t, n]) => ({ tag: t, games: n }));
    return json(res, 200, { total: order.games.length, offset, more: order.games.length > offset + PAGE, tags: topTags, games: order.games.slice(offset, offset + (sort || tag || q || type || offset ? PAGE : 100)).map(g => {
      const v = gameView(g, req), owner = store.userById(g.ownerId);
      return { id: v.id, title: v.title, description: v.description, tags: v.tags, jams: v.jams, url: v.url, page: v.page, cover: v.cover, likes: v.likes, comments: v.comments,
        type: v.type, by: owner && owner.handle && !owner.blocked ? owner.handle : null, byAvatar: owner && owner.handle && !owner.blocked ? avatars.url(owner) : null, ...(owner && owner.official ? { official: true } : {}), views: v.views, live: v.live, updatedAt: v.updatedAt,
        pro: v.pro, ...(order.boosted.has(g.id) ? { boosted: true } : {}) };
    }) });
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
  // Galerie (lib/media.js): wie Titelbilder nur für sichtbare Spielseiten; Videos mit Range, damit Spulen geht
  const mdm = p.match(/^\/media\/([a-z0-9]+)\/([a-z0-9.-]{1,40})$/);
  if (mdm && (req.method === "GET" || req.method === "HEAD")) {
    const g = store.gameById(mdm[1]);
    const f = g && pageVisible(g, viewer(req)) ? media.file(g.id, mdm[2]) : null;
    if (!f) { res.writeHead(404); return res.end(); }
    const head = { "content-type": f.type, "cache-control": "public, max-age=86400", "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "accept-ranges": "bytes" };
    const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    let start = 0, end = f.size - 1, status = 200;
    if (rg && (rg[1] || rg[2])) {
      if (rg[1]) { start = +rg[1]; if (rg[2]) end = Math.min(+rg[2], f.size - 1); } else start = Math.max(0, f.size - +rg[2]);
      if (start > end || start >= f.size) { res.writeHead(416, { "content-range": `bytes */${f.size}` }); return res.end(); }
      status = 206; head["content-range"] = `bytes ${start}-${end}/${f.size}`;
    }
    head["content-length"] = end - start + 1;
    res.writeHead(status, head);
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(f.path, { start, end }).on("error", () => res.destroy()).pipe(res);
  }
  // Profilbilder (lib/avatar.js): nur das aktuelle Bild eines sichtbaren Profils
  const avm = p.match(/^\/avatars\/([A-Za-z0-9_]{1,40})\/([a-z0-9.-]{1,40})$/);
  if (avm && req.method === "GET") {
    const img = avatars.read(avm[1], avm[2]);
    if (!img) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": img.type, "cache-control": "public, max-age=86400", "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" });
    return res.end(img.data);
  }
  const gp = p.match(/^\/api\/page\/game\/([a-z0-9-]+)(\/comments|\/like|\/follow)?$/);
  if (gp) {
    const found = findGame(gp[1]), game = found && found.game, me = viewer(req);
    if (!game || !pageVisible(game, me)) return fail(res, 404, "This game doesn't exist (anymore).");
    if (!gp[2] && req.method === "GET") return json(res, 200, gamePage(game, req, me));
    if (gp[2] === "/comments" && req.method === "GET") return json(res, 200, community.listComments(game, me));
    if (req.method === "POST") {
      if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
      if (!me) return fail(res, 401, "Sign in to do that.");
      const b = await readJson(req);
      if (gp[2] === "/like") {
        const was = community.likeInfo(game.id, me).liked, r = community.setLike(me, game, b.on !== false);
        if (!was && r.liked) tellInbox(() => inbox.liked(game, me));
        return json(res, 200, r);
      }
      if (gp[2] === "/comments") { const c = community.addComment(me, game, { text: b.text, parentId: b.parentId }); tellInbox(() => inbox.commented(c, game, me)); return json(res, 201, community.listComments(game, me)); }
      if (gp[2] === "/follow") {
        if (!allow("follow:" + me.id, 60, 60 * 1000)) return fail(res, 429, "Slow down a little, then try again.");
        if (game.ownerId === me.id) return fail(res, 400, "This is your own game.");
        inbox.setFollow(me, { gameId: game.id }, b.on !== false);
        return json(res, 200, { following: inbox.isFollowing(me, { gameId: game.id }), followers: inbox.followerCount({ gameId: game.id }) });
      }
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
  const up = p.match(/^\/api\/page\/user\/([A-Za-z0-9_]{1,40})(\/follow)?$/);
  if (up && up[2] && req.method === "POST") { // Erstellern folgen (Glocke: neue Spiele)
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    const u = store.userByHandle(up[1]), me = viewer(req);
    if (!community.publicUser(u)) return fail(res, 404, "This profile doesn't exist.");
    if (!me) return fail(res, 401, "Sign in to do that.");
    if (!allow("follow:" + me.id, 60, 60 * 1000)) return fail(res, 429, "Slow down a little, then try again.");
    const b = await readJson(req);
    inbox.setFollow(me, { userId: u.id }, b.on !== false);
    return json(res, 200, { following: inbox.isFollowing(me, { userId: u.id }), followers: inbox.followerCount({ userId: u.id }) });
  }
  if (up && !up[2] && req.method === "GET") {
    const u = store.userByHandle(up[1]), pub = community.publicUser(u);
    if (!pub) return fail(res, 404, "This profile doesn't exist.");
    const me = viewer(req);
    // Profil-Darstellung (Konto > Profile): ausgeblendete Spiele weg, angeheftetes Spiel zuerst
    const hidden = new Set(u.hiddenGames || []);
    const list = store.gamesByOwner(u.id).filter(g => g.visibility === "public" && pageVisible(g, null) && !hidden.has(g.id))
      .sort((a, b) => (b.id === u.pinnedGame) - (a.id === u.pinnedGame));
    return json(res, 200, { ...pub, pro: !BETA && perks.isPro(u), me: !!me && me.id === u.id, signedIn: !!me,
      following: inbox.isFollowing(me, { userId: u.id }), followers: inbox.followerCount({ userId: u.id }), games: list.map(g => { const v = gameView(g, req);
      return { ...(g.id === u.pinnedGame ? { pinned: true } : {}), id: v.id, title: v.title, description: v.description, page: v.page, url: v.url, cover: v.cover, likes: v.likes, comments: v.comments, type: v.type, views: v.views, live: v.live }; }) });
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
  // Seite "Make your own": was für ein Spiel als Vorbild dient (Beschreibung nur bei öffentlichen Spielen)
  const mk = req.method === "GET" && p.match(/^\/api\/make\/([a-z0-9-]+)$/);
  if (mk) {
    const found = findGame(mk[1]), game = found && found.game;
    if (!game || mod.offlineReason(game)) return fail(res, 404, "This game doesn't exist (anymore).");
    const pub = game.visibility === "public";
    metrics.madeOwnView();
    return json(res, 200, { id: game.id, title: game.title, type: kindOf(game).type, uses: blocksOf(game).map(b => BLOCK_LABELS[b] || b),
      description: pub ? game.description || "" : "", tags: pub ? game.tags || [] : [], url: pub ? gameUrl(game, req) : null, page: pub ? pageUrl(game, req) : null });
  }
  // Feedback und Support (lib/feedback.js): mit oder ohne Konto, landet in Admin > Feedback
  if (p === "/api/feedback" && req.method === "POST") {
    if (req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    if (!allow("feedback:" + ip, 10, 3600 * 1000)) return fail(res, 429, "Thanks! You've sent a lot of feedback this hour. Please try again later.");
    try {
      const f = feedback.submit(viewer(req), await readJson(req));
      mod.notify("feedback", `${feedback.KINDS[f.kind]} from ${f.email || "someone without an account"}: ${f.text.slice(0, 200)}`, { feedbackId: f.id });
      return json(res, 201, { ok: true });
    } catch (e) { return fail(res, e.status || 400, e.message); }
  }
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
    // Kopfzeile auf jeder Seite fragt "wer bin ich?" mit ?optional: abgemeldet 204 statt 401, sonst steht bei jedem
    // Besucher ohne Konto ein roter Fehler in der Browser-Konsole.
    if (!who && p === "/api/me" && req.method === "GET" && url.searchParams.has("optional")) { res.writeHead(204, { "cache-control": "no-store" }); return res.end(); }
    if (!who) return fail(res, 401, "Not signed in.");
    // Schutz gegen fremde Seiten, die mit dem Cookie des Nutzers Anfragen auslösen (CSRF)
    if (who.via === "cookie" && req.method !== "GET" && req.headers["x-requested-with"] !== "app") return fail(res, 403, "Request rejected.");
    const user = who.user;
    if (user.blocked) return fail(res, 403, "Your account is blocked.");
    metrics.seen(user);

    if (p.startsWith("/api/admin/")) {
      if (!isAdmin(user) || who.via !== "cookie") return fail(res, 403, "Admins only.");
      return handleAdmin(req, res, p, user, url);
    }

    if (p === "/api/me" && req.method === "GET") {
      return json(res, 200, { id: user.id, email: user.email, role: user.role, isAdmin: isAdmin(user), plan: user.plan, apiKeyHint: user.apiKeyHint || null,
        handle: user.handle || null, avatar: avatars.url(user), bio: user.bio || "", links: user.links || {}, google: { enabled: google.enabled, connected: !!user.googleSub }, hiddenGames: user.hiddenGames || [], pinnedGame: user.pinnedGame || null,
        createdAt: user.createdAt || null, adminEmail: CONFIG.adminEmails.includes(user.email),
        newsletter: !!user.newsletter, unread: inbox.unreadCount(user), notifyPrefs: inbox.prefsOf(user), official: !!user.official, limits: userLimits(user), billing: billing.infoFor(user), onboarding: onboardingOf(user), test: !!user.test, viewAs: viewAsOf(req, user), beta: BETA, proInterest: !!user.proInterestAt, planLabel: beta.planLabel(user.plan, { beta: BETA }) });
    }
    // Glocke (lib/inbox.js): Liste, als gelesen markieren, Einstellungen, wem man folgt
    if (p === "/api/notifications" && req.method === "GET") return json(res, 200, inbox.list(user));
    if (p === "/api/notifications/seen" && req.method === "POST") { inbox.markSeen(user); return json(res, 200, { ok: true }); }
    if (p === "/api/notifications/settings" && req.method === "PUT") return json(res, 200, { notifyPrefs: inbox.setPrefs(user, await readJson(req)) });
    if (p === "/api/following" && req.method === "GET") return json(res, 200, inbox.followingOf(user));
    if (p === "/api/following" && req.method === "DELETE") { // Entfolgen aus der Kontoseite: { game: id } oder { user: name }
      const b = await readJson(req);
      if (b.game) inbox.setFollow(user, { gameId: String(b.game) }, false);
      else if (b.user) { const u = store.userByHandle(String(b.user)); if (u) inbox.setFollow(user, { userId: u.id }, false); }
      return json(res, 200, inbox.followingOf(user));
    }
    // E-Mail-Adresse ändern: Link an die neue Adresse, geändert wird erst beim Klick (lib/auth.js requestEmailChange)
    if (p === "/api/me/email-change" && req.method === "POST") {
      if (who.via !== "cookie") return fail(res, 403, "Only in the browser.");
      if (user.test) return fail(res, 400, "Test accounts have no real email address.");
      if (CONFIG.adminEmails.includes(user.email)) return fail(res, 409, "This is a platform admin account (ADMIN_EMAILS). Change the address there.");
      const b = await readJson(req);
      const e = auth.normalizeEmail(b.email);
      if (!e) return fail(res, 400, "Please enter a valid email address.");
      if (e === user.email) return fail(res, 400, "That's already your email address.");
      if (e.endsWith("@test.invalid")) return fail(res, 400, "Please enter a real email address.");
      if (store.userByEmail(e)) return fail(res, 409, "This email address already belongs to another account.");
      if (!allow("email-change:" + user.id, 5, 3600 * 1000)) return fail(res, 429, "Too many tries. Please wait an hour.");
      let link;
      try { link = await auth.requestEmailChange(user, e, appUrl(req)); }
      catch (err) { log.error("Mailversand fehlgeschlagen", { err: { message: err.message } }); return fail(res, 502, "We couldn't send the email right now. Please try again in a minute."); }
      mod.audit(user.email, "account-email-request", user.email, `→ ${e}`, { userId: user.id });
      return json(res, 200, { ok: true, sentTo: e, ...(CONFIG.devMode ? { devLink: link } : {}) });
    }
    // E-Mail-Einstellungen: Newsletter an/aus (Dashboard, Onboarding)
    if (p === "/api/me/email" && (req.method === "PUT" || req.method === "PATCH")) {
      const b = await readJson(req);
      if (typeof b.newsletter !== "boolean") return fail(res, 400, "Send { newsletter: true } or { newsletter: false }.");
      const u = comms.setNewsletter(user, b.newsletter, String(b.via || "dashboard").slice(0, 30));
      return json(res, 200, { newsletter: !!u.newsletter });
    }
    // ----- Datenschutz und Sicherheit im Konto: Geräte, Datenexport, Account löschen (nur im Browser) -----
    if (p.startsWith("/api/me/") && /^\/api\/me\/(sessions|export|delete|google)/.test(p) && who.via !== "cookie") return fail(res, 403, "Only in the browser.");
    // Google-Anmeldung trennen: danach geht nur noch der Mail-Link (der immer funktioniert)
    if (p === "/api/me/google" && req.method === "DELETE") {
      if (user.googleSub) { store.updateUser(user.id, { googleSub: null, googleLinkedAt: null }); mod.audit(user.email, "account-google", user.email, "disconnected", { userId: user.id }); }
      return json(res, 200, { ok: true, google: { enabled: google.enabled, connected: false } });
    }
    if (p === "/api/me/sessions" && req.method === "GET") return json(res, 200, { sessions: auth.sessionsOf(user.id, who.sessionId) });
    if (p === "/api/me/sessions/sign-out-others" && req.method === "POST") {
      const n = auth.endAllSessions(user.id, who.sessionId);
      mod.audit(user.email, "account-sessions-end", user.email, `${n} other devices`, { userId: user.id });
      return json(res, 200, { ended: n, sessions: auth.sessionsOf(user.id, who.sessionId) });
    }
    const sesm = p.match(/^\/api\/me\/sessions\/([a-f0-9]{16})$/);
    if (sesm && req.method === "DELETE") {
      if (!auth.endSession(user.id, sesm[1])) return fail(res, 404, "This device is already signed out.");
      mod.audit(user.email, "account-session-end", user.email, "", { userId: user.id });
      const self = sesm[1] === who.sessionId;
      return json(res, 200, { ok: true, signedOut: self, sessions: self ? [] : auth.sessionsOf(user.id, who.sessionId) }, self ? { "set-cookie": auth.clearCookie() } : {});
    }
    if (p === "/api/me/export" && req.method === "GET") {
      if (!allow("export:" + user.id, 5, 3600 * 1000)) return fail(res, 429, "You can export your data 5 times per hour. Please try again later.");
      mod.audit(user.email, "account-export", user.email, "", { userId: user.id });
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { "content-type": "application/gzip", "content-disposition": `attachment; filename="hostjam-export-${day}.tar.gz"`, "cache-control": "no-store" });
      const stream = account.exportArchive(user, { currentSession: who.sessionId });
      stream.on("error", (e) => { log.error("Datenexport fehlgeschlagen", { err: { message: e.message } }); res.destroy(e); });
      return stream.pipe(res);
    }
    if (p === "/api/me/delete" && req.method === "POST") {
      const b = await readJson(req);
      if (String(b.confirm || "").trim().toLowerCase() !== user.email) return fail(res, 400, "Type your email address to confirm.");
      if (CONFIG.adminEmails.includes(user.email)) return fail(res, 409, "This is a platform admin account (ADMIN_EMAILS). Remove it there first.");
      try { await billing.cancelForDeletion(user); } catch (e) { if (e instanceof BillingError) return fail(res, e.status, e.message); throw e; }
      avatars.remove(user.id);
      const r = account.deleteAccount(user);
      return json(res, 200, { ok: true, ...r }, { "set-cookie": [auth.clearCookie(), auth.clearAdminCookie()] });
    }
    // Pro-Abo: Bezahlseite öffnen und Abo verwalten (nur im Browser, lib/billing.js)
    if ((p === "/api/billing/checkout" || p === "/api/billing/portal") && req.method === "POST") {
      if (who.via !== "cookie") return fail(res, 403, "Only in the browser.");
      if (!allow("billing:" + user.id, 10, 10 * 60 * 1000)) return fail(res, 429, "Too many tries. Please wait a few minutes.");
      try {
        if (p === "/api/billing/checkout") return json(res, 200, await billing.checkout(user, String((await readJson(req)).interval || ""), appUrl(req)));
        return json(res, 200, await billing.portal(user, appUrl(req)));
      } catch (e) { if (e instanceof BillingError) return fail(res, e.status, e.message); throw e; }
    }
    // Beta: "Notify me" beim Hinweis auf kommende Funktionen. Einmal pro Account gezählt (Beta-Metriken), ohne Mail-Pflicht.
    if (p === "/api/pro-interest" && req.method === "POST") {
      if (!user.proInterestAt) store.updateUser(user.id, { proInterestAt: Date.now() });
      return json(res, 200, { ok: true, proInterest: true });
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
    // Profilbild: eigenes Bild (PUT, Bilddatei als Body, im Browser quadratisch zugeschnitten), zurück zum Pixel-Avatar (DELETE)
    if (p === "/api/me/avatar" && (req.method === "PUT" || req.method === "DELETE")) {
      if (who.via !== "cookie") return fail(res, 403, "Only in the browser.");
      if (req.method === "DELETE") { avatars.remove(user.id); return json(res, 200, { avatar: null }); }
      if (!allow("avatar:" + user.id, 20, 3600 * 1000)) return fail(res, 429, "Too many uploads. Please try again later.");
      let img;
      try { img = await readBody(req, COMMUNITY.avatarMaxBytes + 1024); } catch (e) { if (e.status === 413) throw new CommunityError(413, `The picture can be at most ${COMMUNITY.avatarMaxBytes / 1024} KB.`); throw e; }
      const u = avatars.upload(user, img);
      mod.audit(user.email, "avatar-upload", u.handle ? "@" + u.handle : user.email, "", { userId: user.id });
      return json(res, 200, { avatar: avatars.url(u), hasPicture: true });
    }
    // Öffentliches Profil: Benutzername (auch Profil-Adresse /u/<name>) und kurze Info; die E-Mail bleibt privat
    if (p === "/api/profile" && req.method === "PUT") {
      if (who.via !== "cookie") return fail(res, 403, "Only in the browser.");
      const b = await readJson(req);
      const u = community.updateProfile(user, { handle: b.handle, bio: b.bio, hiddenGames: b.hiddenGames, pinnedGame: b.pinnedGame, links: b.links });
      return json(res, 200, { handle: u.handle, avatar: avatars.url(u), bio: u.bio || "", links: u.links || {}, hiddenGames: u.hiddenGames || [], pinnedGame: u.pinnedGame || null });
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
    // Galerie der Spielseite: hochladen (PUT, Datei als Body), Reihenfolge (PATCH { order }), entfernen (DELETE …/<id>).
    // Entfernen darf auch das Team (Moderation, im Audit-Log); Hochladen nur der Ersteller.
    const mgm = p.match(/^\/api\/games\/([a-z0-9]+)\/media(?:\/([a-f0-9]{10}))?$/);
    if (mgm) {
      if (mgm[2] && req.method === "DELETE" && isAdmin(user)) {
        const g = store.gameById(mgm[1]);
        if (!g) return fail(res, 404, "Game not found.");
        const m = media.remove(g, mgm[2]);
        if (g.ownerId !== user.id) mod.audit(user.email, "game-media-remove", g.id, `${g.title} · ${m.kind} ${m.file}`, { gameId: g.id, userId: g.ownerId });
        return json(res, 200, { media: media.view(store.gameById(g.id)) });
      }
      const game = games.owned(user, mgm[1]);
      if (!mgm[2] && req.method === "PUT") {
        if (!allow("media:" + user.id, 40, 3600 * 1000)) return fail(res, 429, "Too many uploads. Please try again later.");
        let buf;
        try { buf = await readBody(req, COMMUNITY.mediaVideoMaxBytes + 1024); } catch (e) { if (e.status === 413) throw new CommunityError(413, `A video can be at most ${COMMUNITY.mediaVideoMaxBytes / 1048576} MB, a picture ${COMMUNITY.mediaImageMaxBytes / 1048576} MB.`); throw e; }
        const g = media.upload(game, buf);
        mod.audit(user.email, "game-media-upload", game.id, `${game.title} · ${g.media[g.media.length - 1].kind} · ${Math.round(buf.length / 1024)} KB`, { userId: user.id, gameId: game.id });
        return json(res, 200, gameView(g, req));
      }
      if (!mgm[2] && req.method === "PATCH") { const b = await readJson(req); return json(res, 200, gameView(media.reorder(game, b.order), req)); }
      if (mgm[2] && req.method === "DELETE") { media.remove(game, mgm[2]); return json(res, 200, gameView(store.gameById(game.id), req)); }
    }
    if (p === "/api/key" && req.method === "POST") {
      if (who.via !== "cookie") return fail(res, 403, "New keys can only be created in the dashboard.");
      mod.audit(user.email, "api-key", user.email, "new key", { userId: user.id });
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
      const game = games.publish(user, input, { title: url.searchParams.get("title") || input.title, visibility: url.searchParams.get("visibility") || input.visibility, address: url.searchParams.get("address") || input.address || undefined, via: who.via === "cookie" ? "dashboard" : "api" });
      return json(res, 201, gameView(game, req));
    }
    // Bestenlisten eines eigenen Spiels ansehen und zurücksetzen
    const lbm = p.match(/^\/api\/games\/([a-z0-9]+)\/leaderboards(?:\/([A-Za-z0-9_-]{1,32})(?:\/entries\/([^/]{1,200}))?)?$/);
    if (lbm) {
      const game = games.owned(user, lbm[1]);
      if (lbm[3] && req.method === "DELETE") {
        let key; try { key = decodeURIComponent(lbm[3]); } catch { return json(res, 400, { error: "Invalid entry." }); }
        try { leaderboards.removeEntry(game.id, lbm[2], key); } catch (e) { if (e.status) return json(res, e.status, { error: e.message }); throw e; }
        return json(res, 200, { ok: true });
      }
      if (!lbm[2] && req.method === "GET") return json(res, 200, { leaderboards: leaderboards.list(game.id), limits: leaderboards.limits(game.id) });
      if (lbm[2] && req.method === "DELETE") { leaderboards.reset(game.id, lbm[2]); return json(res, 200, { ok: true }); }
    }
    // Fehlerprotokoll eines eigenen Spiels: ansehen und leeren
    const erm = p.match(/^\/api\/games\/([a-z0-9]+)\/errors$/);
    if (erm) {
      const game = games.owned(user, erm[1]);
      if (req.method === "GET") return json(res, 200, { errors: gameErrors.list(game.id) });
      if (req.method === "DELETE") { gameErrors.clear(game.id); return json(res, 200, { ok: true }); }
    }
    // Pro: Boost auf Discover (POST startet, GET zeigt den Stand) und Statistik der letzten 30 Tage
    const bm = p.match(/^\/api\/games\/([a-z0-9]+)\/(boost|stats)$/);
    if (bm) {
      const game = games.owned(user, bm[1]);
      if (bm[2] === "stats" && req.method === "GET") {
        if (!perks.perksOf(user).stats) return fail(res, 403, beta.proOnly("Stats", { beta: BETA }));
        return json(res, 200, perks.statsFor(game.id));
      }
      if (bm[2] === "boost" && req.method === "GET") return json(res, 200, { boost: perks.boostInfo(user, game) });
      if (bm[2] === "boost" && req.method === "POST") {
        const b = await readJson(req).catch(() => ({}));
        const r = perks.boost(user, game, { move: !!(b && b.move) });
        if (r.error) return fail(res, r.error[0], r.error[1]);
        log(r.moved ? `Boost umgelegt: ${r.moved.from} -> ${game.id} von ${user.email}` : `Boost: ${game.id} von ${user.email}`);
        return json(res, 200, r);
      }
    }
    // Privates Spiel: neuen geheimen Link erzeugen. Der alte gilt sofort nicht mehr, laufende Lobbys werden getrennt.
    const km = p.match(/^\/api\/games\/([a-z0-9]+)\/access-key$/);
    if (km && req.method === "POST") {
      const saved = games.resetAccessKey(user, km[1]);
      relay.closeGame(saved.id);
      mod.audit(user.email, "game-visibility", saved.id, `${saved.title} · new private link`, { userId: user.id, gameId: saved.id });
      return json(res, 200, gameView(saved, req));
    }
    // Einspruch gegen eine Moderationsentscheidung (offline wegen Meldungen, angehalten, gesperrt): einmal pro Entscheidung.
    // Ein Mensch liest ihn (Admin > Games); der Ersteller bekommt die Antwort per Mail (DSA: Beschwerdeweg für Hosting-Dienste).
    const apm = p.match(/^\/api\/games\/([a-z0-9]+)\/appeal$/);
    if (apm && req.method === "POST") {
      const game = games.owned(user, apm[1]);
      if (!game.status || game.status === "active") return fail(res, 400, "This game is online. There is nothing to appeal.");
      if (game.appeal && game.appeal.statusAt === game.statusAt) return fail(res, 409, "You already appealed this decision. We'll email you the answer.");
      const b = await readJson(req);
      const text = cleanMultiline(b.text, 1001);
      if (text.length < 10) return fail(res, 400, "Please tell us in a sentence or two why the decision is wrong.");
      if (text.length > 1000) return fail(res, 400, "Please keep it under 1000 characters.");
      store.updateGame(game.id, { appeal: { text, at: Date.now(), statusAt: game.statusAt, status: "open" } });
      mod.audit(user.email, "game-appeal", game.id, `${game.title} · ${text.slice(0, 200)}`, { userId: user.id, gameId: game.id });
      mod.notify("appeal", `Appeal for “${game.title}”: ${text.slice(0, 300)}`, { gameId: game.id });
      return json(res, 200, gameView(store.gameById(game.id), req));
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
        const merge = input.html !== undefined && input.files === undefined && !input.zip || url.searchParams.get("merge") === "1" || (input.edits && input.files === undefined && !input.zip);
        const saved = games.update(user, game.id, { html: input.html, files: input.files, zip: input.zip, removeFiles: input.removeFiles, edits: input.edits, replaceAll: !merge });
        return json(res, 200, gameView(saved, req));
      }
      if (req.method === "PATCH") {
        const b = await readJson(req);
        // Spiel-Einstellungen ("Game settings"). null = zurück zur Vorlage. Alte Customize-Schalter (ui) werden übersetzt.
        const wanted = b.settings !== undefined ? b.settings : b.ui !== undefined ? (b.ui === null ? null : gameSettings.fromUi(sanitizeUi(b.ui)) || {}) : undefined;
        if (wanted !== undefined) {
          try { saveSettings(user, game, wanted); } catch (e) { if (e instanceof GameError) return fail(res, e.status, e.message); throw e; }
        }
        if (b.commentsOff !== undefined) store.updateGame(game.id, { commentsOff: !!b.commentsOff });
        const hide = b.hideBanner !== undefined ? b.hideBanner : b.hideMakeYourOwn; // hideMakeYourOwn: alter Name, gleiche Bedeutung
        if (hide !== undefined) {
          if (hide && !perks.perksOf(user).hideBanner) return fail(res, 403, beta.proOnly(`Removing the ${CONFIG.siteName} banner`, { beta: BETA }));
          store.updateGame(game.id, { hideBanner: !!hide, hideMakeYourOwn: undefined });
        }
        if (b.title === undefined && b.visibility === undefined && b.description === undefined && b.tags === undefined) return json(res, 200, gameView(store.gameById(game.id), req));
        return json(res, 200, gameView(games.update(user, game.id, { title: b.title, visibility: b.visibility, description: b.description, tags: b.tags }), req));
      }
      if (req.method === "DELETE") {
        store.deleteGame(game.id);
        mod.audit(user.email, "game-delete-own", game.id, game.title, { userId: user.id, gameId: game.id });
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
  // ----- Browser melden fremde Server eines Spiels (Report-Only-Richtlinie, lib/netguard.js): POST /g/<id>/_net -----
  // Nur Beobachtung: Liste der Hosts im Admin und auf der Spielseite. Meldungen lassen sich fälschen, deshalb nie offline nehmen.
  const net = p.match(/^\/g\/([a-z0-9]+)\/_net$/);
  if (net) {
    if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); return res.end(); }
    let body = null;
    if (allow(`net:${ip}`, 30, 60 * 1000)) { try { body = JSON.parse((await readBody(req, 8 * 1024)).toString("utf8")); } catch { body = null; } }
    const game = body && store.gameById(net[1]);
    if (game) netLog.record(game, body);
    res.writeHead(204); return res.end();
  }
  // ----- JavaScript-Fehler eines Spiels (host.js meldet sie, lib/game-errors.js): POST /g/<id>[/~schlüssel]/_err -----
  // Nur für den Ersteller sichtbar (Edit-Seite, test_game). Text/plain ohne CORS-Vorab-Anfrage, Antwort immer 204.
  const er = p.match(/^\/g\/([a-z0-9-]+)(?:\/~([a-z0-9]{1,64}))?\/_err$/);
  if (er) {
    if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); return res.end(); }
    const found = findGame(er[1]), game = found && found.game;
    if (game && accessOk(game, er[2]) && allow(`err:${ip}`, 20, 60 * 1000) && allow(`errg:${game.id}`, 300, 60 * 60 * 1000)) {
      let body = null; try { body = JSON.parse((await readBody(req, 4 * 1024)).toString("utf8")); } catch { body = null; }
      // "test" nur mit gültiger Marke eines Testlaufs (sonst fälschbar). Neue Fehler-Gruppen pro IP begrenzen, damit viele
      // erfundene Meldungen das Protokoll nicht füllen; echte Testläufe des Erstellers sind davon ausgenommen.
      if (body && typeof body === "object") {
        const t = body.test;
        body.test = !!(t && typeof t === "object" && typeof t.room === "string" && typeof t.token === "string" && testRuns.roomOk(game.id, t.room, t.token));
        gameErrors.record(game.id, body, req.headers["user-agent"], () => body.test || allow(`errnew:${ip}:${game.id}`, 10, 60 * 60 * 1000));
      }
    }
    res.writeHead(204, { "access-control-allow-origin": "*" }); return res.end();
  }
  // ----- Spiel-Token für die Bestenliste (vom SDK beim Start geholt): /g/<id>/_lbrun -----
  const lbr = p.match(/^\/g\/([a-z0-9-]+)(?:\/~([a-z0-9]{1,64}))?\/_lbrun$/);
  if (lbr) {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." }, cors);
    const found = findGame(lbr[1]), game = found && found.game;
    if (!reachable(game) || !accessOk(game, lbr[2])) return json(res, 404, { error: "This game doesn't exist (anymore)." }, cors);
    if (!blocksOf(game).includes("leaderboard")) return json(res, 403, { error: "This game doesn't use a leaderboard. Upload a version that calls Multiplayer.leaderboard()." }, cors);
    if (!allow(`lbrun:${ip}`, 60, 60 * 1000)) return json(res, 429, { error: "Too many requests." }, cors);
    return json(res, 200, { run: leaderboards.run(game.id) }, cors);
  }
  // ----- Ereignisse für die Punkte-Regeln (vom SDK, lb.event): /g/<id>/_lbev, Body { run, events: { star: 3 } } -----
  const lbe = p.match(/^\/g\/([a-z0-9-]+)(?:\/~([a-z0-9]{1,64}))?\/_lbev$/);
  if (lbe) {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." }, cors);
    const found = findGame(lbe[1]), game = found && found.game;
    if (!reachable(game) || !accessOk(game, lbe[2])) return json(res, 404, { error: "This game doesn't exist (anymore)." }, cors);
    if (!blocksOf(game).includes("leaderboard")) return json(res, 403, { error: "This game doesn't use a leaderboard. Upload a version that calls Multiplayer.leaderboard()." }, cors);
    if (!allow(`lbev:${ip}`, 240, 60 * 1000)) return json(res, 429, { error: "Too many events. Send them together (the SDK does this)." }, cors);
    try {
      const b = await readJson(req);
      const d = leaderboards.verifyRun(game.id, b.run);
      const r = scoring.events(game.id, d, b.events);
      return json(res, r.error ? 400 : 200, r.error ? { error: r.error } : r, cors);
    } catch (e) { if (e.status) return json(res, e.status, { error: e.message }, cors); throw e; }
  }
  // ----- Bestenliste eines Spiels (vom Spiel aus, ohne Account): /g/<id>/_lb/<board> -----
  // Spiele laufen in der Sandbox (Origin "null"), deshalb CORS für alle; ohne Cookies, nur öffentliche Daten.
  const lb = p.match(/^\/g\/([a-z0-9-]+)(?:\/~([a-z0-9]{1,64}))?\/_lb\/([A-Za-z0-9_-]{1,32})$/);
  if (lb) {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type" };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const found = findGame(lb[1]), game = found && found.game;
    if (!reachable(game) || !accessOk(game, lb[2])) return json(res, 404, { error: "This game doesn't exist (anymore)." }, cors);
    // Bestenlisten nur für Spiele, die den Baustein nutzen (erkannt beim Upload)
    if (!blocksOf(game).includes("leaderboard")) return json(res, 403, { error: "This game doesn't use a leaderboard. Upload a version that calls Multiplayer.leaderboard()." }, cors);
    try {
      if (req.method === "GET") {
        if (!allow(`lbget:${ip}`, 120, 60 * 1000)) return json(res, 429, { error: "Too many requests." }, cors);
        return json(res, 200, leaderboards.top(game.id, lb[3], Number(url.searchParams.get("limit")) || 10, url.searchParams.get("room")), cors);
      }
      if (req.method === "POST") {
        if (!allow(`lb:${ip}:${game.id}`, leaderboards.limits(game.id).submitsPerMin, 60 * 1000)) return json(res, 429, { error: "Too many scores. Try again in a minute." }, cors);
        const b = await readJson(req);
        return json(res, 200, leaderboards.submit(game.id, lb[3], { name: b.name, score: b.score, order: b.order, room: url.searchParams.get("room"), run: b.run }), cors);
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
    if (SUBDOMAINS && sub !== g[1]) { res.writeHead(301, { location: gameUrl(game, req, (g[2] || "/") + url.search) }); return res.end(); }
    if (!g[2]) { res.writeHead(301, { location: `/g/${g[1]}/${url.search}` }); return res.end(); }
    let inner = g[2];
    if (game.visibility === "private") {
      const k = inner.match(/^\/~([a-z0-9]{1,64})(\/.*)?$/);
      if (!k || !keyOk(game, k[1])) return wantsHtml(req) || /\/$|\.html?$/i.test(inner) ? sendOffline(req, res, "private") : notFound();
      if (!k[2]) { res.writeHead(301, { location: `/g/${g[1]}${inner}/${url.search}` }); return res.end(); }
      inner = k[2];
    }
    let rel;
    try { rel = decodeURIComponent(inner.slice(1)); } catch { return notFound("File not found."); }
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    try { rel = bundle.cleanPath(rel); } catch { return notFound("File not found."); }
    const off = mod.offlineReason(game);
    if (off) return bundle.isHtml(rel) ? sendOffline(req, res, off) : notFound("This game is offline.");
    let data = store.readGameFile(game.id, rel);
    // SDK relativ eingebunden (z. B. <script src="multiplayer.js">), ohne eigene Datei dieses Namens
    if (!data && rel === "multiplayer.js") return serveStatic(req, res, "/multiplayer.js");
    if (!data) return notFound("File not found: " + rel);
    const etag = `"${game.version}"`;
    const csp = netguard.gameCsp(req.headers.host, `/g/${game.id}/_net`);
    const headers = {
      "content-type": bundle.mimeOf(rel),
      "content-security-policy": csp.enforce,
      ...(bundle.isHtml(rel) && csp.reportOnly ? { "content-security-policy-report-only": csp.reportOnly } : {}),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // Das Spiel läuft in einer Sandbox ohne eigenen Origin: fetch() und <script type=module> brauchen CORS
      "access-control-allow-origin": "*",
      "cache-control": "no-cache",
      etag,
      // Nur öffentliche Spiele in Suchmaschinen; Link-only und private (geheimer Link) nie
      ...(game.visibility !== "public" ? { "x-robots-tag": "noindex, nofollow" } : {}),
    };
    if (bundle.isHtml(rel)) {
      if (rel === "index.html" && !covers.isShot(req)) { store.updateGame(game.id, { views: (game.views || 0) + 1 }); perks.recordPlay(game.id); }
      delete headers.etag; // HTML enthält eingesetzte Werte, immer frisch
      data = injectRuntime(data.toString("utf8"), game.id, req);
    } else if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, headers);
    return res.end(req.method === "HEAD" ? undefined : data);
  }

  if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res, decodeURIComponent(p)); // p ist oben schon auf gültige Kodierung geprüft
  if (p.startsWith("/api/")) return fail(res, 404, "Unknown API path.");
  res.writeHead(405, { allow: "GET, HEAD" }); res.end();
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!res.headersSent) {
      if (e instanceof GameError || e instanceof CommunityError || e instanceof InboxError) fail(res, e.status, e.message);
      else if (!e.status && wantsHtml(req)) sendErrorPage(req, res, 500);
      else fail(res, e.status || 500, e.status === 413 ? "Upload too large for your plan. See the limits in your dashboard." : "Something went wrong on our side. Please try again in a moment.");
    }
    if (!e.status) log.error("Server error", { err: e, method: req.method, path: (req.url || "").split("?")[0].slice(0, 200) });
  });
});

// Bauanleitung für die KI: eine Datei, ausgeliefert per MCP-Werkzeug und unter /guide.md
const GUIDE_FILE = path.join(__dirname, "docs", "ki-anleitung.md");
const FREE = limitsFor(DEFAULT_PLAN);
// Welcher Stand läuft? Das Deployment setzt GIT_SHA; sichtbar unter /health und in der KI-Anleitung.
const VERSION = (process.env.GIT_SHA || "local").slice(0, 7);
const TEMPLATE_FILE = path.join(__dirname, "docs", "vorlage-spiel.html"); // Spielvorlage mit Lobby, Raumzustand und Bestenliste (test/vorlage.js)
// {{PRO:…}} nur ohne Beta, {{BETA:…}} nur in der Beta (lib/beta.js): Pro wird in der Beta nirgends erwähnt
const betaBlocks = (t) => t.replace(/\{\{(PRO|BETA):([\s\S]*?)\}\}/g, (m, k, body) => ((k === "BETA") === BETA ? body : ""));
// Mit Nutzer (MCP get_game_guide): Zahlen = Grenzen seines Kontos (Jasons KI-Test 2026-12-14: Guide nannte 8 Spieler, Konto hatte 32).
// {{UPGRADE:…}} nur ohne Beta und nur, wenn das Konto noch nicht mehr hat. {{PLAN_FOR}} sagt, wofür die Zahlen gelten.
function guideText(base, user = null) {
  const L = user ? limitsFor(user.plan) : FREE;
  const upgrade = !BETA && L.relay.maxPlayersPerRoom <= FREE.relay.maxPlayersPerRoom;
  const head = user ? "\n_The numbers in this guide are the limits of the signed-in user's account; plan with them._\n" : "";
  return betaBlocks(fs.readFileSync(GUIDE_FILE, "utf8")).replace(/\{\{UPGRADE:([\s\S]*?)\}\}/g, (m, body) => (upgrade ? body : ""))
    .replace("{{VERSION}}", VERSION).replace("{{ACCOUNT_NOTE}}", head).replaceAll("{{PLAN_FOR}}", user ? "for this account" : BETA ? "for now" : "on the free plan")
    .replace("{{TEMPLATE}}", () => fs.readFileSync(TEMPLATE_FILE, "utf8").trim()).replaceAll("{{SITE_NAME}}", CONFIG.siteName).replaceAll("{{BASE_URL}}", base)
    .replaceAll("{{MAX_GAME_MB}}", L.hosting.maxGameBytes / 1048576).replaceAll("{{MAX_FILE_MB}}", L.hosting.maxFileBytes / 1048576).replaceAll("{{MAX_FILES}}", L.hosting.maxFiles)
    .replaceAll("{{SP_GAME_MB}}", L.hosting.singleplayer.maxGameBytes / 1048576).replaceAll("{{SP_FILE_MB}}", L.hosting.singleplayer.maxFileBytes / 1048576).replaceAll("{{SP_FILES}}", L.hosting.singleplayer.maxFiles)
    .replaceAll("{{MAX_PLAYERS}}", L.relay.maxPlayersPerRoom).replaceAll("{{MAX_MESSAGE_KB}}", L.relay.maxMessageBytes / 1024).replaceAll("{{MSGS_PER_SECOND}}", L.relay.msgsPerSecond)
    .replaceAll("{{MAX_ROOMS}}", L.relay.maxRoomsPerGame)
    .replaceAll("{{LB_SUBMITS}}", L.leaderboard.submitsPerMin).replaceAll("{{LB_BOARDS}}", L.leaderboard.maxBoards).replaceAll("{{LB_ENTRIES}}", L.leaderboard.maxEntries).replaceAll("{{NAME_CHARS}}", L.names.maxChars)
    .replaceAll("{{MAX_PRESENCE_KB}}", L.relay.maxPresenceBytes / 1024).replaceAll("{{STATE_KB}}", L.state.maxBytes / 1024)
    .replaceAll("{{CHAT_CHARS}}", L.chat.maxChars).replaceAll("{{CHAT_PER_SECOND}}", L.chat.perSecond).replaceAll("{{IDLE_MIN}}", L.relay.idleCloseMs / 60000)
    .replaceAll("{{MAX_SCREENS}}", L.party.maxScreensPerRoom).replaceAll("{{MAX_SPECTATORS}}", L.party.maxSpectatorsPerRoom).replaceAll("{{SECRET_KB}}", L.party.secretBytes / 1024)
    .replaceAll("{{SUBMIT_KEYS}}", L.party.submitKeys).replaceAll("{{SUBMIT_KB}}", L.party.submitBytes / 1024);
}
const mcp = createMcpHandler({
  auth, oauth, userById: (id) => store.userById(id), games, siteName: CONFIG.siteName, maxBytes: FREE.hosting.maxGameBytes, maxFileBytes: FREE.hosting.maxFileBytes, maxFiles: FREE.hosting.maxFiles,
  spMaxBytes: FREE.hosting.singleplayer.maxGameBytes, uploadCap,
  view: (g, req) => gameView(g, req),
  listGames: (user) => store.gamesByOwner(user.id),
  guide: (req, user) => guideText(appUrl(req), user),
  limitsOf: (user) => limitsFor(user.plan),
  // Datei eines eigenen Spiels lesen (für Suchen-und-Ersetzen-Änderungen der KI)
  readFile: (user, gameId, file) => {
    const game = games.owned(user, gameId);
    const data = store.readGameFile(game.id, file);
    return { game, data, files: (game.files || []).map((f) => f.path) };
  },
  // Mehrspieler-Test (lib/testrun.js): Testlink für den Nutzer, Fehlerprotokoll und Code-Prüfung für die KI
  testGame: (user, gameId, players, req) => {
    const game = games.owned(user, gameId);
    const link = `${appUrl(req)}/test/${game.address || game.id}?players=${players}&t=${encodeURIComponent(testRuns.linkToken(game.id))}`;
    return { game: gameView(game, req), link, errors: gameErrors.summaryText(game.id), checks: checkApi(store.readGameFiles(game.id)) };
  },
  baseUrl: appUrl,
  metrics,
  // Game settings per Satz im Chat ("max. 6 Spieler"): nur die genannten Werte ändern sich
  setSettings: (user, gameId, settings) => saveSettings(user, games.owned(user, gameId), settings, { merge: settings !== null, source: "chat" }),
});

const relay = attachRelay(server, {
  onRoomClosed: (gameId, room) => leaderboards.dropRoom(gameId, room),
  onJoin: (gameId, players) => { if (store.gameById(gameId)) { perks.recordJoin(gameId, players); metrics.joined(gameId, players); } }, // Statistik (lib/perks.js), Kennzahlen (lib/metrics.js)
  onLeave: (gameId, ms) => { if (store.gameById(gameId)) perks.recordLeave(gameId, ms); },
  // Chat und Raumzustand nur für Spiele, die sie nutzen (null = keine Prüfung, z. B. lokaler Test-Raum)
  featuresOf: (gameId) => { const g = store.gameById(gameId); return g ? activeBlocks(g) : null; },
  // Spiel-Einstellungen aus dem Dashboard (Spielerzahl, Beitritt, Chat, Host-Rechte …), gelesen beim Anlegen eines Raums
  settingsFor: (gameId) => { const g = store.gameById(gameId); return g ? gameSettings.forGame(settingsOfGame(g)) : null; },
  typeOf: (gameId) => { const g = store.gameById(gameId); return g ? typeOf(g) : "multiplayer"; }, // Singleplayer-Spiele bekommen keinen Raum
  blockedWords: () => mod.settings().blockedWords || [], // gleiche Wortliste wie bei der Upload-Prüfung, auch für Chat und Namen
  gameExists: (id, key) => {
    if (mod.settings().killSwitch) return false;
    if (id === "_lokal") return CONFIG.devMode; // offener Test-Raum ohne Spiel, nur lokal
    const game = store.gameById(id);
    return !!game && !mod.offlineReason(game) && accessOk(game, key);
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
    // später eine Subdomain pro Spiel (<id>.hostjam.gg)
    const gh = hostOf(CONFIG.gamesOrigin), oh = hostOf(o);
    return !!(gh && oh && oh.endsWith("." + gh));
  },
  // Grenzen eines Raums = Plan des Spiel-Besitzers (lib/limits.js); ohne Spiel (lokaler Test-Raum) gilt Free
  limits: { ...FREE.relay, maxConnections: SERVER_LIMITS.maxConnections },
  // ganzes Objekt (relay, state, chat, names …), der Relay liest daraus pro Raum
  // Lokaler Test-Raum ohne Spiel (nur im Dev-Modus): beliebig viele Räume, sonst Free-Werte
  testRoomOk: (gameId, room, token) => testRuns.roomOk(gameId, room, token), maxTestRooms: testRunLib.MAX_TEST_ROOMS, maxTestPlayers: testRunLib.MAX_TEST_PLAYERS,
  limitsFor: (gameId) => { if (gameId === "_lokal") return { relay: { maxRoomsPerGame: 1e6, maxPlayersPerGame: 1e6 } }; return gameLimits(gameId); },
  log,
});

// ---------- Betrieb: Gesundheit, Herunterfahren, Abstürze (lib/lifecycle.js) ----------
const STARTED_AT = Date.now();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lifecycle = createLifecycle({
  server, log,
  timeoutMs: Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10000,
  steps: {
    closeRelay: () => relay.shutdown(),
    terminateRelay: () => relay.terminate(),
    // Spieler kurz abmelden lassen (Statistik), laufende Sicherung fertig werden lassen
    waitForBackup: async () => {
      for (let i = 0; i < 20 && relay.connections() > 0; i++) await wait(100);
      relay.terminate();
      while (backups.info().running) await wait(200);
    },
    stopBackups: () => backups.stop(),
    closeStore: () => { errorLog.flush(); store.close(); },
    removePidFile,
  },
});
lifecycle.installSignalHandlers();
lifecycle.installCrashHandlers();

// /health: für den Load-Balancer des Hosts und für Monitoring. 200 = alles gut, 503 = nicht schicken.
// Prüft die Datenbank (Lesen und ob das letzte Schreiben geklappt hat) und ob der Datenordner beschreibbar ist.
let diskCheck = { at: 0, ok: true };
function health() {
  const db = store.health();
  if (Date.now() - diskCheck.at > 30000) { // höchstens alle 30 s auf die Platte schreiben
    try { const f = path.join(CONFIG.dataDir, ".health"); fs.writeFileSync(f, String(Date.now())); diskCheck = { at: Date.now(), ok: true }; }
    catch (e) { diskCheck = { at: Date.now(), ok: false, error: e.code || e.message }; }
  }
  const status = lifecycle.draining ? "shutting_down" : !db.ok ? "db_error" : !diskCheck.ok ? "disk_error" : "ok";
  if (status !== "ok" && status !== "shutting_down" && !health.warned) { health.warned = true; log.error("Health-Check schlägt fehl", { status, db, disk: diskCheck }); }
  if (status === "ok") health.warned = false;
  return {
    ok: status === "ok", status, version: VERSION, uptime: Math.round((Date.now() - STARTED_AT) / 1000),
    checks: { db, disk: { ok: diskCheck.ok, ...(diskCheck.error ? { error: diskCheck.error } : {}) } },
    memoryMb: Math.round(process.memoryUsage().rss / 1048576),
    ...relay.stats(), ...lifecycle.stats(),
  };
}

server.listen(CONFIG.port, () => log.always(`${CONFIG.siteName} running: http://localhost:${CONFIG.port}`, { version: VERSION, mode: CONFIG.devMode ? "local" : "production", logs: log.format }));
server.on("error", (err) => { log.fatal("Server konnte nicht starten", { err, port: CONFIG.port }); process.exit(1); });
