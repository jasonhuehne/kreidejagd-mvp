// Stabiler Betrieb (lib/config.js, lib/logger.js, lib/lifecycle.js, /health):
// Startprüfung der Einstellungen, strukturierte Logs, /health mit Datenbank, sauberes Herunterfahren mit
// Schließ-Code 1012 und automatischem Wiederverbinden im SDK, Absturz-Behandlung.
// Start: node test/betrieb.js
"use strict";
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const WebSocket = require("ws");
const { checkEnv } = require("../lib/config");
const { createLogger } = require("../lib/logger");
const { createStore } = require("../lib/store");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function start(env) {
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, QUIET: "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  srv.stdout.on("data", (d) => { out += d; });
  srv.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((res) => srv.on("exit", (code, signal) => res({ code, signal })));
  const ready = new Promise((res, rej) => {
    srv.stdout.on("data", () => out.includes("running") && res());
    exited.then((e) => rej(Object.assign(new Error("exit " + e.code), e, { out })));
  });
  return { srv, ready, exited, out: () => out };
}
const getJson = async (url) => { const r = await fetch(url); return { status: r.status, body: await r.json() }; };

async function main() {
  // ---------- 1. Startprüfung (ohne Server) ----------
  const dataDir = tmp("lobbly-betrieb-");
  let r = checkEnv({}, { dataDir });
  assert.deepStrictEqual(r.errors, []);
  r = checkEnv({ NODE_ENV: "production" }, { dataDir });
  assert.ok(r.errors.some((e) => /BASE_URL/.test(e)), "Produktion ohne BASE_URL ist ein Fehler");
  r = checkEnv({ NODE_ENV: "production", BASE_URL: "https://lobbly.example", ADMIN_EMAILS: "a@b.example", RESEND_API_KEY: "re_x", MAIL_FROM: "Lobbly <login@lobbly.example>", BACKUP_S3_BUCKET: "b", BACKUP_S3_ACCESS_KEY_ID: "k", BACKUP_S3_SECRET_ACCESS_KEY: "s" }, { dataDir });
  assert.deepStrictEqual(r, { errors: [], warnings: [] }, "vollständige Produktion: keine Fehler, keine Hinweise");
  r = checkEnv({ NODE_ENV: "production", BASE_URL: "https://lobbly.example" }, { dataDir });
  assert.ok(r.errors.some((e) => /RESEND_API_KEY/.test(e)), "Produktion ohne Mailversand ist ein Fehler");
  r = checkEnv({ NODE_ENV: "production", BASE_URL: "https://lobbly.example", RESEND_API_KEY: "re_x" }, { dataDir });
  assert.ok(!r.errors.length && r.warnings.some((w) => /MAIL_FROM/.test(w)), "ohne MAIL_FROM nur Hinweis");
  r = checkEnv({ NODE_ENV: "production", BASE_URL: "https://lobbly.example", ALLOW_NO_MAIL: "1" }, { dataDir });
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => /ADMIN_EMAILS/.test(w)) && r.warnings.some((w) => /RESEND_API_KEY/.test(w)) && r.warnings.some((w) => /BACKUP_S3_BUCKET/.test(w)));
  const bad = checkEnv({ PORT: "80a", BASE_URL: "lobbly.example", APP_ORIGIN: "https://a.example/app", GAMES_ORIGIN: "ftp://g.example", TRUST_PROXY: "viele",
    ADMIN_EMAILS: "ok@x.example, kaputt", MAIL_FROM: "Lobbly", BACKUP_S3_BUCKET: "b", BACKUP_HOUR: "25", SHUTDOWN_TIMEOUT_MS: "5" }, { dataDir });
  for (const k of ["PORT", "BASE_URL", "APP_ORIGIN", "GAMES_ORIGIN", "TRUST_PROXY", "ADMIN_EMAILS", "MAIL_FROM", "BACKUP_S3_BUCKET", "BACKUP_HOUR", "SHUTDOWN_TIMEOUT_MS"])
    assert.ok(bad.errors.some((e) => e.includes(k)), `Fehler für ${k} erwartet: ${bad.errors.join(" | ")}`);
  assert.ok(checkEnv({ APP_ORIGIN: "https://x.example", GAMES_ORIGIN: "https://x.example" }).errors.some((e) => /verschiedene Domains/.test(e)));
  const roDir = path.join(dataDir, "nur-lesen"); fs.mkdirSync(roDir); fs.chmodSync(roDir, 0o500);
  if (process.getuid && process.getuid() !== 0) assert.ok(checkEnv({}, { dataDir: roDir }).errors.some((e) => /DATA_DIR/.test(e)), "nicht beschreibbarer Datenordner ist ein Fehler");
  ok("Startprüfung: Pflicht-Einstellungen, Formate, Hinweise, Datenordner");

  // Server startet mit kaputten Einstellungen nicht und nennt alle auf einmal
  const broken = start({ NODE_ENV: "production", PORT: "1", DATA_DIR: dataDir, BASE_URL: "https://x.example/pfad", TRUST_PROXY: "viele", ALLOW_NO_MAIL: "1" });
  const err = await broken.ready.then(() => null, (e) => e);
  assert.ok(err && err.code === 1, "Server darf mit kaputten Einstellungen nicht starten");
  assert.match(err.out, /BASE_URL/); assert.match(err.out, /TRUST_PROXY/); assert.match(err.out, /2 Einstellung/);
  const lines = err.out.trim().split("\n").map((l) => JSON.parse(l)); // Produktion: jede Zeile ist JSON
  assert.ok(lines.some((l) => l.level === "fatal") && lines.every((l) => l.time && l.msg));
  ok("Server mit kaputten Einstellungen: startet nicht, nennt alle Fehler, JSON-Log");

  // ---------- 2. Logger ----------
  const chunks = { out: "", err: "" };
  const sink = (k) => ({ write: (s) => { chunks[k] += s; } });
  const jl = createLogger({ format: "json", out: sink("out"), err: sink("err"), base: { app: "t" } });
  jl("hallo", { n: 1 }); jl.error("kaputt", { err: new Error("boom"), path: "/x" });
  const a = JSON.parse(chunks.out), b = JSON.parse(chunks.err);
  assert.strictEqual(a.level, "info"); assert.strictEqual(a.msg, "hallo"); assert.strictEqual(a.n, 1); assert.strictEqual(a.app, "t");
  assert.strictEqual(b.level, "error"); assert.strictEqual(b.err.message, "boom"); assert.ok(b.err.stack); assert.strictEqual(b.path, "/x");
  chunks.out = chunks.err = "";
  const ql = createLogger({ format: "text", quiet: true, out: sink("out"), err: sink("err") });
  ql("leise"); ql.warn("laut", { k: "v w" }); ql.always("running x");
  assert.ok(!chunks.out.includes("leise") && chunks.err.includes('WARN laut k="v w"') && chunks.out.includes("running x"));
  ok("Logs: JSON mit Level/Zeit/Feldern/Fehler, Text lokal, QUIET blendet nur Infos aus");

  // ---------- 3. Datenbank-Schreibfehler bringen den Prozess nicht um ----------
  {
    const dir = tmp("lobbly-store-");
    const errors = [];
    const store = createStore(dir, { onError: (e) => errors.push(e.message) });
    assert.strictEqual(store.health().ok, true);
    store.db.exec("CREATE TRIGGER nein BEFORE INSERT ON docs BEGIN SELECT RAISE(ABORT, 'disk full (test)'); END;");
    store.putLogin("h1", { email: "x@example.com", at: Date.now() });
    await sleep(200);
    const h = store.health();
    assert.strictEqual(h.ok, false, "Schreibfehler steht in health");
    assert.match(h.error, /disk full/);
    assert.ok(h.pending >= 1, "Änderung bleibt vorgemerkt");
    store.putLogin("h2", { email: "y@example.com", at: Date.now() });
    await sleep(200);
    assert.strictEqual(errors.length, 1, "Fehler nur einmal gemeldet");
    store.db.exec("DROP TRIGGER nein;");
    for (let i = 0; i < 60 && !store.health().ok; i++) await sleep(100);
    assert.strictEqual(store.health().ok, true, "nach erneutem Versuch wieder gesund");
    assert.strictEqual(store.db.prepare("SELECT count(*) AS n FROM docs WHERE coll = 'logins'").get().n, 2, "beide Änderungen nachgeholt");
    ok("Datenbank-Schreibfehler: kein Absturz, in /health sichtbar, erneuter Versuch holt alles nach");
    store.close();
  }

  // ---------- 4. /health, Herunterfahren mit Wiederverbinden ----------
  const port = require("./port")();
  const B = `http://localhost:${port}`;
  const env = { PORT: String(port), DATA_DIR: dataDir, SHUTDOWN_TIMEOUT_MS: "4000" };
  let s1 = start(env);
  await s1.ready;
  let h = await getJson(`${B}/health`);
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.body.ok, true); assert.strictEqual(h.body.status, "ok");
  assert.strictEqual(h.body.checks.db.ok, true); assert.strictEqual(h.body.checks.disk.ok, true);
  assert.ok(Number.isFinite(h.body.uptime) && Number.isFinite(h.body.memoryMb) && "rooms" in h.body);
  ok("/health: 200 mit Datenbank-, Platten-Prüfung, Laufzeit, Speicher");

  // Spieler im Browser (echtes SDK) und ein roher WebSocket
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${B}/legal/terms?room=WARTUNG`); // beliebige eigene Seite, dazu das SDK (offener Test-Raum _lokal, nur lokal)
    await page.addScriptTag({ url: `${B}/multiplayer.js` });
    await page.waitForFunction(() => window.Multiplayer);
    await page.evaluate(async () => {
      window.statuses = [];
      window.r = await Multiplayer.join({ room: "NEUSTART" });
      r.onStatus((s, why) => statuses.push(s + ":" + why));
      r.setState({ runde: 3 });
      r.setLobby({ started: true });
    });
    const wsClosed = new Promise((res) => {
      const ws = new WebSocket(`ws://localhost:${port}/ws?room=ROH&game=_lokal`);
      ws.on("close", (code) => res(code));
    });
    await sleep(300);

    // Login-Anfrage schreibt in die Datenbank; muss nach dem Herunterfahren dauerhaft da sein
    await fetch(`${B}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "neustart@example.com" }) });

    s1.srv.kill("SIGTERM");
    assert.strictEqual(await wsClosed, 1012, "Spieler bekommen 1012 (Service Restart)");
    const ex = await s1.exited;
    assert.strictEqual(ex.code, 0, "sauber beendet: Exit 0\n" + s1.out());
    assert.match(s1.out(), /Fahre herunter.*SIGTERM/); assert.match(s1.out(), /Heruntergefahren.*how=clean/);
    assert.ok(!fs.existsSync(path.join(dataDir, "server.pid")), "PID-Datei entfernt");
    await page.waitForFunction(() => statuses.includes("reconnecting:server_restart"), null, { timeout: 3000 });
    const bar = await page.evaluate(() => r.status + ":" + r.statusReason);
    assert.strictEqual(bar, "reconnecting:server_restart");
    ok("SIGTERM: Spieler bekommen 1012, SDK meldet \"server_restart\", Exit 0, PID-Datei weg");

    // Neuer Server: SDK verbindet selbst neu, Raumzustand kommt vom Host zurück, Daten sind noch da
    const s2 = start(env);
    await s2.ready;
    await page.waitForFunction(() => r.status === "connected", null, { timeout: 15000 });
    await page.waitForFunction(() => r.state && r.state.runde === 3, null, { timeout: 5000 });
    assert.deepStrictEqual(await page.evaluate(() => statuses.slice(-1)), ["connected:null"]);
    h = await getJson(`${B}/health`);
    assert.ok(h.body.players >= 1, "Spieler wieder im Raum");
    ok("Neustart: SDK verbindet selbst neu, Raumzustand wiederhergestellt");

    // Datenbank wurde beim Herunterfahren geschrieben
    s2.srv.kill("SIGINT");
    assert.strictEqual((await s2.exited).code, 0);
    const st = createStore(dataDir);
    const logins = st.db.prepare("SELECT count(*) AS n FROM docs WHERE coll = 'logins'").get().n;
    st.close();
    assert.ok(logins >= 1, "Login-Anfrage ist gespeichert");
    ok("SIGINT ebenso; Änderungen vor dem Herunterfahren sind gespeichert");
  } finally { await browser.close(); }

  // ---------- 5. Absturz und vergessene Promises (lib/lifecycle.js im eigenen Prozess) ----------
  const crashScript = `
    const http = require("http");
    const { createLifecycle } = require(${JSON.stringify(path.join(ROOT, "lib/lifecycle.js"))});
    const { createLogger } = require(${JSON.stringify(path.join(ROOT, "lib/logger.js"))});
    const log = createLogger({ format: "json", err: process.stdout }); // eine Reihenfolge für den Test
    const server = http.createServer((q, s) => s.end("ok")).listen(0, () => {
      const lc = createLifecycle({ server, log, timeoutMs: 2000, steps: { closeStore: () => log.info("store closed") } });
      lc.installCrashHandlers();
      Promise.reject(new Error("vergessen"));
      setTimeout(() => { log.info("lebt noch"); setTimeout(() => { throw new Error("kaputt"); }, 10); }, 100);
    });`;
  const res = await new Promise((resolve) => execFile(process.execPath, ["-e", crashScript], { timeout: 10000 }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr })));
  assert.strictEqual(res.code, 1, "Absturz endet mit Exit 1 (Host startet neu)\n" + res.out);
  const L = res.out.trim().split("\n").map((l) => JSON.parse(l));
  const idx = (re) => L.findIndex((l) => re.test(l.msg));
  assert.ok(L.some((l) => l.level === "error" && /Promise/.test(l.msg) && l.err.message === "vergessen"), "vergessenes Promise geloggt");
  assert.ok(idx(/lebt noch/) > idx(/Promise/), "Server läuft nach vergessenem Promise weiter");
  assert.ok(L.some((l) => l.level === "fatal" && l.err.message === "kaputt" && l.err.stack), "Absturz mit Stack geloggt");
  assert.ok(idx(/store closed/) > idx(/Unerwarteter Fehler/), "Datenbank wird auch beim Absturz geschlossen");
  ok("Absturz: fatal mit Stack, Datenbank geschlossen, Exit 1; vergessenes Promise: geloggt, läuft weiter");

  fs.chmodSync(roDir, 0o700);
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log("\nAlle Betriebs-Tests bestanden.");
}

main().catch((e) => { console.error(e); process.exit(1); });
