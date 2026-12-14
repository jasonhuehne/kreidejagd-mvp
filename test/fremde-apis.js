// Test: Spiele dürfen fremde APIs nutzen (https/wss), mit Schutz gegen Missbrauch.
// CSP offen für https/wss, Report-Only meldet fremde Server, Sperrliste (eingebaut + Admin) hält Uploads zurück,
// Hinweise bei geheimen Schlüsseln und http://, Spielseite nennt fremde Server, Anfragen aus Spielen an die
// Hauptdomain werden abgewiesen, gefälschte Meldungen nehmen kein Spiel offline.
// Start: node test/fremde-apis.js   (eigener Server: App auf localhost, Spiele auf 127.0.0.1)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const netguard = require("../lib/netguard");

const PORT = require("./port")();
const APP = `http://localhost:${PORT}`;
const GAMES = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = { "x-requested-with": "app", "content-type": "application/json" };

const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: u.searchParams.get("token") }) }); };
async function login(email) {
  const { devLink } = await (await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
  return (await redeem(devLink)).headers.get("set-cookie").split(";")[0];
}
const as = (cookie) => ({ ...H, cookie });
const upload = (key, html, title) => fetch(`${APP}/api/games?visibility=public&title=${encodeURIComponent(title)}`, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: html }).then(r => r.json());
const admin = (cookie, p, body, method = "POST") => fetch(APP + "/api/admin/" + p, { method: body ? method : "GET", headers: as(cookie), body: body ? JSON.stringify(body) : undefined }).then(r => r.json());

const API_GAME = `<!doctype html><html><head><title>Quiz</title></head><body><p id="out">…</p><script>
  const out = document.getElementById("out");
  fetch("https://api.quiz-test.invalid/question").then(() => { out.textContent = "fetched"; }, () => { out.textContent = "fetch failed"; });
  try { new WebSocket("wss://live.quiz-test.invalid/socket"); } catch {}
  fetch("http://insecure.quiz-test.invalid/x").catch(() => {});
</script></body></html>`;

