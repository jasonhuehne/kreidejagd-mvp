// Baustein-Konfigurator: Aussehen der fertigen SDK-Ansichten pro Spiel im Dashboard einstellen.
// Start: node test/configurator.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { sanitizeUi } = require("../lib/ui-config");

const ok = (m) => console.log("✓", m);

(async () => {
  let srv, browser;
  try {
    // Nur erlaubte Werte kommen durch (der Wert landet im Spiel)
    assert.deepEqual(sanitizeUi({ theme: { accent: "#FF00AA", background: "red", text: "#000000;}", font: "comic", radius: 99 },
      lobby: { variant: "sidebar", evil: "x" }, chat: { variant: "bubbles", position: "top" }, leaderboard: { variant: "<script>" }, other: 1 }),
      { theme: { accent: "#ff00aa", radius: 24 }, lobby: { variant: "sidebar" }, chat: { variant: "bubbles" } });
    assert.equal(sanitizeUi({}), null); assert.equal(sanitizeUi("x"), null);
    assert.deepEqual(sanitizeUi({ leaderboard: { scope: "both", show: "always" } }), { leaderboard: { scope: "both", show: "always" } });
    assert.equal(sanitizeUi({ leaderboard: { scope: "world", show: "blink" } }), null);
    ok("sanitizeUi: nur feste Auswahlwerte, Farben #rrggbb, Ecken 0–24");

    const port = 8000 + Math.floor(Math.random() * 900);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cz-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "cz@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = v.headers.get("set-cookie").split(";")[0];
    const H = { cookie, "x-requested-with": "app" };
    const html = `<!doctype html><html><head><title>Party</title></head><body><script>Multiplayer.lobby({ minPlayers: 1 }).then(r => { window.room = r; }); window.showScores = () => Multiplayer.leaderboardBox("main");</script></body></html>`;
    const game = await (await fetch(B + "/api/games?title=Party", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: html })).json();

    // Speichern über das Dashboard
    const saved = await (await fetch(`${B}/api/games/${game.id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ ui: { theme: { accent: "#ff4f9a", radius: 0 }, lobby: { variant: "sidebar" }, chat: { position: "right" } } }) })).json();
    assert.deepEqual(saved.ui, { theme: { accent: "#ff4f9a", radius: 0 }, lobby: { variant: "sidebar" }, chat: { position: "right" } });
    assert.equal(saved.title, "Party", "Titel bleibt");
    ok("Dashboard speichert die Einstellungen pro Spiel");

    // Im Spiel: ohne neuen Upload, Lobby als Seitenleiste in der Akzentfarbe, Chat rechts
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(game.url);
    await page.waitForFunction(() => document.getElementById("__mp_lobby")?.shadowRoot.querySelector(".ov.sidebar .box"));
    const look = await page.evaluate(() => {
      const h = document.getElementById("__mp_lobby"), c = document.getElementById("__mp_chat");
      return { accent: h.style.getPropertyValue("--mp-accent"), radius: h.style.getPropertyValue("--mp-radius"), chatRight: !!c.shadowRoot.querySelector(".chat.right"),
        start: getComputedStyle(h.shadowRoot.querySelector("[part~=start]")).backgroundColor };
    });
    assert.deepEqual(look, { accent: "#ff4f9a", radius: "0px", chatRight: true, start: "rgb(255, 79, 154)" });
    ok("Spiel übernimmt das Aussehen sofort: Variante, Farbe, Ecken, Chat-Position");

    // ::part erlaubt eigenes CSS aus dem Spiel (z. B. Hover)
    await page.addStyleTag({ content: "#__mp_lobby::part(start) { background: rgb(1, 2, 3); }" });
    await page.waitForTimeout(300); // Übergang (transition) abwarten
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("__mp_lobby").shadowRoot.querySelector("[part~=start]")).backgroundColor), "rgb(1, 2, 3)");
    ok("Spiel-CSS kann Teile per ::part() überschreiben");

    // Konfigurator-Seite: Vorschau für alle drei Bausteine und alle Varianten, Zurücksetzen
    const ctx = await browser.newContext();
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: B }]);
    const cz = await ctx.newPage();
    cz.on("pageerror", (e) => errors.push(e.message));
    await cz.goto(`${B}/customize?game=${game.id}`);
    await cz.waitForFunction(() => document.querySelector("#stage #__mp_lobby"));
    for (const [block, variants] of Object.entries({ lobby: ["card", "sidebar", "bar"], leaderboard: ["list", "podium", "compact"], chat: ["panel", "bubbles"] })) {
      await cz.click(`[data-block=${block}]`);
      for (const variant of variants) {
        await cz.check(`input[name=variant][value=${variant}]`);
        const id = { lobby: "__mp_lobby", leaderboard: "__mp_lb", chat: "__mp_chat" }[block];
        const shown = await cz.evaluate((id) => { const h = document.querySelector("#stage #" + id); return !!h && h.shadowRoot.textContent.length > 20; }, id);
        assert.ok(shown, `Vorschau ${block}/${variant}`);
        if (process.env.SHOTS) await cz.screenshot({ path: path.join(os.tmpdir(), `cz-${block}-${variant}.png`) });
      }
    }
    await cz.click("#reset");
    await cz.waitForFunction(() => /default look/.test(document.getElementById("msg").textContent));
    const after = await (await fetch(`${B}/api/games/${game.id}`, { headers: H })).json();
    assert.equal(after.ui, null);
    ok("Konfigurator: Vorschau aller Varianten mit Beispieldaten, Zurücksetzen");

    // Nur genutzte Bausteine: Spiel ohne Bausteine hat kein Customize, Spiel nur mit Chat nur den Chat-Reiter
    const plain = await (await fetch(B + "/api/games?title=Plain", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: "<!doctype html><title>Plain</title><p>solo</p>" })).json();
    const chatOnly = await (await fetch(B + "/api/games?title=Talk", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: "<!doctype html><title>Talk</title><script>Multiplayer.join().then(r => Multiplayer.chatBox(r));</script>" })).json();
    await cz.goto(`${B}/dashboard`);
    await cz.waitForFunction((id) => document.querySelector(`[data-id="${id}"]`), plain.id);
    assert.equal(await cz.locator(`[data-id="${plain.id}"] .customize`).count(), 0, "kein Customize ohne Bausteine");
    assert.equal(await cz.locator(`[data-id="${game.id}"] .customize`).count(), 1);
    assert.deepEqual(await cz.locator(`[data-id="${game.id}"] .tags .tag2`).allTextContents(), ["Lobby", "Chat", "Leaderboard"]);
    await cz.goto(`${B}/customize?game=${plain.id}`);
    await cz.waitForFunction(() => /nothing to customize/.test(document.getElementById("msg").textContent));
    await cz.goto(`${B}/customize?game=${chatOnly.id}`);
    await cz.waitForFunction(() => document.querySelector("#stage #__mp_chat"));
    assert.deepEqual(await cz.evaluate(() => [...document.querySelectorAll("[role=tab]")].filter(b => b.offsetParent !== null).map(b => b.dataset.block)), ["chat"]);
    ok("Customize nur für Bausteine, die im Code des Spiels stecken");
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
