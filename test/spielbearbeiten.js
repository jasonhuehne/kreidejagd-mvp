// Spiel bearbeiten (Jasons UI-Review 2026-12-12): eigene Tags, Edit-Seite /games/<adresse>/edit nur für den Ersteller,
// schlanke Dashboard-Karte (Play/Copy/Boost/Edit/Delete + Quick Edit, Ampel), Löschen mit 5-s-Countdown,
// Spielseite mit Quick Edit und Boost für eigene Spiele.
// Start: node test/spielbearbeiten.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };
const GAME = "<!doctype html><title>Quiz Night</title><body style='font-family:serif'><h1>Quiz</h1><script>Multiplayer.join().then(r => Multiplayer.lobby(r));</script></body>";

async function startServer(dataDir) {
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

(async () => {
  let srv, browser;
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spielbearbeiten-"));
    const s = createStore(dataDir);
    const t = Date.now() - 2 * 86400000;
    s.createUser({ id: "u_p", email: "pia@example.com", role: "user", plan: "pro", handle: "pia", createdAt: t });
    s.createUser({ id: "u_o", email: "otto@example.com", role: "user", plan: "free", handle: "otto", createdAt: t });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const pia = await login("pia@example.com"), otto = await login("otto@example.com");
    const call = (h, method, p, body) => fetch(B + p, { method, redirect: "manual", headers: { ...h, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });

    let r = await fetch(B + "/api/games?title=Quiz%20Night", { method: "POST", headers: { ...pia, "content-type": "text/html" }, body: GAME });
    assert.equal(r.status, 201);
    const game = await r.json();

    // ---------- Eigene Tags ----------
    r = await call(pia, "PATCH", `/api/games/${game.id}`, { tags: ["#Quiz", "party  game", "quiz", "Zeichnen"] });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).tags, ["quiz", "party game", "zeichnen"], "klein, ohne #, ohne Doppelte");
    for (const [tags, why] of [[["a"], "zu kurz"], [["x".repeat(21)], "zu lang"], [["a", "bb", "cc", "dd", "ee", "ff"].slice(1).concat(["gg"]), "mehr als 5"],
      [["quiz!"], "Sonderzeichen"], [["www.x.com"], "Link"], [["fuck"], "Wortfilter"], ["quiz", "keine Liste"]]) {
      assert.equal((await call(pia, "PATCH", `/api/games/${game.id}`, { tags })).status, 400, why);
    }
    assert.equal((await call(otto, "PATCH", `/api/games/${game.id}`, { tags: ["mine"] })).status, 404, "fremdes Spiel");
    assert.deepEqual((await (await fetch(B + `/api/page/game/${game.id}`)).json()).tags, ["quiz", "party game", "zeichnen"]);
    const disc = await (await fetch(B + "/api/discover")).json();
    assert.deepEqual((disc.games || []).find(g => g.id === game.id).tags, ["quiz", "party game", "zeichnen"], "Discover zeigt Tags");
    ok("Eigene Tags: max. 5, 2–20 Zeichen, Buchstaben/Ziffern/Leerzeichen/Bindestrich, Wortfilter, auf Spielseite und Discover");

    // ---------- Edit-Seite nur für den Ersteller ----------
    r = await fetch(B + `/games/${game.id}/edit`, { redirect: "manual" });
    assert.equal(r.status, 302); assert.match(r.headers.get("location"), /login/);
    assert.equal((await call(otto, "GET", `/games/${game.id}/edit`)).status, 404, "fremdes Spiel: 404");
    assert.equal((await call(pia, "GET", `/games/${game.id}/edit`)).status, 200);
    r = await call(pia, "GET", `/customize?game=${game.id}`);
    assert.equal(r.status, 302); assert.equal(r.headers.get("location"), `/games/${game.id}/edit#customize`);
    ok("Edit-Seite: ohne Login zur Anmeldung, fremdes Spiel 404, /customize leitet auf die Edit-Seite");

    // ---------- Browser ----------
    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const ctxOf = async (h) => { const c = await browser.newContext(); await c.addCookies([{ name: h.cookie.split("=")[0], value: h.cookie.split("=").slice(1).join("="), url: B }]); return c; };
    const errors = [];
    const page = await (await ctxOf(pia)).newPage();
    page.on("pageerror", (e) => errors.push(e.message));

    // Dashboard-Karte
    await page.goto(B + "/dashboard");
    const card = `.game[data-id="${game.id}"]`;
    await page.waitForSelector(card);
    assert.deepEqual((await page.locator(`${card} .actions .btn`).allTextContents()).map(x => x.trim().replace(/Pro$/, "")), ["Play", "Copy link", "Boost", "Edit", "Delete"]);
    assert.equal(await page.locator(`${card} button.boost`).count(), 1, "Pro: Boost-Knopf");
    assert.equal(await page.getAttribute(`${card} a.edit`, "href"), `/games/${game.id}/edit`);
    assert.equal(await page.textContent(`${card} .lamp.green`), "Online", "Ampel grün");
    assert.deepEqual(await page.locator(`${card} .gtag`).allTextContents(), ["quiz", "party game", "zeichnen"], "eigene Tags statt SDK-Bausteine");
    assert.equal(await page.locator(`${card} .tag2, ${card} details, ${card} .menu`).count(), 0, "kein Menü, keine Baustein-Tags");
    assert.match(await page.textContent("#planTerm"), /Given by the team|Renews|Ends/, "Pro: Laufzeit");
    assert.match(await page.textContent("#usageTip"), /Games.*Storage.*Boosts/s, "Nutzung beim Überfahren");
    // Quick Edit direkt auf der Karte
    await page.fill(`${card} input.t`, "Quiz Night 2");
    await page.press(`${card} input.t`, "Enter");
    await page.waitForFunction(() => /Saved|renamed|Quiz Night 2/.test(document.getElementById("toasts").textContent));
    // Löschen: Countdown, Abbrechen lässt das Spiel stehen
    await page.click(`${card} .del`);
    await page.waitForSelector("dialog.ui-dlg[open]");
    assert.ok(await page.isDisabled("#uiOk"));
    assert.match(await page.textContent("#uiOk"), /Delete game \(5\)/);
    await page.click("#uiCancel");
    assert.equal((await call(pia, "GET", `/api/games/${game.id}`)).status, 200);
    assert.equal((await (await call(pia, "GET", `/api/games/${game.id}`)).json()).title, "Quiz Night 2");
    ok("Dashboard: Karte nur Play/Copy/Boost/Edit/Delete, Ampel, eigene Tags, Quick Edit, Laufzeit + Nutzung on hover, Löschen mit 5-s-Countdown");

    // Edit-Seite: Tags und Bausteine
    await page.goto(B + `/games/${game.id}/edit`);
    await page.waitForSelector("#qe .taginput");
    assert.equal(await page.textContent("#type"), "Multiplayer");
    assert.deepEqual(await page.locator("#customize .uses .pill").allTextContents(), ["Lobby", "Chat"]);
    for (const id of ["link", "customize", "files", "stats", "comments", "delete"]) assert.equal(await page.locator("#" + id).count(), 1, "Abschnitt " + id);
    await page.fill("#qe .taginput", "trivia");
    await page.press("#qe .taginput", "Enter");
    await page.click("#qe button[type=submit]");
    await page.waitForFunction(() => /Saved/.test(document.getElementById("toasts").textContent));
    assert.deepEqual((await (await call(pia, "GET", `/api/games/${game.id}`)).json()).tags, ["quiz", "party game", "zeichnen", "trivia"]);
    ok("Edit-Seite: alle Abschnitte, Spieltyp und Bausteine, Tags setzen");

    // Spielseite: eigenes Spiel mit Quick Edit und Boost
    await page.goto(B + `/games/${game.id}`);
    await page.waitForSelector("#ownerTools:not([hidden]) #quickEdit");
    assert.equal(await page.locator("#ownerTools .boost").count(), 1, "Boost für eigenes Spiel (Pro)");
    assert.equal(await page.getAttribute("#editGame", "href"), `/games/${game.id}/edit`);
    await page.click("#quickEdit");
    await page.fill("#qeBox input.qe-title", "Quiz Night 3");
    await page.click("#qeBox button[type=submit]");
    await page.waitForFunction(() => /Quiz Night 3/.test(document.querySelector("h1").textContent), null, { timeout: 8000 });
    const op = await (await ctxOf(otto)).newPage();
    await op.goto(B + `/games/${game.id}`);
    await op.waitForSelector("h1");
    await op.waitForTimeout(500);
    assert.ok(await op.locator("#ownerTools").isHidden(), "fremde Spieler sehen keine Bearbeiten-Werkzeuge");
    assert.deepEqual(await op.locator("#tags .gtag").allTextContents(), ["quiz", "party game", "zeichnen", "trivia"]);
    ok("Spielseite: eigenes Spiel mit Ampel, Quick Edit, Boost, Edit-Link; andere sehen nur die Tags");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
