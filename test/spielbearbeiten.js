// Spiel bearbeiten (Jasons UI-Review 2026-12-12): eigene Tags, Edit-Seite /games/<adresse>/edit nur für den Ersteller,
// Dashboard-Karte in einer Reihe (Play, Copy, ⋯-Menü), "+ Detailed info" mit Save, Ampel, Löschen mit 5-s-Countdown,
// Spielseite mit Boost und Edit-Link für eigene Spiele.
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

    let r = await fetch(B + "/api/games?visibility=public&title=Quiz%20Night", { method: "POST", headers: { ...pia, "content-type": "text/html" }, body: GAME });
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
    assert.equal(r.status, 302); assert.equal(r.headers.get("location"), `/games/${game.id}/edit#settings`);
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
    // eine Reihe: Play, Share, ⋯ (Boost, Edit, Delete)
    assert.deepEqual((await page.locator(`${card} .actions > .btn, ${card} .actions > details > summary`).allTextContents()).map(x => x.trim()), ["Play", "Share", "⋯"]);
    const tops = await page.evaluate((c) => [...document.querySelectorAll(`${c} .actions > *`)].map(x => Math.round(x.getBoundingClientRect().top)), card);
    assert.equal(new Set(tops).size, 1, "Aktionen in einer Reihe");
    assert.ok(!(await page.isVisible(`${card} .del`)), "Delete steckt im Menü");
    await page.click(`${card} details.menu > summary`);
    assert.deepEqual((await page.locator(`${card} .pop .btn`).allTextContents()).map(x => x.trim().replace(/Pro$/, "")), ["Boost", "Edit", "Delete"]);
    assert.equal(await page.getAttribute(`${card} a.edit`, "href"), `/games/${game.id}/edit`);
    await page.click("h1"); // Klick daneben schließt das Menü
    assert.ok(!(await page.isVisible(`${card} .del`)));
    assert.equal(await page.textContent(`${card} .lamp.green`), "Online", "Ampel grün");
    assert.deepEqual(await page.locator(`${card} .tags .gtag`).allTextContents(), ["Multiplayer", "quiz", "party game", "zeichnen"], "Spieltyp automatisch, dann eigene Tags, keine SDK-Bausteine");
    assert.equal(await page.locator(`${card} .tags .gtag.auto`).count(), 1);
    assert.equal(await page.locator(`${card} .tag2, ${card} input, ${card} > div select, ${card} .addtags`).count(), 0, "keine Eingabefelder, keine Sichtbarkeit, keine Baustein-Tags auf der Karte");
    assert.match(await page.textContent("#planTerm"), /Given by the team|Renews|Ends/, "Pro: Laufzeit");
    assert.equal(await page.locator("#comparePlans").count(), 0, "Pro: kein Planvergleich im Dashboard");
    assert.match(await page.textContent("#usageTip"), /Games.*Storage.*Boost\s*1 available/s, "Nutzung beim Überfahren");
    assert.doesNotMatch(await page.textContent("#usageTip"), /null/);
    assert.equal(await page.textContent("#managePlan"), "Manage plan", "Pro ohne Abo: Manage plan");
    // + Detailed info: Angaben, dazu Name/Sichtbarkeit/Beschreibung/Tags mit Save
    await page.click(`${card} details.more > summary`);
    await page.waitForSelector(`${card} .morebox dl`);
    assert.equal(await page.getAttribute(`${card} .morebox a.btn.advanced`, "href"), `/games/${game.id}/edit`, "Advanced options als Knopf");
    assert.doesNotMatch(await page.textContent(`${card} .morebox dl`), /More|Advanced/);
    assert.doesNotMatch(await page.textContent(`${card} .morebox`), /Uses|Lobby, Chat|Next boost/, "keine Bausteine, kein Boost-Hinweis pro Spiel");
    await page.fill(`${card} .morebox input.qe-title`, "Quiz Night 2");
    await page.selectOption(`${card} .morebox select.vis`, "unlisted");
    await page.fill(`${card} .morebox .taginput`, "party");
    await page.press(`${card} .morebox .taginput`, "Enter");
    await page.click(`${card} .morebox button[type=submit]`);
    await page.waitForFunction(() => /only for people with the link/.test(document.getElementById("toasts").textContent));
    let saved = await (await call(pia, "GET", `/api/games/${game.id}`)).json();
    assert.equal(saved.title, "Quiz Night 2"); assert.equal(saved.visibility, "unlisted");
    assert.deepEqual(saved.tags, ["quiz", "party game", "zeichnen", "party"]);
    await page.waitForFunction((c) => document.querySelector(`${c} .t`).textContent === "Quiz Night 2", card);
    assert.equal((await call(pia, "PATCH", `/api/games/${game.id}`, { visibility: "public", tags: ["quiz", "party game", "zeichnen"] })).status, 200);
    // Löschen: Countdown, Abbrechen lässt das Spiel stehen
    await page.goto(B + "/dashboard");
    await page.waitForSelector(card);
    await page.click(`${card} details.menu > summary`);
    await page.click(`${card} .del`);
    await page.waitForSelector("dialog.ui-dlg[open]");
    assert.ok(await page.isDisabled("#uiOk"));
    assert.match(await page.textContent("#uiOk"), /Delete game \(5\)/);
    await page.click("#uiCancel");
    assert.equal((await call(pia, "GET", `/api/games/${game.id}`)).status, 200);
    ok("Dashboard: Karte in einer Reihe (Play, Copy, ⋯ mit Boost/Edit/Delete), Ampel, eigene Tags, + Detailed info mit Save, Laufzeit + Nutzung on hover, Löschen mit 5-s-Countdown");

    // Edit-Seite: Tags und Bausteine
    await page.goto(B + `/games/${game.id}/edit`);
    await page.waitForSelector("#qe .taginput");
    assert.equal(await page.textContent("#type"), "Multiplayer");
    assert.equal(await page.locator("#settings .pill:not(.gs-preset)").count(), 0, "keine Baustein-Tags");
    for (const id of ["link", "settings", "files", "stats", "comments", "delete"]) assert.equal(await page.locator("#" + id).count(), 1, "Abschnitt " + id);
    assert.deepEqual(await page.$$eval("#sections > section", (l) => l.slice(0, 2).map((x) => x.id)), ["settings", "link"], "Game settings zuerst, dann Link & address (Jason 2026-12-13)");
    await page.fill("#qe .taginput", "trivia");
    await page.press("#qe .taginput", "Enter");
    await page.click("#qe button[type=submit]");
    await page.waitForFunction(() => /Saved/.test(document.getElementById("toasts").textContent));
    assert.deepEqual((await (await call(pia, "GET", `/api/games/${game.id}`)).json()).tags, ["quiz", "party game", "zeichnen", "trivia"]);
    ok("Edit-Seite: alle Abschnitte, Spieltyp und Bausteine, Tags setzen");

    // Titelbild zuschneiden (public/cropper.js): großes Bild im Querformat 5:2, links rot, rechts blau
    const big = Buffer.from((await page.evaluate(() => {
      const c = document.createElement("canvas"); c.width = 2000; c.height = 800;
      const x = c.getContext("2d"); x.fillStyle = "#d00"; x.fillRect(0, 0, 1000, 800); x.fillStyle = "#00d"; x.fillRect(1000, 0, 1000, 800);
      return c.toDataURL("image/png");
    })).split(",")[1], "base64");
    const pick = () => page.setInputFiles("#cvup", { name: "wide.png", mimeType: "image/png", buffer: big });
    await pick();
    await page.waitForSelector("dialog.crop-dlg .crop-stage");
    await page.click("dialog.crop-dlg >> text=Cancel");
    await page.waitForSelector("dialog.crop-dlg", { state: "detached" });
    assert.equal((await (await call(pia, "GET", `/api/games/${game.id}`)).json()).coverSource !== "upload", true, "Abbrechen lädt nichts hoch");
    await pick();
    const stage = page.locator("dialog.crop-dlg .crop-stage");
    await stage.waitFor();
    assert.ok(await stage.evaluate((s) => s === document.activeElement), "Rahmen hat den Fokus (Tastatur)");
    // Tastatur: zoomen und ganz nach links schieben → Ausschnitt rein rot; Regler folgt
    for (let i = 0; i < 4; i++) await page.keyboard.press("+");
    assert.ok(Number(await page.inputValue("dialog.crop-dlg .crop-zoom")) > 1.3, "Zoom per Taste");
    for (let i = 0; i < 30; i++) await page.keyboard.press("Shift+ArrowLeft");
    const pvLeft = await page.$eval("dialog.crop-dlg canvas.crop-pv", (c) => Array.from(c.getContext("2d").getImageData(c.width - 2, c.height / 2, 1, 1).data));
    assert.ok(pvLeft[0] > 180 && pvLeft[2] < 60, "Vorschau rechts noch rot: " + pvLeft);
    // Ziehen mit der Maus nach links → rechte (blaue) Seite sichtbar
    const bb = await stage.boundingBox();
    await page.mouse.move(bb.x + bb.width - 10, bb.y + bb.height / 2); await page.mouse.down();
    await page.mouse.move(bb.x + 10, bb.y + bb.height / 2, { steps: 5 }); await page.mouse.move(bb.x - 2000, bb.y + bb.height / 2, { steps: 5 }); await page.mouse.up();
    const pvRight = await page.$eval("dialog.crop-dlg canvas.crop-pv", (c) => Array.from(c.getContext("2d").getImageData(2, c.height / 2, 1, 1).data));
    assert.ok(pvRight[2] > 180 && pvRight[0] < 60, "nach dem Ziehen blau: " + pvRight);
    await page.click("dialog.crop-dlg >> text=Save picture");
    await page.waitForFunction(() => /New cover picture saved/.test(document.getElementById("toasts").textContent));
    const cv = await (await call(pia, "GET", `/api/games/${game.id}`)).json();
    assert.equal(cv.coverSource, "upload");
    const dims = await page.evaluate((src) => new Promise((res) => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext("2d"); x.drawImage(i, 0, 0); res([i.naturalWidth, i.naturalHeight, Array.from(x.getImageData(5, 5, 1, 1).data)]); }; i.src = src; }), cv.cover);
    assert.ok(dims[0] <= 1280 && Math.abs(dims[0] / dims[1] - 16 / 9) < 0.01, "16:9, höchstens 1280 breit: " + dims);
    assert.ok(dims[2][2] > 180 && dims[2][0] < 60, "gespeichert ist der gewählte Ausschnitt (blau)");
    ok("Titelbild: Zuschneide-Dialog 16:9 (Abbrechen, Tastatur, Ziehen, Vorschau), gespeichertes Bild ist der Ausschnitt");

    // Spielseite: eigenes Spiel mit Quick Edit und Boost
    await page.goto(B + `/games/${game.id}`);
    await page.waitForSelector("#ownerTools:not([hidden]) #editGame");
    assert.equal(await page.locator("#quickEdit, #ownerTools input").count(), 0, "Bearbeiten nur auf der Edit-Seite");
    assert.equal(await page.locator("#ownerTools .boost").count(), 1, "Boost für eigenes Spiel (Pro)");
    assert.equal(await page.getAttribute("#editGame", "href"), `/games/${game.id}/edit`);
    const op = await (await ctxOf(otto)).newPage();
    await op.goto(B + `/games/${game.id}`);
    await op.waitForSelector("h1");
    await op.waitForTimeout(500);
    assert.ok(await op.locator("#ownerTools").isHidden(), "fremde Spieler sehen keine Bearbeiten-Werkzeuge");
    assert.deepEqual(await op.locator("#tags .gtag").allTextContents(), ["Multiplayer", "quiz", "party game", "zeichnen", "trivia"]);
    ok("Spielseite: eigenes Spiel mit Ampel, Boost, Edit-Link; andere sehen nur die Tags");

    // Boost zählt für den Account: Wartezeit nur in der Nutzung, nicht pro Spiel
    const other = await (await fetch(B + "/api/games?visibility=public&title=Second", { method: "POST", headers: { ...pia, "content-type": "text/html" }, body: "<!doctype html><title>Second</title><p>solo</p>" })).json();
    assert.equal((await call(pia, "POST", `/api/games/${game.id}/boost`)).status, 200);
    await page.goto(B + "/dashboard");
    await page.waitForSelector(`.game[data-id="${other.id}"]`);
    assert.equal(await page.evaluate((c) => document.querySelector(`${c} .name .boosted`).firstChild.textContent, card), "Boosted", "Boosted neben dem Namen");
    assert.ok(!(await page.isVisible(`${card} .name .boosted .tip`)));
    await page.hover(`${card} .name .boosted`);
    assert.match(await page.textContent(`${card} .name .boosted .tip`), /\d+ h left · until .*Included in your Pro plan/s, "Hinweis beim Überfahren");
    assert.ok(await page.isVisible(`${card} .name .boosted .tip`));
    assert.deepEqual(await page.locator(`.game[data-id="${other.id}"] .tags .gtag`).allTextContents(), ["Singleplayer"]);
    // Menü: Boost immer da, mit Pro-Zeichen; laufender Boost lässt sich auf ein anderes Spiel umlegen
    await page.click(`${card} details.menu > summary`);
    assert.match(await page.textContent(`${card} .pop`), /Boosted · \d+ h left/);
    await page.click("h1");
    const oc = `.game[data-id="${other.id}"]`;
    await page.click(`${oc} details.menu > summary`);
    assert.deepEqual((await page.locator(`${oc} .pop .btn`).allTextContents()).map(x => x.trim()), ["Move boost herePro", "Edit", "Delete"]);
    assert.equal(await page.locator(`${oc} .pop .boost .pro-badge`).count(), 1, "Pro-Zeichen am Boost");
    assert.doesNotMatch(await page.textContent(oc), /Next boost/);
    const until = (await (await call(pia, "GET", `/api/games/${game.id}`)).json()).boostedUntil;
    await page.click(`${oc} .pop .boost`);
    await page.waitForSelector("dialog.ui-dlg[open]");
    assert.match(await page.textContent("dialog.ui-dlg"), /Move your boost from “Quiz Night \d” to “Second”/);
    await page.click("#uiOk");
    await page.waitForFunction(() => /Boost moved to “Second”/.test(document.getElementById("toasts").textContent));
    assert.equal((await (await call(pia, "GET", `/api/games/${other.id}`)).json()).boostedUntil, until, "gleiche Endzeit");
    assert.equal((await (await call(pia, "GET", `/api/games/${game.id}`)).json()).boostedUntil, null);
    await page.waitForFunction((oc) => document.querySelector(`${oc} .name .boosted`), oc);
    assert.match(await page.textContent("#usageTip"), /Boost\s*on “Second”/, "laufender Boost account-weit");
    await page.goto(B + `/games/${other.id}/edit`);
    await page.waitForSelector("#qe");
    assert.doesNotMatch(await page.textContent("body"), /Next boost/);
    // API: ohne move kein zweiter Boost, mit move umlegen
    let rb = await call(pia, "POST", `/api/games/${game.id}/boost`, {});
    assert.equal(rb.status, 409); assert.match((await rb.json()).error, /Move it/);
    rb = await call(pia, "POST", `/api/games/${game.id}/boost`, { move: true });
    assert.equal(rb.status, 200);
    assert.equal((await (await call(pia, "GET", `/api/games/${game.id}`)).json()).boostedUntil, until);
    const free = await (await fetch(B + "/api/games?visibility=public&title=Free%20One", { method: "POST", headers: { ...otto, "content-type": "text/html" }, body: "<!doctype html><title>Free One</title><p>x</p>" })).json();
    const fp = await (await ctxOf(otto)).newPage();
    await fp.goto(B + "/dashboard");
    await fp.click(`.game[data-id="${free.id}"] details.menu > summary`);
    assert.equal(await fp.locator(`.game[data-id="${free.id}"] .pop .pro-lock`).count(), 1, "Free: Boost mit Pro-Schloss im Menü");
    ok("Boost im Menü immer sichtbar mit Pro-Zeichen; laufenden Boost auf anderes Spiel umlegen (gleiche Endzeit); Wartezeit nur account-weit");

    // Ungelistetes Spiel (Fall "Color Rush"): Boost/"Move boost here" sichtbar, aber ausgegraut mit Grund, Klick erklärt es
    const hidden = await (await fetch(B + "/api/games?visibility=public&title=Color%20Rush", { method: "POST", headers: { ...pia, "content-type": "text/html" }, body: "<!doctype html><title>Color Rush</title><p>x</p>" })).json();
    assert.equal((await call(pia, "PATCH", `/api/games/${hidden.id}`, { visibility: "unlisted" })).status, 200);
    rb = await call(pia, "POST", `/api/games/${hidden.id}/boost`, { move: true });
    assert.equal(rb.status, 409); assert.match((await rb.json()).error, /Only public games can be boosted\. “Color Rush” is unlisted; make it public first\./);
    const hc = `.game[data-id="${hidden.id}"]`;
    await page.goto(B + "/dashboard");
    await page.click(`${hc} details.menu > summary`);
    assert.match(await page.textContent(`${hc} .pop .boost.blocked`), /Move boost here.*Public games only/s, "Grund direkt im Menü");
    assert.equal(await page.getAttribute(`${hc} .pop .boost`, "aria-disabled"), "true");
    await page.click(`${hc} .pop .boost`, { force: true }); // aria-disabled: Playwright klickt sonst nicht, echte Nutzer schon
    await page.waitForFunction(() => /“Color Rush” is unlisted\. Only public games can be boosted/.test(document.getElementById("toasts").textContent));
    assert.equal(await page.locator("dialog.ui-dlg[open]").count(), 0, "kein Bestätigungsdialog");
    for (const url of [`/games/${hidden.id}`, `/games/${hidden.id}/edit`]) {
      await page.goto(B + url);
      await page.waitForSelector(".boost.blocked");
      assert.match(await page.textContent(".boost.blocked"), /Public games only/, `ausgegrauter Boost auf ${url}`);
    }
    ok("Ungelistetes Spiel: Boost ausgegraut mit Grund (Menü, Spielseite, Edit-Seite), Klick erklärt, API-Meldung klar");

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