(async () => {
  // ---------- Einheiten ohne Server ----------
  const files = (o) => new Map(Object.entries(o).map(([k, v]) => [k, Buffer.from(v)]));
  assert.deepEqual(netguard.hostsIn(files({ "index.html": API_GAME, "a.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>', "b.js": 'fetch("https://localhost:3000/x")' }), ["localhost:3000"]),
    ["api.quiz-test.invalid", "insecure.quiz-test.invalid", "live.quiz-test.invalid"]);
  assert.equal(netguard.blockedHost("x.grabify.link"), "grabify.link");
  assert.equal(netguard.blockedHost("api.openai.com"), null);
  assert.equal(netguard.blockedHost("evil.example.org", ["example.org"]), "example.org");
  const w = netguard.uploadWarnings(files({ "index.html": 'const k = "sk-ant-api03-' + "a".repeat(40) + '"; fetch("http://api.example.net/x")' }));
  assert.equal(w.length, 2); assert.match(w[0], /Anthropic API key/); assert.match(w[1], /http:\/\/api\.example\.net/);
  assert.deepEqual(netguard.uploadWarnings(files({ "index.html": 'fetch("https://api.example.net/x"); const randomKey = "sk-short";' })), []);
  const csp = netguard.gameCsp("games.test", "/g/abc/_net");
  assert.match(csp.enforce, /^sandbox allow-scripts /); assert.doesNotMatch(csp.enforce, /allow-same-origin/);
  assert.match(csp.enforce, /connect-src 'self' https:\/\/games\.test http:\/\/games\.test wss:\/\/games\.test ws:\/\/games\.test https: wss: blob: data:$/);
  assert.match(csp.reportOnly, /^connect-src 'self' .* blob: data:; report-uri \/g\/abc\/_net$/); assert.doesNotMatch(csp.reportOnly, / https: /);
  ok("Bausteine: fremde Hosts im Code, Sperrliste, Hinweise zu Schlüsseln und http://, CSP mit https/wss offen");

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fremde-apis-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1", APP_ORIGIN: APP, GAMES_ORIGIN: GAMES }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  try {
    const boss = await login("jason@example.com"); // erster Account = Admin (lokal)
    const dev = await login("dev@example.com");
    const key = (await (await fetch(APP + "/api/key", { method: "POST", headers: as(dev) })).json()).apiKey;

    // ---------- Upload: fremde API erlaubt, Hinweise, Hosts gespeichert ----------
    const quiz = await upload(key, API_GAME, "Quiz");
    assert.equal(quiz.status, "active");
    assert.ok(quiz.warnings.some(x => /Browsers block unencrypted connections/.test(x)), JSON.stringify(quiz.warnings));
    const r = await fetch(quiz.url);
    assert.match(r.headers.get("content-security-policy"), /connect-src 'self' .* https: wss: blob: data:$/);
    assert.match(r.headers.get("content-security-policy-report-only"), new RegExp(`report-uri /g/${quiz.id}/_net$`));
    const page = await (await fetch(`${APP}/api/page/game/${quiz.id}`)).json();
    assert.deepEqual(page.external, ["api.quiz-test.invalid", "insecure.quiz-test.invalid", "live.quiz-test.invalid"]);
    ok("Spiel mit fremder API geht online, CSP erlaubt https/wss, Hinweis zu http://, Hosts aus dem Code erkannt");

    // ---------- Browser: fremde Verbindungen werden gemeldet und im Admin angezeigt ----------
    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    await tab.goto(quiz.url);
    await tab.waitForFunction(() => document.getElementById("out").textContent !== "…");
    let hosts = [];
    for (let i = 0; i < 50 && !(hosts.includes("api.quiz-test.invalid") && hosts.includes("live.quiz-test.invalid")); i++) {
      await sleep(200);
      const g = (await admin(boss, "games")).games.find(x => x.id === quiz.id);
      hosts = (g.netHosts || []).map(x => x.host);
    }
    assert.ok(hosts.includes("api.quiz-test.invalid") && hosts.includes("live.quiz-test.invalid"), "gemeldet: " + hosts.join(","));
    assert.ok(!hosts.some(h => h.startsWith("127.0.0.1") || h.startsWith("localhost")), "eigene Hosts nicht melden");
    await ctx.close();
    ok("Browser melden fremde Server (fetch und WebSocket) über Report-Only, Admin sieht sie");

    // ---------- Gefälschte Meldung mit gesperrtem Host: nur Hinweis, Spiel bleibt online ----------
    const fake = await fetch(`${GAMES}/g/${quiz.id}/_net`, { method: "POST", headers: { "content-type": "application/csp-report" }, body: JSON.stringify({ "csp-report": { "blocked-uri": "https://grabify.link/abc" } }) });
    assert.equal(fake.status, 204);
    const g2 = (await admin(boss, "games")).games.find(x => x.id === quiz.id);
    assert.equal(g2.status, "active");
    assert.ok(g2.netHosts.some(x => x.host === "grabify.link" && x.blocked));
    assert.ok((await admin(boss, "notifications")).notifications.some(n => n.kind === "net" && n.gameId === quiz.id));
    const pub = await (await fetch(`${APP}/api/page/game/${quiz.id}`)).json();
    assert.ok(!pub.external.includes("grabify.link"), "Meldungen nie öffentlich");
    ok("Gefälschte Meldung nimmt kein Spiel offline, Admin bekommt Hinweis, Spielseite zeigt nur Hosts aus dem Code");

    // ---------- Sperrliste beim Upload ----------
    const logger = await upload(key, `<!doctype html><title>Gift</title><img src="https://iplogger.org/1abc">`, "Gift");
    assert.equal(logger.status, "review");
    await admin(boss, "settings", { blockedHosts: "https://bad-tracker.example.com/path\nfoo" }, "PUT");
    const st = await admin(boss, "overview");
    assert.deepEqual(st.settings.blockedHosts, ["bad-tracker.example.com"]);
    const tracker = await upload(key, `<!doctype html><title>T</title><script>fetch("https://x.bad-tracker.example.com/t")</script>`, "Tracker");
    assert.equal(tracker.status, "review");
    assert.ok((await admin(boss, "games")).games.find(x => x.id === tracker.id).scan.findings.some(f => f.rule === "blocked-host"));
    ok("Eingebaute (IP-Logger) und eigene Sperrliste halten Uploads zur Prüfung zurück");

    // ---------- Geheime Schlüssel ----------
    const leaky = await upload(key, `<!doctype html><title>AI</title><script>const KEY="sk-proj-${"Ab1".repeat(16)}";</script>`, "AI Chat");
    assert.equal(leaky.status, "active");
    assert.ok(leaky.warnings.some(x => /OpenAI API key/.test(x) && /revoke/.test(x)));
    ok("Geheimer API-Schlüssel im Spiel: Hinweis an den Ersteller");

    // ---------- Anfragen aus Spielen an die Hauptdomain ----------
    for (const [method, p, body] of [["POST", "/auth/login", '{"email":"x@example.com"}'], ["POST", `/api/report/${quiz.id}`, '{"reason":"scam"}'], ["GET", "/api/me"], ["POST", "/mcp", "{}"], ["POST", "/oauth/register", "{}"]]) {
      const x = await fetch(APP + p, { method, headers: { origin: "null", "content-type": "application/json", "x-requested-with": "app", cookie: boss }, body });
      assert.equal(x.status, 403, `${method} ${p} aus einem Spiel: ${x.status}`);
    }
    const fromGamesHost = await fetch(APP + "/auth/login", { method: "POST", headers: { origin: GAMES, ...H }, body: '{"email":"x@example.com"}' });
    assert.equal(fromGamesHost.status, 403);
    assert.equal((await fetch(APP + "/api/me", { headers: { cookie: boss } })).status, 200);
    assert.equal((await fetch(APP + "/auth/login", { method: "POST", headers: { origin: APP, ...H }, body: '{"email":"y@example.com"}' })).status, 200);
    assert.equal((await fetch(`${GAMES}/g/${quiz.id}/`, { headers: { origin: "null" } })).status, 200);
    ok("Spiele kommen nicht an Login, API, Meldungen, Connector und OAuth der Hauptdomain; eigene Seiten normal");

    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await new Promise((r) => { srv.once("exit", r); srv.kill(); });
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
})();
