// Test der Spielvorlage aus der KI-Anleitung (docs/vorlage-spiel.html):
// 1. Chat-Vorschau ohne SDK: Hinweis sichtbar, allein spielbar, keine Fehler.
// 2. Online: zwei Spieler über die fertige Lobby, Gast holt Punkte über den Host, Sieg, Bestenliste gefüllt.
// 3. Die Anleitung (get_game_guide / guide.md) enthält die Vorlage vollständig.
// Start: node test/vorlage.js
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..");
const TEMPLATE = fs.readFileSync(path.join(ROOT, "docs", "vorlage-spiel.html"), "utf8");
const ok = (m) => console.log("✓", m);

(async () => {
  const port = 8000 + Math.floor(Math.random() * 900);
  const B = `http://localhost:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vorlage-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (x) => String(x).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    // ---------- 1. Chat-Vorschau: kein SDK ----------
    const solo = await browser.newPage();
    solo.on("pageerror", (e) => errors.push("solo: " + e.message));
    await solo.setContent(TEMPLATE);
    await solo.waitForSelector("#preview:not([hidden])");
    for (let i = 0; i < 5; i++) { await solo.waitForSelector("#star:not([hidden])"); await solo.click("#star"); }
    await solo.waitForSelector("#end:not([hidden])");
    assert.equal(await solo.textContent("#winner"), "You win!");
    ok("Vorschau ohne SDK: Hinweis sichtbar, allein bis zum Sieg spielbar");

    // ---------- 2. Online mit Lobby und Bestenliste ----------
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "vorlage@example.com" }) })).json();
    const r = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const game = await (await fetch(B + "/api/games", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: TEMPLATE })).json();
    assert.ok(game.url, JSON.stringify(game));
    assert.equal(game.status, "active", "Vorlage darf nicht in der Prüfung hängen bleiben");

    const ctx = await browser.newContext({ viewport: { width: 900, height: 800 } });
    const host = await ctx.newPage(), guest = await ctx.newPage();
    for (const [n, p] of [["host", host], ["guest", guest]]) p.on("pageerror", (e) => errors.push(n + ": " + e.message));
    await host.goto(game.url);
    await host.waitForFunction(() => document.getElementById("__mp_lobby"));
    await guest.goto(host.url());
    const lobbyText = (p) => p.evaluate(() => document.getElementById("__mp_lobby").shadowRoot.textContent);
    await host.waitForFunction(() => /Players · 2/.test(document.getElementById("__mp_lobby").shadowRoot.textContent), null, { timeout: 8000 });
    await guest.waitForFunction(() => /Waiting for the host/.test(document.getElementById("__mp_lobby")?.shadowRoot.textContent || ""), null, { timeout: 8000 });
    assert.ok(await host.isHidden("#preview") && await guest.isHidden("#preview"), "Vorschau-Hinweis darf online nicht erscheinen");
    await host.evaluate(() => [...document.getElementById("__mp_lobby").shadowRoot.querySelectorAll("button")].find(b => /Start game/.test(b.textContent)).click());
    ok("Online: fertige Lobby, Host startet");

    for (let i = 0; i < 5; i++) {
      await guest.waitForFunction((n) => room && room.state.phase === "play" && room.state.round === n && !document.getElementById("star").hidden, i + 1, { timeout: 8000 });
      await guest.click("#star");
    }
    await guest.waitForSelector("#end:not([hidden])", { timeout: 8000 });
    await host.waitForSelector("#end:not([hidden])", { timeout: 8000 });
    assert.equal(await guest.textContent("#winner"), "You win!");
    assert.match(await host.textContent("#winner"), /wins!$/);
    ok("Gast tippt 5x, Host wertet aus, beide sehen das Ende");

    let top;
    for (let i = 0; i < 30; i++) { top = await (await fetch(`${B}/g/${game.id}/_lb/main`)).json(); if (top.entries && top.entries.length >= 2) break; await new Promise(r => setTimeout(r, 200)); }
    assert.equal(top.entries[0].score, 5);
    assert.equal(top.entries.length, 2);
    ok("Bestenliste: beide Ergebnisse eingetragen, Anzeige erscheint");

    // Nochmal: Host schickt alle zurück in die Lobby
    // Bestenliste schließen (Overlay mit „Close“), dann „Play again“
    for (const p of [host, guest]) {
      await p.waitForFunction(() => document.getElementById("__mp_lb"));
      await p.evaluate(() => [...document.getElementById("__mp_lb").shadowRoot.querySelectorAll("button")].find(b => /Close/.test(b.textContent)).click());
    }
    await host.click("#again");
    await guest.waitForFunction(() => getComputedStyle(document.getElementById("__mp_lobby")).display !== "none" && !room.lobby.started, null, { timeout: 8000 });
    ok("„Play again“ bringt alle zurück in die Lobby");

    // ---------- 3. Anleitung enthält die Vorlage ----------
    const guide = await (await fetch(B + "/guide.md")).text();
    assert.ok(guide.includes("## Starter template"), "Abschnitt fehlt");
    assert.ok(guide.includes(TEMPLATE.trim().split("\n").slice(-6).join("\n")), "Vorlage unvollständig in der Anleitung");
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(guide), "Platzhalter in der Anleitung");
    ok("Anleitung enthält die vollständige Vorlage");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e.message, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await new Promise((r) => { srv.once("exit", r); srv.kill(); });
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
})();
