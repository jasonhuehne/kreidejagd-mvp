// Einheitliche Oberfläche: gleicher Kopf und Fuß auf jeder Plattform-Seite, Admin-Reiter nur für Admins,
// sichtbare Rückmeldung (Toast) bei Aktionen, Hinweis wenn ein Spiel online geht.
// Start: node test/ui.js   (startet einen eigenen Server mit leerem Datenordner)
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
const ok = (m) => console.log("✓", m);
const PAGES = ["/", "/discover", "/developers", "/login", "/report", "/new", "/dashboard", "/publish", "/account", "/customize", "/connect", "/admin"];

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ui-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    // 1. Gleicher Kopf und Fuß überall (ohne Anmeldung)
    const anon = await (await browser.newContext()).newPage();
    anon.on("pageerror", (e) => errors.push(anon.url() + " " + e.message));
    const navOf = () => [...document.querySelectorAll("header.site nav.top a")].map(a => a.getAttribute("href").replace(/^\/login\?next=.*/, "/login")).join(" "); // Sign in trägt den Rückweg (?next=)
    const footOf = () => [...document.querySelectorAll("footer.site a")].map(a => a.getAttribute("href")).join(" ");
    let nav0, foot0;
    for (const p of ["/", "/discover", "/developers", "/login", "/report", "/new"]) {
      await anon.goto(BASE + p);
      const nav = await anon.evaluate(navOf), foot = await anon.evaluate(footOf);
      nav0 = nav0 || nav; foot0 = foot0 || foot;
      assert.equal(nav, nav0, "Kopf gleich auf " + p);
      assert.equal(foot, foot0, "Fuß gleich auf " + p);
      assert.equal(await anon.locator("header.site").count(), 1);
      assert.ok(await anon.isHidden("[data-admin]"), "kein Admin-Reiter ohne Anmeldung");
    }
    for (const href of ["/discover", "/developers", "/#pricing", "/dashboard"]) assert.ok(nav0.includes(href), "Navigation enthält " + href);
    await anon.goto(BASE + "/discover");
    assert.equal(await anon.getAttribute('[data-nav="/discover"]', "aria-current"), "page");
    ok("Kopf und Fuß auf allen öffentlichen Seiten gleich, aktive Seite markiert");

    // 2. Startseite: Hosting-Claim, ein Weg (im KI-Chat sagen), Bausteine als Zusatz, Vergleich mit Werten aus lib/limits.js, Developers-Link
    await anon.goto(BASE + "/");
    assert.match(await anon.textContent("h1"), /We put it online/);
    assert.equal(await anon.locator("#ways .steps3 li").count(), 3);
    assert.ok(await anon.isVisible('#ways a[href="/publish#connect"]'));
    assert.equal(await anon.locator("#blocks .block").count(), 8);
    await anon.waitForSelector("#cmp tr");
    const { PLANS } = require("../lib/limits");
    assert.match(await anon.textContent("#cmp"), new RegExp(`Players per lobby${PLANS.free.relay.maxPlayersPerRoom}${PLANS.pro.relay.maxPlayersPerRoom}`));
    assert.ok(await anon.isVisible('#developers a[href="/developers"]'));
    ok("Startseite: Claim, Say it in your AI chat, Bausteine, Vergleich Free/Pro/selbst hosten, Developers");

    // 3. Angemeldet (erster Account = Admin): Admin-Reiter, Sign out, gleiche Links auf allen Seiten
    const page = await (await browser.newContext()).newPage();
    page.on("pageerror", (e) => errors.push(page.url() + " " + e.message + e.stack));
    await page.goto(BASE + "/login");
    await page.fill("#email", "boss@example.com");
    await page.click("#send");
    await page.waitForFunction(() => /Sign-in link sent/.test(document.getElementById("toasts").textContent));
    await page.click("#devLink");
    await page.click("#signin");
    await page.waitForSelector("#onboarding[open]"); // neuer Account: Onboarding-Overlay zuerst
    await page.waitForFunction(() => /signed in/.test(document.getElementById("toasts").textContent));
    await page.click("#obSkip");
    await page.waitForSelector("#onboarding", { state: "hidden" });
    ok("Rückmeldung beim Anmelden (Link verschickt, angemeldet)");
    for (const p of PAGES) {
      await page.goto(BASE + p);
      await page.waitForFunction(() => !document.querySelector("#logout").hidden);
      assert.equal(await page.evaluate(navOf), nav0, "Kopf angemeldet auf " + p);
      assert.ok(await page.isVisible("[data-admin]"), "Admin-Reiter auf " + p);
      assert.equal(await page.evaluate(footOf), foot0, "Fuß auf " + p);
    }
    ok("Angemeldet: Admin-Reiter und gleiche Links auf allen " + PAGES.length + " Seiten");

    // 4. Upload: Toast "is online", Adresse speichern: Toast, Link kopieren: Toast
    await page.goto(BASE + "/publish");
    await page.setInputFiles("#file", FIXTURE);
    await page.waitForFunction(() => /is online/.test(document.getElementById("toasts").textContent));
    await page.goto(BASE + "/dashboard");
    await page.waitForSelector(".game");
    const id = await page.getAttribute(".game", "data-id");
    await page.click(`.game[data-id="${id}"] details.menu > summary`);
    await page.click(`.game[data-id="${id}"] a.edit`); // Edit-Seite des Spiels
    await page.waitForSelector("#link .addr button");
    await page.click("#link .addr button");
    await page.fill("#link .addr input", "boss-game");
    await page.click("#link .addr .btn.primary");
    await page.waitForFunction(() => /Address saved/.test(document.getElementById("toasts").textContent));
    await page.waitForFunction(() => { const a = document.querySelector("#link .addr"); return a && !a.querySelector("input") && a.textContent.includes("boss-game"); });
    await page.goto(BASE + "/dashboard");
    await page.waitForSelector(".game");
    ok("Upload und eigene Adresse speichern geben Rückmeldung, Formular schließt sich danach");

    // 5. Spiel kommt aus der Prüfung frei (z. B. per Connector hochgeladen): Hinweis im offenen Dashboard
    const key = (await (await page.request.post(BASE + "/api/key", { headers: { "x-requested-with": "app" } })).json()).apiKey;
    const r = await fetch(BASE + "/api/games?title=From%20Chat", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: fs.readFileSync(FIXTURE) });
    assert.equal(r.status, 201);
    await page.waitForFunction(() => /“From Chat” is online/.test(document.getElementById("toasts").textContent), null, { timeout: 12000 });
    ok("Neues Spiel aus dem Chat/API: Dashboard meldet „is online“");

    // 6. Löschen über eigenen Dialog mit Toast
    await page.click(`.game[data-id="${id}"] details.menu > summary`);
    await page.click(`.game[data-id="${id}"] .del`);
    await page.waitForSelector("dialog.ui-dlg[open]");
    await page.waitForFunction(() => !document.getElementById("uiOk").disabled, null, { timeout: 8000 });
    await page.click("#uiOk");
    await page.waitForFunction(() => /deleted/.test(document.getElementById("toasts").textContent));
    ok("Löschen: eigener Bestätigungsdialog und Toast");

    // 7. Abmelden: zurück auf die Startseite mit Rückmeldung
    await page.click("#logout");
    await page.waitForURL(BASE + "/");
    await page.waitForFunction(() => /signed out/.test(document.getElementById("toasts").textContent));
    ok("Abmelden mit Rückmeldung");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.message, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();
