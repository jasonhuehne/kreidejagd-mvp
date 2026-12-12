// Demo-Spiel für die Investor-Demo (docs/demo-spiel.html, "Color Rush"): alle SDK-Bausteine auf zwei Geräten.
// Laptop (Host) + Handy (iPhone-Emulation): fertige Lobby, Chat, Server-Host, geteilter Zustand, Bestenliste,
// "Play again" zurück in die Lobby, Host-Wechsel wenn der Host geht. Dazu die Chat-Vorschau ohne SDK.
// Start: node test/demo-spiel.js
"use strict";
const { chromium, devices } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..");
const GAME = fs.readFileSync(path.join(ROOT, "docs", "demo-spiel.html"), "utf8");
const ok = (m) => console.log("✓", m);
const SHOTS = process.env.SHOTS;   // Ordner für Screenshots (optional)

(async () => {
  const port = 8000 + Math.floor(Math.random() * 900);
  const B = `http://localhost:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", RELAY_GRACE_MS: "1500" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (x) => String(x).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    // ---------- Chat-Vorschau ohne SDK ----------
    const solo = await browser.newPage();
    solo.on("pageerror", (e) => errors.push("solo: " + e.message));
    await solo.setContent(GAME);
    await solo.waitForSelector("#preview:not([hidden])");
    for (let i = 0; i < 8; i++) {
      await solo.waitForFunction(() => S().phase === "play");
      await solo.evaluate(() => pick(S().ink));
    }
    await solo.waitForSelector("#end:not([hidden])");
    assert.equal(await solo.textContent("#winner"), "You win!");
    ok("Vorschau: allein spielbar, Hinweis sichtbar");

    // ---------- Hochladen ----------
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "demo@example.com" }) })).json();
    const r = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const game = await (await fetch(B + "/api/games", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: GAME })).json();
    assert.equal(game.status, "active", JSON.stringify(game));
    ok("Upload aktiv, Typ: " + game.type);

    // ---------- Zwei Geräte ----------
    const laptop = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    const phone = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
    for (const [n, p] of [["laptop", laptop], ["phone", phone]]) p.on("pageerror", (e) => errors.push(n + ": " + e.message));
    const shadow = (p, id) => p.evaluate((id) => document.getElementById(id)?.shadowRoot.textContent || "", id);
    await laptop.goto(game.url);
    await laptop.waitForFunction(() => document.getElementById("__mp_lobby"));
    await phone.goto(laptop.url());
    await laptop.waitForFunction(() => /Players · 2/.test(document.getElementById("__mp_lobby").shadowRoot.textContent), null, { timeout: 8000 });
    await phone.waitForFunction(() => /Waiting for the host/.test(document.getElementById("__mp_lobby")?.shadowRoot.textContent || ""), null, { timeout: 8000 });
    if (SHOTS) { await laptop.screenshot({ path: SHOTS + "/1-lobby-laptop.png" }); await phone.screenshot({ path: SHOTS + "/2-lobby-handy.png" }); }
    ok("Lobby auf Laptop und Handy, Handy wartet auf Host");

    await laptop.evaluate(() => [...document.getElementById("__mp_lobby").shadowRoot.querySelectorAll("button")].find(b => /Start game/.test(b.textContent)).click());
    await phone.waitForFunction(() => room && room.chat && document.getElementById("__mp_chat"), null, { timeout: 8000 });
    await phone.evaluate(() => room.chat.send("hi from my phone"));
    await laptop.waitForFunction(() => room.chat.messages().some(m => m.text === "hi from my phone"), null, { timeout: 8000 });
    ok("Chat: Chatfenster da, Nachricht vom Handy kommt am Laptop an");
    // 8 Runden: Handy trifft 5x, Laptop 2x, eine Runde tippen beide falsch
    for (let i = 1; i <= 8; i++) {
      await phone.waitForFunction((n) => room.state.phase === "play" && room.state.round === n, i, { timeout: 8000 });
      await laptop.waitForFunction((n) => room.state.phase === "play" && room.state.round === n, i, { timeout: 8000 });
      if (i === 1 && SHOTS) { await laptop.screenshot({ path: SHOTS + "/3-runde-laptop.png" }); await phone.screenshot({ path: SHOTS + "/4-runde-handy.png" }); }
      if (i === 3) {   // beide falsch: niemand bekommt den Punkt
        await phone.evaluate(() => pick((room.state.ink + 1) % 4));
        await laptop.waitForFunction(() => room.state.out.length === 1);
        await laptop.evaluate(() => pick((room.state.ink + 1) % 4));
      } else if (i % 4 === 0) {
        await laptop.evaluate(() => pick(room.state.ink));
      } else {
        await phone.evaluate(() => { const b = document.querySelectorAll("#choices button")[room.state.ink]; b.click(); });
      }
    }
    await phone.waitForSelector("#end:not([hidden])", { timeout: 8000 });
    await laptop.waitForSelector("#end:not([hidden])", { timeout: 8000 });
    assert.equal(await phone.textContent("#winner"), "You win!");
    const scores = await laptop.evaluate(() => room.state.scores);
    assert.deepEqual(Object.values(scores).sort(), [1, 4], JSON.stringify(scores));   // je 1 Fehler: Handy 5-1, Laptop 2-1
    ok("8 Runden über Host + geteilten Zustand, Fehler kosten einen Punkt, Handy gewinnt");

    let top;
    for (let i = 0; i < 30; i++) { top = await (await fetch(`${B}/g/${game.id}/_lb/main`)).json(); if (top.entries && top.entries.length >= 2) break; await new Promise(r => setTimeout(r, 200)); }
    assert.equal(top.entries.length, 2); assert.equal(top.entries[0].score, 4);
    await phone.waitForFunction(() => document.getElementById("__mp_lb"));
    if (SHOTS) { await laptop.screenshot({ path: SHOTS + "/5-ende-laptop.png" }); await phone.screenshot({ path: SHOTS + "/6-ende-handy.png" }); }
    ok("Bestenliste gefüllt und eingeblendet");

    for (const p of [laptop, phone]) await p.evaluate(() => [...document.getElementById("__mp_lb").shadowRoot.querySelectorAll("button")].find(b => /Close/.test(b.textContent)).click());
    await laptop.click("#again");
    await phone.waitForFunction(() => !room.lobby.started, null, { timeout: 8000 });
    ok("„Play again“ bringt beide zurück in die Lobby");

    // Host geht: Handy wird Host
    await laptop.context().close();
    await phone.waitForFunction(() => room.isHost, null, { timeout: 20000 });
    ok("Laptop geht, Handy wird Host");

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
