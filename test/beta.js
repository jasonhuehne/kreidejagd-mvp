// Beta-Modus (lib/beta.js, Jason 2026-12-13): Pro ist nirgends zu sehen (Seiten, FAQ samt JSON-LD, Guide/SKILL.md,
// Connector, Rechtsseiten, Fehlermeldungen), keine sichtbaren Grenzen, ein dezenter "Notify me"-Hinweis (zählt in den
// Beta-Metriken), Onboarding als Overlay ohne Schritt "What's free". Die Grenzen selbst gelten weiter.
// Start: node test/beta.js   (SHOTS=<ordner> speichert Screenshots)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const PORT = require("./port")();
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const FIXTURE = path.join(__dirname, "fixtures", "example-game-artifact.html");
const SHOTS = process.env.SHOTS || null;
const PROFILES = fs.existsSync(path.join(ROOT, "lib", "community.js"));
const { PLANS, priceText } = require("../lib/limits");
const ok = (m) => console.log("✓", m);
const shot = async (page, name, full) => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: path.join(SHOTS, name), fullPage: !!full }); } };
const PRO = /\bPro\b|\bPRO\b/;
const PRICE = (() => { try { return priceText().monthly; } catch { return "$9"; } })();
const noPro = (text, where) => {
  const m = text.match(new RegExp(`.{0,60}(${PRO.source}).{0,60}`));
  assert.ok(!m, `"Pro" in ${where}: …${m && m[0]}…`);
  assert.ok(!text.includes(PRICE), `Preis ${PRICE} in ${where}`);
};

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "beta-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, BETA_MODE: "1", PORT, DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  const signIn = async (page, email) => {
    await page.goto(BASE + "/login");
    await page.fill("#email", email);
    await page.click("#send");
    await page.click("#devLink");
    await page.click("#signin");
  };
  const get = async (p) => { const r = await fetch(BASE + p); return { status: r.status, text: await r.text() }; };
  try {
    // 1. Öffentliche Seiten und Texte: kein Pro, kein Preis, kein Planvergleich (auch nicht versteckt im HTML)
    for (const p of ["/", "/developers", "/discover", "/make", "/legal/terms", "/legal/privacy", "/legal/cookies", "/guide.md", "/SKILL.md", "/blog"]) {
      const { status, text } = await get(p);
      assert.equal(status, 200, p);
      // Skripte (Code, keine Anzeige) und HTML-Kommentare zählen nicht, JSON-LD (für Suchmaschinen) schon
      noPro(text.replace(/<script(?! type="application\/ld\+json")[^>]*>[\s\S]*?<\/script>/g, "").replace(/<!--[\s\S]*?-->/g, ""), p);
    }
    const home = (await get("/")).text;
    assert.ok(!home.includes('id="pricing"'), "kein Planvergleich auf der Startseite");
    assert.ok(!home.includes('href="/#pricing"'), "kein Pricing-Link in Kopf und Fuß");
    assert.ok(home.includes('data-beta="1"'));
    assert.ok(/FAQPage/.test(home), "FAQ-Schema da, ohne Pro");
    assert.ok(!/\d+ MB/.test(home), "keine Speichergrenzen auf der Startseite");
    const plans = await (await fetch(BASE + "/api/plans")).json();
    assert.ok(plans.beta && !plans.prices && !plans.plans.pro, "API ohne Preise und Pro");
    ok("Startseite (FAQ + JSON-LD), Developers, Rechtsseiten, Guide, SKILL.md, Blog: kein Pro, kein Preis, kein Planvergleich");

    // 2. Erster Account ist lokal Admin; zweiter, normaler Account bekommt das Onboarding-Overlay ohne "What's free"
    const actx = await browser.newContext();
    const admin = await actx.newPage();
    await signIn(admin, "admin@example.com");
    await admin.waitForSelector("#onboarding[open]");
    await admin.click("#obSkip");

    const ctx = await browser.newContext({ viewport: { width: 1200, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(page.url() + " " + e.message));
    await signIn(page, "teen@example.com");
    await page.waitForSelector("#onboarding[open] #obStep h1");
    const total = PROFILES ? 3 : 2;
    assert.equal(await page.locator("#obDots button").count(), total, "kein Schritt What's free");
    await shot(page, "1-onboarding-overlay.png");
    await page.click("#obSkip");
    await page.waitForSelector("#onboarding", { state: "hidden" });
    ok(`Onboarding: Overlay über dem Dashboard, ${total} Schritte, ohne "What's free"`);

    // 3. Dashboard: kein Planstreifen, keine Nutzungsbalken, ein Hinweis mit "Notify me"
    const key = (await (await page.request.post(BASE + "/api/key", { headers: { "x-requested-with": "app" } })).json()).apiKey;
    const up = await fetch(BASE + "/api/games?title=Beta%20Game", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: fs.readFileSync(FIXTURE) });
    assert.equal(up.status, 201);
    const game = await up.json();
    await page.goto(BASE + "/dashboard");
    await page.waitForSelector("#games .game");
    assert.equal(await page.locator("#plan").count(), 0, "kein Planstreifen");
    assert.ok(await page.isVisible("#teaser"));
    assert.ok(await page.isHidden("#games .game .mini"), "kein Balken pro Spiel");
    assert.doesNotMatch(await page.textContent("#games .game .files"), / of /, "keine Grenze pro Spiel");
    await page.click("#games .game details.menu summary");
    assert.equal(await page.locator("#games .game .pro-lock").count(), 0, "kein Boost-Schloss im Menü");
    noPro(await page.evaluate(() => document.body.innerText), "Dashboard");
    await shot(page, "2-dashboard.png");
    await page.click("#notifyMe");
    await page.waitForFunction(() => /let you know/.test(document.getElementById("notifyMe").textContent));
    assert.ok(await page.isDisabled("#notifyMe"));
    assert.equal((await (await page.request.get(BASE + "/api/me")).json()).proInterest, true);
    await page.reload(); await page.waitForSelector("#notifyMe[disabled]");
    const m = await (await admin.request.get(BASE + "/api/admin/metrics")).json();
    assert.equal(m.interest.accounts, 1, "Notify me zählt in den Beta-Metriken");
    ok("Dashboard: kein Plan, keine Grenzen, kein Boost; Notify me gespeichert und im Admin gezählt");

    // 4. Konto, Edit-Seite, Upload-Seite: nichts von Pro, keine Grenzen
    await page.goto(BASE + "/account");
    await page.waitForSelector("#profCard .muted, #profCard input, #profCard dl", { timeout: 8000 }).catch(() => {});
    // Plan heißt in der Beta "Beta tester" (Jason 2026-12-14), ohne Planvergleich und Nutzung
    assert.equal((await page.textContent("#betaPlan")).trim(), "Beta tester");
    assert.equal(await page.locator("#planName, #usageBox").count(), 0, "kein Abschnitt Plan & usage");
    assert.equal((await (await page.request.get(BASE + "/api/me")).json()).planLabel, "Beta tester");
    noPro(await page.evaluate(() => document.body.innerText), "Konto");
    await page.goto(BASE + `/games/${game.id}/edit`);
    await page.waitForSelector("#settings");
    assert.equal(await page.locator("#stats, #banner, .pro-lock").count(), 0, "keine Statistik, kein Banner-Schalter, keine Schlösser");
    assert.equal(await page.locator("option[value=private]").count(), 0, "privat nicht wählbar");
    assert.doesNotMatch(await page.textContent("#files"), / of \d/, "Dateien ohne Grenze");
    noPro(await page.evaluate(() => document.body.innerText + [...document.querySelectorAll("option")].map(o => o.textContent).join(" ")), "Edit-Seite");
    await shot(page, "3-edit.png", true);
    await page.goto(BASE + "/publish");
    await page.waitForSelector("#vis", { state: "attached" });
    await page.waitForFunction(() => !document.querySelector("#vis option[value=private]"), null, { timeout: 8000 }); // nach /api/me entfernt
    assert.ok(!(await page.evaluate(() => document.getElementById("maxMb").offsetParent)), "keine Größengrenze sichtbar");
    noPro(await page.evaluate(() => document.body.innerText), "Upload-Seite");
    ok("Konto, Edit-Seite, Upload-Seite: kein Pro, keine Schlösser, keine Grenzen");

    // 5. Grenzen gelten weiter, Fehlermeldungen ohne Pro
    const patch = (body) => page.request.patch(BASE + `/api/games/${game.id}`, { headers: { "x-requested-with": "app", "content-type": "application/json" }, data: body });
    let r = await patch({ visibility: "private" });
    assert.equal(r.status(), 403); noPro((await r.json()).error, "Fehler privat");
    r = await patch({ settings: { players: { min: 2, max: PLANS.free.relay.maxPlayersPerRoom + 1 } } });
    assert.equal(r.status(), 403); noPro((await r.json()).error, "Fehler Spielerzahl");
    r = await page.request.get(BASE + `/api/games/${game.id}/stats`, { headers: { "x-requested-with": "app" } });
    assert.equal(r.status(), 403); noPro((await r.json()).error, "Fehler Statistik");
    ok("Grenzen gelten weiter, Fehlermeldungen ohne Pro");

    // 6. Vom Team geschenktes Pro: Funktionen da, aber ohne Abzeichen
    const { users } = await (await admin.request.get(BASE + "/api/admin/users")).json();
    const teen = users.find((u) => u.email === "teen@example.com");
    const gift = await admin.request.post(BASE + `/api/admin/users/${teen.id}`, { headers: { "x-requested-with": "app", "content-type": "application/json" }, data: { action: "plan", plan: "pro" } });
    if (gift.ok()) {
      await page.goto(BASE + `/games/${game.id}/edit`);
      await page.waitForSelector("#stats");
      assert.equal(await page.locator(".pro-badge:visible").count(), 0, "keine sichtbaren PRO-Abzeichen");
      const g = await (await fetch(BASE + `/api/discover`)).json();
      assert.ok(!(g.games || []).some((x) => x.pro), "Discover meldet kein Pro");
      ok("Geschenktes Pro: Statistik da, keine Abzeichen");
    } else console.log("  (Pro schenken: Admin-Route anders, übersprungen)", gift.status());

    // 7. Handy: Overlay füllt den Schirm
    if (SHOTS) {
      const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, storageState: await ctx.storageState() });
      const mp = await mctx.newPage();
      await mp.goto(BASE + "/dashboard?welcome=start");
      await mp.waitForSelector("#onboarding[open] #obStep h1");
      await shot(mp, "4-mobil.png");
      await mctx.close();
    }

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
