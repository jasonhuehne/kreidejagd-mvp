// Bestenliste (optionaler Baustein): Logik mit Grenzen, HTTP-API für Spiele (ohne Account, CORS),
// Besitzer-Ansicht/Zurücksetzen im Dashboard, SDK und fertige Anzeige im gehosteten Spiel.
// Start: node test/leaderboard.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { createStore } = require("../lib/store");
const { createLeaderboards } = require("../lib/leaderboard");
const { PLANS } = require("../lib/limits");

const ok = (m) => console.log("✓", m);

(async () => {
  let srv, browser;
  try {
    // ---------- Logik ----------
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-"));
    const store = createStore(dir);
    const lb = createLeaderboards({ store, limitsFor: () => ({ leaderboard: { maxBoards: 2, maxEntries: 3, maxNameChars: 5, submitsPerMin: 10 } }),
      cleanName: (n, max) => String(n || "").trim().slice(0, max) });
    assert.equal(lb.submit("g1", "main", { name: "Anna", score: 10 }).rank, 1);
    assert.equal(lb.submit("g1", "main", { name: "anna", score: 5 }).improved, false, "schlechterer Wert zählt nicht");
    assert.equal(lb.submit("g1", "main", { name: "Ben", score: 20 }).rank, 1);
    lb.submit("g1", "main", { name: "Cem", score: 7 });
    const d = lb.submit("g1", "main", { name: "Dora", score: 1 });
    assert.equal(d.rank, null, "nicht unter den besten maxEntries");
    assert.deepEqual(lb.top("g1", "main").entries.map(e => [e.rank, e.name, e.score]), [[1, "Ben", 20], [2, "Anna", 10], [3, "Cem", 7]]);
    assert.equal(lb.submit("g1", "main", { name: "Verylongname", score: 99 }).name, "Veryl");
    lb.submit("g1", "time", { name: "Anna", score: 30.5, order: "asc" });
    assert.equal(lb.submit("g1", "time", { name: "Anna", score: 25, order: "desc" }).improved, true, "Reihenfolge bleibt asc: kleiner ist besser");
    assert.throws(() => lb.submit("g1", "third", { name: "A", score: 1 }), (e) => e.status === 409);
    assert.throws(() => lb.submit("g1", "main", { name: "A", score: "12" }), (e) => e.status === 400);
    assert.throws(() => lb.submit("g1", "main", { name: "A", score: Infinity }), (e) => e.status === 400);
    assert.throws(() => lb.submit("g1", "main", { name: " ", score: 1 }), (e) => e.status === 400);
    assert.throws(() => lb.submit("g1", "../x", { name: "A", score: 1 }), (e) => e.status === 400);
    lb.reset("g1", "time");
    assert.deepEqual(store.leaderboardNames("g1"), ["main"]);
    ok("Logik: Bestwert pro Name, Rangfolge, maxEntries, maxBoards, Reihenfolge asc/desc, Eingaben geprüft, Zurücksetzen");

    // ---------- Server ----------
    const port = 8000 + Math.floor(Math.random() * 900);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-srv-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "lb@example.com" }) })).json();
    const u = new URL(devLink);
    const r = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: u.searchParams.get("token") }) });
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const html = `<!doctype html><html><head><title>Score Test</title></head><body><h1>Score Test</h1></body></html>`;
    const game = await (await fetch(B + "/api/games?title=Score", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: html })).json();
    const LB = `${B}/g/${game.id}/_lb/main`;

    // Vom Spiel aus: ohne Cookie, CORS offen, text/plain ohne Vorab-Anfrage
    let res = await fetch(LB, { method: "POST", headers: { "content-type": "text/plain", origin: "null" }, body: JSON.stringify({ name: "Lea https://x.example", score: 42 }) });
    assert.equal(res.status, 200); assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal((await res.json()).name, "Lea", "Name gefiltert (Links raus)");
    const top = await (await fetch(LB)).json();
    assert.deepEqual(top.entries.map(e => [e.name, e.score]), [["Lea", 42]]);
    assert.equal((await fetch(`${B}/g/${game.id}/_lb/zweite`, { method: "POST", body: JSON.stringify({ name: "A", score: 1 }) })).status, 409, `Free: ${PLANS.free.leaderboard.maxBoards} Bestenliste`);
    assert.equal((await fetch(`${B}/g/nichtda1/_lb/main`)).status, 404);
    // Ratenlimit pro IP und Spiel
    let limited = 0;
    for (let i = 0; i < PLANS.free.leaderboard.submitsPerMin + 2; i++) {
      const x = await fetch(LB, { method: "POST", body: JSON.stringify({ name: "Spam" + i, score: i }) });
      if (x.status === 429) limited++;
    }
    assert.ok(limited >= 2, "zu viele Einträge pro Minute werden abgewiesen");
    ok("HTTP: Spiel trägt ohne Account ein, CORS offen, Namen gefiltert, Free-Grenze Bestenlisten, Ratenlimit");

    // Besitzer: Dashboard-API
    const H = { cookie, "x-requested-with": "app" };
    const view = (await (await fetch(`${B}/api/games`, { headers: H })).json()).games[0];
    assert.equal(view.leaderboards, 1);
    const owned = await (await fetch(`${B}/api/games/${game.id}/leaderboards`, { headers: H })).json();
    assert.equal(owned.leaderboards[0].board, "main"); assert.ok(owned.leaderboards[0].entries.length >= 1);
    const other = await (async () => {
      const { devLink: l } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "fremd@example.com" }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(l).searchParams.get("token") }) });
      return v.headers.get("set-cookie").split(";")[0];
    })();
    assert.equal((await fetch(`${B}/api/games/${game.id}/leaderboards/main`, { method: "DELETE", headers: { cookie: other, "x-requested-with": "app" } })).status, 404, "fremde Spiele nicht");
    assert.equal((await fetch(`${B}/api/games/${game.id}/leaderboards/main`, { method: "DELETE", headers: H })).status, 200);
    assert.equal((await (await fetch(LB)).json()).entries.length, 0);
    ok("Dashboard-API: Besitzer sieht und setzt zurück, Fremde nicht");

    // SDK im gehosteten Spiel (Sandbox, Origin null) und fertige Anzeige
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    const game2 = await (await fetch(B + "/api/games?title=Score2", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: html })).json();
    await page.goto(game2.url);
    const sub = await page.evaluate(async () => {
      const lb = Multiplayer.leaderboard();
      const a = await lb.submit(7, { name: "Mo" });
      await lb.submit(9, { name: "Ida" });
      return { a, top: await lb.top(5) };
    });
    assert.equal(sub.a.rank, 1); assert.deepEqual(sub.top.entries.map(e => e.name), ["Ida", "Mo"]);
    await page.evaluate(() => Multiplayer.leaderboardBox("main"));
    await page.waitForFunction(() => /Ida/.test(document.getElementById("__mp_lb").shadowRoot.textContent));
    await page.screenshot({ path: path.join(os.tmpdir(), "leaderboard.png") });
    assert.deepEqual(errors, []);
    ok("SDK: eintragen und lesen aus der Sandbox, fertige Anzeige");

    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
