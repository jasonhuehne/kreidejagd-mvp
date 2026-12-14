// Ende-zu-Ende-Test fürs Hosting: anmelden, Original-Artifact des Beispielspiels unverändert hochladen,
// Link in zwei Tabs öffnen, bis zum Sieg spielen, Dashboard/Entdecken/API prüfen.
// Start: node test/hosting.js   (startet einen eigenen Server mit leerem Datenordner)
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
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;

function rnd(i, s) {
  let t = (Math.imul(i + 1, 2654435761) ^ Math.imul(s + 7, 1013904223)) >>> 0;
  t ^= t >>> 15; t = Math.imul(t, 2246822507) >>> 0;
  t ^= t >>> 13; t = Math.imul(t, 3266489909) >>> 0;
  t ^= t >>> 16; return (t >>> 0) / 4294967296;
}
const starAt = i => ({ x: 0.08 + rnd(i, 1) * 0.84, y: 0.1 + rnd(i, 2) * 0.8 });
const ok = (m) => console.log("✓", m);
const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hosting-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));

    // 1. Startseite und Anmeldung per Login-Link
    await page.goto(BASE + "/");
    await shot(page, "hosting-1-start.png");
    await page.click("[data-auth-link]");
    await page.waitForURL(/\/login/);
    await page.fill("#email", "jason@example.com");
    await page.click("#send");
    await page.click("#devLink");
    await page.click("#signin"); // Bestätigungsseite: erst der Klick löst den Link ein
    await page.waitForSelector("#onboarding[open]"); // neuer Account: erst das Onboarding-Overlay (test/onboarding.js), hier überspringen
    await page.click("#obSkip");
    await page.waitForSelector("#onboarding", { state: "hidden" });
    await page.waitForFunction(() => document.getElementById("who").textContent.includes("jason@"));
    ok("Anmeldung per Login-Link");

    // 2. Original-Artifact unverändert hochladen (eigene Seite "Put a game online")
    await page.goto(BASE + "/publish");
    assert.equal(await page.inputValue("#vis"), "unlisted", "neue Spiele standardmäßig nur per Link");
    await page.click("#manual > summary");
    await page.selectOption("#vis", "public");
    await page.setInputFiles("#file", FIXTURE);
    await page.waitForSelector("#uploaded a");
    const link = await page.getAttribute("#uploaded a", "href");
    assert.match(link, /\/g\/[a-z0-9]+\/$/);
    await page.goto(BASE + "/dashboard");
    await page.waitForSelector(".game");
    assert.equal(await page.textContent(".game .t"), "Example Game");
    ok("Upload im Dashboard: " + link);

    // 3. Zwei Mitspieler ohne Account (eigener Browser-Kontext ohne Cookie)
    const guests = await browser.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const a = await guests.newPage(), b = await guests.newPage();
    for (const p of [a, b]) p.on("pageerror", (e) => errors.push(e.message));
    await a.goto(link);
    await a.waitForFunction(() => { const b = document.getElementById("__hostbar"); const k = b && b.shadowRoot.querySelector("button"); return k && !k.hidden; }) // beigetreten (ohne ?room: Standard-Lobby);
    const invite = a.url();
    await b.goto(invite);
    await b.waitForFunction(() => document.getElementById("status").textContent.includes("2 Spieler"), null, { timeout: 5000 });
    ok("Zwei Tabs im selben Raum: " + invite);
    assert.ok(await a.$("#__hostbar"), "Einladen-Knopf fehlt");
    const cookieVisible = await a.evaluate(() => { try { return document.cookie; } catch { return "gesperrt"; } });
    assert.ok(!cookieVisible.includes("sid="), "Spiel darf das Login-Cookie nicht sehen");
    ok("Sandbox: Spiel sieht kein Login-Cookie");

    // Dashboard zeigt Live-Spieler
    await page.waitForFunction(() => /2 playing/.test(document.querySelector(".game .live")?.textContent || ""), null, { timeout: 8000 });
    ok("Dashboard zeigt 2 aktive Spieler");
    await shot(page, "hosting-2-dashboard.png");

    // 4. Tab A sammelt 10 Sterne, Tab B sieht den Sieg
    const box = await a.locator("#c").boundingBox();
    for (let i = 0; i < 10; i++) {
      const s = starAt(i);
      await a.mouse.move(box.x + s.x * box.width, box.y + s.y * box.height);
      await a.waitForFunction((n) => document.querySelector("#board li.me .pts")?.textContent === String(n), i + 1, { timeout: 5000 });
    }
    await b.waitForFunction(() => [...document.querySelectorAll("#board li:not(.me) .pts")].some(e => e.textContent === "10"), null, { timeout: 3000 });
    await shot(b, "hosting-3-sieg.png");
    ok("Tab B sieht 10 Punkte von Tab A");

    // 5. Entdecken-Seite, dann auf „Nur mit Link“ stellen
    await page.goto(BASE + "/discover");
    await page.waitForSelector(".g");
    assert.equal(await page.textContent(".g h2"), "Example Game");
    await shot(page, "hosting-4-entdecken.png");
    ok("Spiel erscheint auf Entdecken");
    await page.goto(BASE + "/dashboard");
    await page.waitForSelector(".game");
    await page.click(".game details.more > summary"); // + Detailed info
    await page.selectOption(".game .morebox select.vis", "unlisted");
    await page.click(".game .morebox button[type=submit]");
    await page.waitForFunction(() => /only for people with the link/.test(document.getElementById("toasts").textContent));
    const disc = await (await fetch(BASE + "/api/discover")).json();
    assert.equal(disc.games.length, 0);
    ok("„Nur mit Link“ verschwindet von Entdecken");

    // 6. Upload per API-Schlüssel (so wird später der Connector hochladen)
    await page.goto(BASE + "/publish"); // "From your AI chat" ist dort schon offen
    await page.click("#connect details.nerd summary"); // „For developers“
    await page.click("#newKey");
    await page.waitForSelector("#keyOut .notice");
    const key = (await page.textContent("#keyOut")).match(/sk_[\w-]+/)[0];
    const r = await fetch(BASE + "/api/games?visibility=public&title=Per%20API", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: fs.readFileSync(FIXTURE) });
    assert.equal(r.status, 201);
    const viaApi = await r.json();
    assert.equal(viaApi.title, "Per API");
    const bad = await fetch(BASE + "/api/games?visibility=public", { method: "POST", headers: { authorization: "Bearer sk_falsch" }, body: "<html></html>" });
    assert.equal(bad.status, 401);
    ok("Upload per API-Schlüssel, falscher Schlüssel abgelehnt");

    // 7. Löschen trennt die Spieler und der Link ist weg
    await page.goto(BASE + "/dashboard");
    await page.waitForSelector(`.game[data-id="${link.split("/").filter(Boolean).pop()}"]`);
    await page.click(`.game[data-id="${link.split("/").filter(Boolean).pop()}"] details.menu > summary`); // ⋯-Menü
    await page.click(`.game[data-id="${link.split("/").filter(Boolean).pop()}"] .del`);
    // eigener Bestätigungsdialog: "Delete" erst nach 5 s klickbar
    assert.ok(await page.isDisabled("#uiOk"), "Löschen erst nach Countdown");
    assert.match(await page.textContent("#uiOk"), /\(5\)/);
    await page.waitForFunction(() => !document.getElementById("uiOk").disabled, null, { timeout: 8000 });
    await page.click("#uiOk");
    await a.waitForFunction(() => /allein spielbar/.test(document.getElementById("status").textContent), null, { timeout: 5000 });
    assert.equal((await fetch(link)).status, 404);
    ok("Löschen: Link gibt 404, Spieler getrennt");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.message, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await new Promise((r) => { srv.once("exit", r); srv.kill(); }); // erst warten, sonst schreibt der Server noch in den Ordner
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
})();
