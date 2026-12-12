// Fehlerseiten (404, 500, Wartung), Lade- und Fehlerzustände, Handy-Breite ohne Querscrollen.
// Start: node test/fehlerseiten.js   (startet eigene Server mit leerem Datenordner)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const HTML = { accept: "text/html,application/xhtml+xml" };

async function start(env = {}) {
  const PORT = require("./port")();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fehler-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  srv.stderr.on("data", (d) => { out += d; });
  await new Promise((res, rej) => { srv.stdout.on("data", (d) => String(d).includes("running") && res()); srv.on("exit", (c) => rej(new Error("Server beendet: " + c + "\n" + out))); });
  return { srv, base: `http://localhost:${PORT}` };
}
// Anmelden ohne Browser (lokal: Login-Link steht in der Antwort). Erster Account wird lokal Admin.
async function signIn(base, email) {
  const r = await fetch(base + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const { devLink } = await r.json();
  const token = new URL(devLink).searchParams.get("token");
  const v = await fetch(base + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token }) });
  assert.equal(v.status, 200, "Anmelden");
  return v.headers.get("set-cookie").split(";")[0];
}

(async () => {
  let a, m, browser;
  try {
    a = await start({ TEST_ERROR_ROUTE: "1" });
    // ---------- 404 ----------
    let r = await fetch(a.base + "/gibt-es-nicht", { headers: HTML });
    let t = await r.text();
    assert.equal(r.status, 404);
    assert.match(t, /<h1>Page not found<\/h1>/);
    assert.match(t, /<header class="site">/, "404-Seite mit gemeinsamem Kopf");
    assert.match(t, /<footer class="site">/, "404-Seite mit gemeinsamem Fuß");
    assert.match(t, /noindex/);
    assert.match(t, /href="\/discover"/);
    r = await fetch(a.base + "/gibt-es-nicht.png");
    assert.equal(r.status, 404);
    assert.equal(await r.text(), "Not found", "Dateien ohne HTML-Wunsch: kurze Antwort");
    r = await fetch(a.base + "/api/page/game/gibtsnicht");
    assert.equal(r.status, 404);
    assert.ok((await r.json()).error, "API: JSON-Fehler");
    r = await fetch(a.base + "/gibt-es-nicht", { method: "HEAD", headers: HTML });
    assert.equal(r.status, 404);
    r = await fetch(a.base + "/games/gibtsnicht", { headers: HTML });
    t = await r.text();
    assert.equal(r.status, 404);
    assert.match(t, /Game not found/);
    r = await fetch(a.base + "/u/niemand_hier", { headers: HTML });
    assert.equal(r.status, 404);
    assert.match(await r.text(), /Profile not found/);
    r = await fetch(a.base + "/blog/gibt-es-nicht", { headers: HTML });
    assert.equal(r.status, 404);
    assert.match(await r.text(), /Back to the blog/);
    ok("404: eigene Seite mit Kopf/Fuß für Browser, kurze Antwort für Dateien, JSON für die API; Spiel/Profil/Blog mit echtem 404");

    // ---------- 500 ----------
    r = await fetch(a.base + "/__test/error", { headers: HTML });
    t = await r.text();
    assert.equal(r.status, 500);
    assert.match(t, /Something went wrong/);
    assert.match(t, /Try again/);
    assert.doesNotMatch(t, /Testfehler/, "keine Interna auf der Fehlerseite");
    r = await fetch(a.base + "/__test/error");
    assert.equal(r.status, 500);
    assert.match((await r.json()).error, /Something went wrong/);
    ok("500: Fehlerseite mit \"Try again\" für Browser, JSON sonst, keine Interna");

    // ---------- Lade- und Fehlerzustände im Browser ----------
    browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 375, height: 740 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(page.url() + " " + e.message));
    let failNext = true;
    await page.route(/\/api\/discover(\?|$)/, (route) => failNext ? (failNext = false, route.fulfill({ status: 500, contentType: "application/json", body: "{}" })) : route.continue());
    await page.goto(a.base + "/discover");
    await page.waitForSelector(".load-error");
    assert.match(await page.textContent(".load-error"), /Couldn't load the games/);
    assert.match(await page.textContent(".load-error"), /on our side/);
    await page.click(".load-error button");
    await page.waitForSelector("#grid .empty-state:not(.load-error)");
    ok("Discover: Fehlerkarte mit \"Try again\", danach lädt es");

    const cookie = await signIn(a.base, "boss@example.com");
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: a.base }]);
    let failGames = true;
    await page.route("**/api/games", (route) => failGames && route.request().method() === "GET" ? (failGames = false, route.abort()) : route.continue());
    await page.goto(a.base + "/dashboard");
    await page.waitForSelector("#games .load-error");
    assert.match(await page.textContent("#games .load-error"), /Couldn't load your games/);
    await page.click("#games .load-error button");
    await page.waitForSelector("#games .empty-state:not(.load-error)");
    ok("Dashboard: Fehlerkarte bei Netzfehler, \"Try again\" lädt nach");

    // Handy-Breite: keine Seite scrollt quer
    for (const p of ["/", "/discover", "/developers", "/login", "/dashboard", "/publish", "/account", "/admin", "/gibt-es-nicht"]) {
      await page.goto(a.base + p);
      await page.waitForTimeout(250);
      const w = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(w <= 375, `${p} scrollt quer (${w}px)`);
    }
    ok("Handy (375 px): keine Seite scrollt quer");
    assert.deepEqual(errors, []);

    // ---------- Wartungsmodus ----------
    m = await start({ MAINTENANCE: "1", MAINTENANCE_MESSAGE: "Moving to a bigger server." });
    r = await fetch(m.base + "/", { headers: HTML });
    t = await r.text();
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "120");
    assert.match(t, /Back in a moment/);
    assert.match(t, /Moving to a bigger server\./);
    r = await fetch(m.base + "/api/discover");
    assert.equal(r.status, 503);
    assert.equal((await r.json()).maintenance, true);
    assert.equal((await fetch(m.base + "/health")).status, 200, "/health bleibt erreichbar");
    assert.equal((await fetch(m.base + "/style.css")).status, 200);
    assert.equal((await fetch(m.base + "/login", { headers: HTML })).status, 200, "Anmelden geht (für Admins)");
    const admin = await signIn(m.base, "boss@example.com"); // lokal: erster Account = Admin
    r = await fetch(m.base + "/dashboard", { headers: { ...HTML, cookie: admin } });
    assert.equal(r.status, 200, "Admin kommt durch");
    const user = await signIn(m.base, "spieler@example.com");
    r = await fetch(m.base + "/dashboard", { headers: { ...HTML, cookie: user } });
    assert.equal(r.status, 503, "normale Nutzer sehen die Wartungsseite");
    r = await fetch(m.base + "/api/games", { method: "POST", headers: { cookie: admin, "content-type": "text/html", "x-requested-with": "app" }, body: "<p>hi</p>" });
    assert.equal(r.status, 503, "Uploads pausiert, auch für Admins");
    ok("Wartung: 503-Seite mit eigenem Text, API 503, /health ok, Admins kommen durch, Uploads pausiert");
  } finally {
    if (browser) await browser.close();
    if (a) a.srv.kill();
    if (m) m.srv.kill();
  }
})().catch((e) => { console.error(e); process.exit(1); });
