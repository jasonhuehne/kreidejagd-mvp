// Titelbilder der Spiele: automatischer Screenshot vom Startbildschirm oder ein eigenes Bild des Erstellers.
// Liegen unter <DATA_DIR>/covers/<spiel-id>/<datei>; game.cover = { file, source: "auto" | "upload", at, version }.
//
// Screenshot: headless Chromium (Playwright), nur wenn es installiert ist (lokal als devDependency). Auf der Fly-Demo
// (256 MB, npm ci --omit=dev) fehlt es: dann bleibt das generierte Pixelbild, eigene Bilder gehen trotzdem.
// Abschalten mit SCREENSHOTS=0. Spiele laufen beim Screenshot ohne Verbindung zum Relay (WebSocket wird abgefangen),
// damit kein "Geisterspieler" in einer echten Lobby auftaucht; Aufrufe zählen nicht als Spielaufruf.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { COMMUNITY } = require("./limits");
const { CommunityError } = require("./community");

// Nur echte Rasterbilder (kein SVG: das könnte Skripte enthalten), erkannt an den ersten Bytes
function imageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}
const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

function createCovers({ store, dataDir, localUrl, log = () => {}, enabled = process.env.SCREENSHOTS !== "0" }) {
  const dir = (id) => path.join(dataDir, "covers", id);
  const secret = crypto.randomBytes(16).toString("hex"); // markiert Aufrufe des Screenshot-Browsers (zählen nicht als Aufruf)
  let chromium = null;
  if (enabled) { try { ({ chromium } = require("playwright")); } catch { chromium = null; } }

  function write(gameId, buf, ext, source, version) {
    const d = dir(gameId);
    fs.mkdirSync(d, { recursive: true });
    const file = `${source}-${Date.now().toString(36)}.${ext}`;
    fs.writeFileSync(path.join(d, file), buf);
    const g = store.gameById(gameId);
    if (!g) { fs.rmSync(d, { recursive: true, force: true }); return null; }
    const old = g.cover && g.cover.file;
    store.updateGame(gameId, { cover: { file, source, at: Date.now(), version: version || g.version } });
    if (old && old !== file) fs.rmSync(path.join(d, old), { force: true });
    return store.gameById(gameId).cover;
  }

  function upload(game, buf) {
    if (buf.length > COMMUNITY.coverMaxBytes) throw new CommunityError(413, `The picture can be at most ${COMMUNITY.coverMaxBytes / 1048576} MB.`);
    const ext = imageType(buf);
    if (!ext) throw new CommunityError(400, "Please use a PNG, JPEG or WebP picture.");
    return write(game.id, buf, ext, "upload");
  }
  function remove(game) {
    fs.rmSync(dir(game.id), { recursive: true, force: true });
    store.updateGame(game.id, { cover: null });
  }
  // Datei zum Ausliefern (nur aus dem eigenen Ordner, nur bekannte Bildtypen)
  function read(gameId, file) {
    const g = store.gameById(gameId);
    if (!g || !g.cover || g.cover.file !== file) return null;
    const ext = path.extname(file).slice(1);
    if (!MIME[ext]) return null;
    try { return { data: fs.readFileSync(path.join(dir(gameId), file)), type: MIME[ext] }; } catch { return null; }
  }

  // ---------- automatischer Screenshot (eine Warteschlange, ein Browser, der nach Leerlauf wieder schließt) ----------
  const queue = [];
  let running = false, browser = null, idleTimer = null;
  const available = () => !!chromium;

  // force: auch wenn der Ersteller ein eigenes Bild hat (Knopf "Take a new screenshot")
  function capture(gameId, { force = false } = {}) {
    if (!chromium) return Promise.resolve(null);
    return new Promise((resolve) => {
      const existing = queue.find(q => q.gameId === gameId);
      if (existing) { existing.force = existing.force || force; existing.waiters.push(resolve); return; }
      queue.push({ gameId, force, waiters: [resolve] });
      pump();
    });
  }
  // Nach einem Upload: neue Version ohne eigenes Bild bekommt einen frischen Screenshot
  function afterUpload(game) {
    if (!chromium || !game || !game.version) return;
    if (game.cover && (game.cover.source === "upload" || game.cover.version === game.version)) return;
    capture(game.id).catch(() => {});
  }

  async function pump() {
    if (running) return;
    running = true;
    clearTimeout(idleTimer);
    while (queue.length) {
      const job = queue.shift();
      let result = null;
      try { result = await shoot(job); } catch (e) { log(`Screenshot ${job.gameId} fehlgeschlagen: ${e.message}`); }
      for (const w of job.waiters) w(result);
    }
    running = false;
    idleTimer = setTimeout(async () => { const b = browser; browser = null; if (b) await b.close().catch(() => {}); }, 60 * 1000);
    idleTimer.unref();
  }

  async function shoot({ gameId, force }) {
    const g = store.gameById(gameId);
    if (!g || !g.version) return null;
    if (g.cover && g.cover.source === "upload" && !force) return g.cover;
    if (!browser) browser = await chromium.launch({ args: ["--no-sandbox", "--mute-audio"] });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, extraHTTPHeaders: { "x-cover-shot": secret } });
    try {
      const page = await ctx.newPage();
      // Keine Verbindung zum Relay: das Spiel zeigt seinen Startbildschirm, ohne einer echten Lobby beizutreten
      if (page.routeWebSocket) await page.routeWebSocket(/.*/, () => {});
      await page.goto(localUrl(g), { waitUntil: "load", timeout: 15000 });
      await page.waitForTimeout(2500);
      await page.addStyleTag({ content: "#__hostbar{display:none!important}" }).catch(() => {}); // unsere Leiste gehört nicht aufs Titelbild
      const shot = await page.screenshot({ type: "jpeg", quality: 78 });
      const now = store.gameById(gameId);
      if (!now || (now.cover && now.cover.source === "upload" && !force)) return now && now.cover;
      log(`Screenshot ${gameId} aufgenommen`);
      return write(gameId, shot, "jpg", "auto", g.version);
    } finally { await ctx.close().catch(() => {}); }
  }

  async function close() { clearTimeout(idleTimer); if (browser) await browser.close().catch(() => {}); browser = null; }

  return { upload, remove, read, capture, afterUpload, available, close, isShot: (req) => req.headers["x-cover-shot"] === secret, imageType };
}

module.exports = { createCovers, imageType };
