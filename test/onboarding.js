// Onboarding für neue Accounts als Overlay über dem Dashboard (/dashboard?welcome): neuer Account landet dort, Schritte haken sich selbst ab,
// überspringen/später wieder aufrufen, Dashboard-Karte "Finish setting up", alter Account geht direkt ins Dashboard.
// Start: node test/onboarding.js   (SHOTS=<ordner> speichert Screenshots)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const onboarding = require("../lib/onboarding");

const PORT = require("./port")();
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const FIXTURE = path.join(__dirname, "fixtures", "example-game-artifact.html");
const SHOTS = process.env.SHOTS || null;
const PROFILES = fs.existsSync(path.join(ROOT, "lib", "community.js"));
const ok = (m) => console.log("✓", m);
const shot = async (page, name, full) => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: path.join(SHOTS, name), fullPage: !!full }); } };
const toastHas = (page, re) => page.waitForFunction((src) => new RegExp(src).test(document.getElementById("toasts").textContent), re.source);

// 1. Logik ohne Server
{
  const u = { onboarding: {} };
  let s = onboarding.status(u, { profiles: true, hasName: false, aiConnected: false, gameCount: 0 });
  assert.deepEqual(s.order, ["name", "ai", "game", "plan"]);
  assert.equal(s.doneCount, 0); assert.ok(s.showCard);
  s = onboarding.status(u, { profiles: false, hasName: false, aiConnected: true, gameCount: 2 });
  assert.deepEqual(s.order, ["ai", "game", "plan"], "ohne Profile kein Namens-Schritt");
  assert.equal(s.doneCount, 2);
  Object.assign(u, onboarding.apply(u, { action: "seen", step: "plan" }));
  s = onboarding.status(u, { profiles: false, hasName: false, aiConnected: true, gameCount: 1 });
  assert.ok(s.complete && !s.showCard, "alles erledigt: keine Karte mehr");
  Object.assign(u, onboarding.apply(u, { action: "hide" }));
  assert.ok(!onboarding.status(u, { profiles: true }).showCard, "weggeklickt: keine Karte");
  Object.assign(u, onboarding.apply(u, { action: "restart" }));
  assert.ok(onboarding.status(u, { profiles: true }).showCard, "Tour neu geöffnet: Karte wieder da");
  assert.throws(() => onboarding.apply(u, { action: "seen", step: "game" }));
  assert.throws(() => onboarding.apply(u, { action: "nope" }));
  ok("Logik: Schritte, Reihenfolge mit/ohne Profile, Karte, Aktionen");
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "onboarding-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  const signIn = async (page, email, next) => {
    await page.goto(BASE + "/login" + (next ? "?next=" + encodeURIComponent(next) : ""));
    await page.fill("#email", email);
    await page.click("#send");
    await page.click("#devLink");
    await page.click("#signin");
  };
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(page.url() + " " + e.message));

    // 2. Neuer Account landet im Onboarding (auch wenn er vom Dashboard zum Login geschickt wurde)
    await signIn(page, "newbie@example.com", "/dashboard");
    await page.waitForURL(/\/dashboard/);
    await page.waitForSelector("#onboarding[open] #obStep h1");
    const total = PROFILES ? 4 : 3;
    assert.equal(await page.locator("#obDots button").count(), total);
    assert.match(await page.textContent("#obCount"), new RegExp(`Step 1 of ${total}`));
    ok(`Neuer Account: Dashboard mit Onboarding-Overlay, ${total} Schritte${PROFILES ? "" : " (ohne Profile noch kein Namens-Schritt)"}`);

    // 3. Name (nur mit Profilen): Vorschlag aus der Mail, Fehler sichtbar, speichern hakt ab
    if (PROFILES) {
      assert.equal(await page.inputValue("#handle"), "newbie");
      await shot(page, "1-name.png");
      await page.fill("#handle", "ab");
      await page.click("#next");
      await page.waitForFunction(() => document.getElementById("handleHint").classList.contains("err"));
      await page.fill("#handle", "Pixel Fan!");
      assert.equal(await page.inputValue("#handle"), "pixelfan", "nur erlaubte Zeichen, klein");
      await page.click("#next");
      await toastHas(page, /Nice to meet you, pixelfan/);
      await page.waitForFunction(() => /Connect your AI/.test(document.querySelector("#obStep h1").textContent));
      ok("Name: Vorschlag, Fehlermeldung, gespeichert, weiter zum nächsten Schritt");
    }

    // 4. KI verbinden: Adresse kopieren, Anleitung je App, Warten auf Verbindung
    await page.waitForSelector("#mcpUrl");
    assert.equal(await page.textContent("#mcpUrl"), BASE + "/mcp");
    await page.click("#copyMcp");
    await toastHas(page, /Address copied/);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), BASE + "/mcp");
    assert.ok(await page.isVisible("#aiStatus .wait"));
    await shot(page, "2-ki-claude.png");
    await page.click('.tabs button[data-k="chatgpt"]');
    assert.match(await page.textContent("ol.how"), /Add custom MCP server/);
    await shot(page, "2-ki-chatgpt.png");
    ok("KI verbinden: Adresse kopiert (Toast), Anleitung für Claude/ChatGPT/andere, wartet sichtbar");

    // 5. Erstes Spiel: aus dem Chat (hier per API-Schlüssel) erscheint von selbst; Upload direkt im Schritt
    await page.click("#later");
    await page.waitForSelector("#prompt");
    assert.match(await page.textContent("#prompt"), /Put my game online with/);
    await shot(page, "3-spiel.png");
    const key = (await (await page.request.post(BASE + "/api/key", { headers: { "x-requested-with": "app" } })).json()).apiKey;
    const r = await fetch(BASE + "/api/games?title=Chat%20Game", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: fs.readFileSync(FIXTURE) });
    assert.equal(r.status, 201);
    await page.waitForFunction(() => /“Chat Game” is online/.test(document.getElementById("won").textContent), null, { timeout: 12000 });
    await toastHas(page, /is online/);
    await shot(page, "3-spiel-online.png");
    await page.setInputFiles("#obFile", FIXTURE);
    await page.waitForFunction(() => /is online/.test(document.getElementById("won").textContent) && !/Chat Game/.test(document.getElementById("won").textContent));
    ok("Erstes Spiel: aus dem Chat veröffentlicht erscheint von selbst, Upload im Schritt klappt");

    assert.equal(await page.isChecked("#newsletter"), false, "Newsletter standardmäßig aus");
    await page.check("#newsletter");
    await toastHas(page, /updates by email/);
    assert.equal((await (await page.request.get(BASE + "/api/me")).json()).newsletter, true);
    // Das Dashboard dahinter hat die neuen Spiele schon
    await page.waitForFunction(() => document.querySelectorAll("#games .game").length === 2);

    // 6. Was gratis ist (nur ohne Beta): Werte aus lib/limits.js, Schritt gilt als gesehen
    await page.click("#next");
    await page.waitForSelector("#tiles");
    const { PLANS } = require("../lib/limits");
    const tiles = await page.textContent("#tiles");
    assert.ok(tiles.includes(PLANS.free.relay.maxPlayersPerRoom + "players per lobby"), tiles);
    assert.ok(tiles.includes(PLANS.free.hosting.maxGamesPerUser + "games"), tiles);
    await page.waitForFunction(() => document.querySelectorAll("#obDots button.done").length >= 3);
    await shot(page, "4-free.png");
    const me1 = await (await page.request.get(BASE + "/api/me")).json();
    assert.equal(me1.onboarding.steps.ai, true, "API-Schlüssel zählt als verbunden");
    assert.equal(me1.onboarding.steps.game, true);
    assert.equal(me1.onboarding.steps.plan, true);
    ok("Free-Schritt: Werte aus den Limits, Newsletter-Häkchen im Spiel-Schritt (aus, Opt-in), Fortschritt gespeichert");

    // 7. Fertig: Dashboard ohne Karte (alles erledigt) bzw. mit Karte, wenn etwas fehlt
    await page.click("#next");
    await page.waitForSelector("#onboarding", { state: "hidden" });
    await toastHas(page, /all set/);
    assert.equal(new URL(page.url()).search, "", "?welcome ist aus der Adresse");
    await page.waitForSelector("#planName");
    await page.waitForFunction(() => document.getElementById("setup").hidden);
    ok("Abschluss: Overlay zu, Toast, keine Setup-Karte mehr");

    // 8. Zweiter neuer Account: überspringen -> Karte im Dashboard, wegklicken, über Footer wieder aufrufen
    const ctx2 = await browser.newContext({ viewport: { width: 1200, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const p2 = await ctx2.newPage();
    p2.on("pageerror", (e) => errors.push(p2.url() + " " + e.message));
    await signIn(p2, "skipper@example.com");
    await p2.waitForSelector("#onboarding[open] #obStep h1");
    await p2.click("#obSkip");
    await p2.waitForSelector("#onboarding", { state: "hidden" });
    await toastHas(p2, /finish setup from your dashboard/);
    await p2.waitForSelector("#setup:not([hidden])");
    assert.match(await p2.textContent("#setupCount"), new RegExp(`0 of ${total} done`));
    await shot(p2, "5-dashboard-karte.png");
    await p2.click("#setupHide");
    await toastHas(p2, /welcome tour is in the footer/);
    await p2.reload();
    await p2.waitForSelector("#planName");
    assert.ok(await p2.isHidden("#setup"), "weggeklickt bleibt weg");
    await p2.click('footer.site a[href="/dashboard?welcome=start"]');
    await p2.waitForSelector("#onboarding[open] #obStep h1");
    assert.match(await p2.textContent("#obCount"), /Step 1 of/);
    // Esc schließt wie "Skip for now"; die Karte ist wieder da, "Continue setup" öffnet erneut
    await p2.keyboard.press("Escape");
    await p2.waitForSelector("#onboarding", { state: "hidden" });
    await p2.waitForSelector("#setup:not([hidden])");
    await p2.click("#setupGo");
    await p2.waitForSelector("#onboarding[open] #obStep h1");
    await p2.click("#obClose");
    await p2.waitForSelector("#onboarding", { state: "hidden" });
    // Alte Links /welcome?step=… öffnen das Overlay im Dashboard
    await p2.goto(BASE + "/welcome?step=ai");
    await p2.waitForSelector("#onboarding[open] #mcpUrl");
    assert.ok(p2.url().endsWith("/dashboard"), p2.url());
    ok("Überspringen: Karte im Dashboard, wegklicken bleibt, Tour über Footer, Esc, × und alte /welcome-Links");

    // 9. Handy-Ansicht
    if (SHOTS) {
      const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, storageState: await ctx2.storageState() });
      const mp = await m.newPage();
      await mp.goto(BASE + "/dashboard?welcome=ai");
      await mp.waitForSelector("#mcpUrl");
      await shot(mp, "6-mobil.png", true);
      await m.close();
    }

    // 10. Alter Account meldet sich wieder an: direkt ins Dashboard; Connector-Anmeldung behält ihr Ziel
    const ctx3 = await browser.newContext();
    const p3 = await ctx3.newPage();
    await signIn(p3, "skipper@example.com");
    await p3.waitForURL(/\/dashboard/);
    ok("Bestehender Account: nach dem Anmelden direkt im Dashboard");

    // 11. Ohne Anmeldung: /welcome schickt zum Login und danach zurück
    const anon = await (await browser.newContext()).newPage();
    await anon.goto(BASE + "/welcome");
    await anon.waitForURL(/\/login\?next=%2Fdashboard%3Fwelcome/);
    ok("Ohne Anmeldung: /welcome führt zum Login");

    // 12. Admin: Test-Nutzer anlegen, als dieser Nutzer umsehen, zurück, löschen (newbie ist lokal der erste Account = Admin)
    const { counts: before } = await (await page.request.get(BASE + "/api/admin/overview")).json();
    await page.goto(BASE + "/admin#users");
    await page.waitForSelector("#newTestUser");
    await page.click("#newTestUser");
    await page.waitForSelector("#onboarding[open] #obStep h1");
    await page.waitForSelector("#viewAs");
    const tme = await (await page.request.get(BASE + "/api/me")).json();
    assert.ok(tme.test && /^test-.*@test\.invalid$/.test(tme.email), tme.email);
    assert.equal(tme.viewAs.admin, "newbie@example.com");
    assert.equal(tme.isAdmin, false, "Test-Account hat keine Admin-Rechte");
    assert.equal(await page.locator("#obDots button").count(), total, "Test-Account sieht das ganze Onboarding");
    assert.equal(await page.locator("#obDots button.done").count(), 0);
    await shot(page, "7-test-nutzer.png");
    assert.equal((await page.request.get(BASE + "/api/admin/overview")).status(), 403, "als Test-Nutzer kein Admin-Zugriff");
    await page.goto(BASE + "/dashboard");
    await page.waitForSelector("#viewAs");
    ok("Test-Nutzer: ohne Mail angelegt, sofort angemeldet, Banner auf jeder Seite, keine Admin-Rechte");
    await page.click("#backToAdmin");
    await page.waitForURL(/\/admin/);
    await toastHas(page, /Back in your admin account/);
    const back = await (await page.request.get(BASE + "/api/me")).json();
    assert.equal(back.email, "newbie@example.com"); assert.equal(back.viewAs, null);
    const { counts: after } = await (await page.request.get(BASE + "/api/admin/overview")).json();
    assert.equal(after.users, before.users, "Test-Accounts zählen nicht in der Statistik");
    assert.equal(after.testUsers, (before.testUsers || 0) + 1);
    await page.selectOption("#userFilter", "test");
    await page.waitForSelector("tr .act-view");
    await shot(page, "8-admin-test-nutzer.png");
    // Wieder hinein (View as), dann löschen
    await page.click("tr .act-view");
    await page.waitForSelector("#onboarding[open]");
    await page.click("#obClose"); // das Overlay liegt über allem, auch über dem Test-Banner
    await page.click("#backToAdmin");
    await page.waitForURL(/\/admin/);
    await page.selectOption("#userFilter", "test");
    await page.click("tr .act-del-test");
    await page.click("#uiOk");
    await toastHas(page, /Test account deleted/);
    const { users } = await (await page.request.get(BASE + "/api/admin/users")).json();
    assert.ok(!users.some(u => u.test), "Test-Account gelöscht");
    const audit = await (await page.request.get(BASE + "/api/admin/audit?category=accounts")).json();
    for (const a of ["account-test-create", "account-test-view", "account-test-delete"]) assert.ok(audit.audit.some(e => e.action === a), "Audit " + a);
    ok("Zurück zu Admin, nicht in der Statistik, View as, löschen, alles im Audit-Log");

    // 13. Missbrauch: echte Accounts lassen sich nicht betreten, Nicht-Admins dürfen nichts, Test-Mail-Login gesperrt
    const skipper = users.find(u => u.email === "skipper@example.com");
    assert.equal((await page.request.post(BASE + `/api/admin/test-users/${skipper.id}/view`, { headers: { "x-requested-with": "app" } })).status(), 404);
    assert.equal((await p2.request.post(BASE + "/api/admin/test-users", { headers: { "x-requested-with": "app" } })).status(), 403);
    assert.equal((await p2.request.post(BASE + "/auth/return", { headers: { "x-requested-with": "app" } })).status(), 403);
    const tl = await page.request.post(BASE + "/auth/login", { headers: { "content-type": "application/json" }, data: { email: "test-abc@test.invalid" } });
    assert.equal(tl.status(), 400);
    ok("Echte Accounts nicht betretbar, Nicht-Admins abgewiesen, Test-Adressen ohne Mail-Login");

    // 14. Eigenes Onboarding neu starten (Admin)
    await page.click("#restartOnboarding");
    await page.waitForSelector("#onboarding[open] #obStep h1");
    assert.match(await page.textContent("#obCount"), /Step 1 of/);
    ok("Restart my onboarding: Tour startet wieder bei Schritt 1");

    // 15. API: unbekannte Aktion abgelehnt, nur mit eigenem Header
    const bad = await page.request.post(BASE + "/api/onboarding", { headers: { "x-requested-with": "app" }, data: { action: "nope" } });
    assert.equal(bad.status(), 400);
    const csrf = await page.request.post(BASE + "/api/onboarding", { data: { action: "hide" } });
    assert.equal(csrf.status(), 403);
    ok("API: unbekannte Aktion 400, ohne App-Header 403");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();
