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
    // Nur erlaubte Werte kommen durch (der Wert landet im Spiel); Design-Werte gibt es nicht mehr
    assert.deepEqual(sanitizeUi({ theme: { accent: "#FF00AA" }, lobby: { variant: "sidebar", invite: "link", newLobby: false, chat: "yes", evil: "x" },
      chat: { open: true, position: "right" }, leaderboard: { variant: "podium", scope: "<script>" }, other: 1 }),
      { lobby: { invite: "link", newLobby: false }, chat: { open: true } });
    assert.equal(sanitizeUi({}), null); assert.equal(sanitizeUi("x"), null); assert.equal(sanitizeUi({ theme: { accent: "#000000" } }), null);
    assert.deepEqual(sanitizeUi({ leaderboard: { scope: "both", show: "always" } }), { leaderboard: { scope: "both", show: "always" } });
    assert.equal(sanitizeUi({ leaderboard: { scope: "world", show: "blink" } }), null);
    ok("sanitizeUi: nur Schalter mit festen Werten, kein Design");

    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cz-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "cz@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = v.headers.get("set-cookie").split(";")[0];
    const H = { cookie, "x-requested-with": "app" };
    const html = `<!doctype html><html><head><title>Party</title><style>body { font-family: Georgia, serif; background: #101820; color: #f0e6d2; } button { background: #ff4f9a; border-radius: 3px; }</style></head><body><button>Play</button><script>Multiplayer.lobby({ minPlayers: 1 }).then(r => { window.room = r; }); window.showScores = () => Multiplayer.leaderboardBox("main");</script></body></html>`;
    const game = await (await fetch(B + "/api/games?title=Party", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: html })).json();

    // Speichern über das Dashboard
    const saved = await (await fetch(`${B}/api/games/${game.id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ ui: { theme: { accent: "#00ff00" }, lobby: { invite: "link", newLobby: false, lockOnStart: false }, chat: { open: true } } }) })).json();
    assert.deepEqual(saved.ui, { lobby: { invite: "link", newLobby: false, lockOnStart: false }, chat: { open: true } }, "Design-Werte werden nicht gespeichert");
    assert.equal(saved.title, "Party", "Titel bleibt");
    ok("Dashboard speichert die Schalter pro Spiel");

    // Im Spiel: Look kommt vom Spiel (Schrift, Farben, Ecken, Akzent seiner Knöpfe), Schalter wirken ohne neuen Upload
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(game.url + "?room=ABCDE");
    await page.waitForFunction(() => document.getElementById("__mp_lobby")?.shadowRoot.querySelector("[part~=start]"));
    const look = await page.evaluate(() => {
      const h = document.getElementById("__mp_lobby"), c = document.getElementById("__mp_chat"), sr = h.shadowRoot;
      const st = h.style;
      return { font: /Georgia/.test(st.getPropertyValue("--mp-font")), bg: st.getPropertyValue("--mp-bg"), ink: st.getPropertyValue("--mp-ink"),
        accent: st.getPropertyValue("--mp-accent"), radius: st.getPropertyValue("--mp-radius"),
        start: getComputedStyle(sr.querySelector("[part~=start]")).backgroundColor,
        tiles: !!sr.querySelector("[part~=code]"), newLobby: /New lobby/.test(sr.textContent), chatOpen: !!c.shadowRoot.querySelector(".chat.open") };
    });
    assert.deepEqual(look, { font: true, bg: "rgb(16, 24, 32)", ink: "rgb(240, 230, 210)", accent: "rgb(255, 79, 154)", radius: "3px",
      start: "rgb(255, 79, 154)", tiles: false, newLobby: false, chatOpen: true });
    await page.evaluate(() => document.getElementById("__mp_lobby").shadowRoot.querySelector("[part~=start]").click());
    await page.waitForFunction(() => window.room && window.room.lobby.started);
    assert.equal(await page.evaluate(() => window.room.lobby.locked), false, "lockOnStart aus: Lobby bleibt offen");
    ok("Bausteine übernehmen den Look des Spiels; Schalter (nur Link, keine neue Lobby, Chat offen, nicht sperren) wirken sofort");

    // Akzent aus einer CSS-Variable des Spiels
    const varGame = await (await fetch(B + "/api/games?title=Vars", { method: "POST", headers: { ...H, "content-type": "text/html" },
      body: `<!doctype html><html><head><title>Vars</title><style>:root { --accent: #3366ff; }</style></head><body><script>Multiplayer.lobby({ minPlayers: 1 });</script></body></html>` })).json();
    const vp = await browser.newPage();
    await vp.goto(varGame.url);
    await vp.waitForFunction(() => document.getElementById("__mp_lobby")?.shadowRoot.querySelector("[part~=start]"));
    assert.equal(await vp.evaluate(() => document.getElementById("__mp_lobby").style.getPropertyValue("--mp-accent")), "#3366ff");
    await vp.close();
    ok("Akzentfarbe aus CSS-Variable des Spiels (--accent)");

    // Neu laden für den ::part-Test (Lobby wieder sichtbar)
    await page.goto(game.url + "?room=BCDEF");
    await page.waitForFunction(() => document.getElementById("__mp_lobby")?.shadowRoot.querySelector("[part~=start]"));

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
    for (const [block, opts] of Object.entries({ lobby: ["invite", "newLobby", "lockOnStart", "chat"], chat: ["open"], leaderboard: ["scope", "show"] })) {
      await cz.click(`[data-block=${block}]`);
      for (const o of opts) assert.ok(await cz.isVisible("#opt-" + o), `Schalter ${block}.${o}`);
      const id = { lobby: "__mp_lobby", leaderboard: "__mp_lb", chat: "__mp_chat" }[block];
      assert.ok(await cz.evaluate((id) => { const h = document.querySelector("#stage #" + id); return !!h && h.shadowRoot.textContent.length > 20; }, id), `Vorschau ${block}`);
    }
    assert.equal(await cz.locator("input[type=color], #font, #radius, input[name=variant]").count(), 0, "keine Design-Regler");
    await cz.click("[data-block=lobby]");
    await cz.selectOption("#opt-invite", "code");
    assert.ok(await cz.evaluate(() => !!document.querySelector("#stage #__mp_lobby").shadowRoot.querySelector("[part~=code]")), "Vorschau zeigt Code");
    await cz.selectOption("#opt-invite", "link");
    assert.ok(await cz.evaluate(() => !document.querySelector("#stage #__mp_lobby").shadowRoot.querySelector("[part~=code]")), "Vorschau nur Link");
    await cz.click("[data-block=leaderboard]");
    await cz.selectOption("#opt-scope", "both");
    assert.ok(await cz.evaluate(() => /All time/.test(document.querySelector("#stage #__mp_lb").shadowRoot.textContent)), "Vorschau mit Reitern");
    await cz.click("#reset");
    await cz.waitForFunction(() => /default settings/.test(document.getElementById("toasts").textContent)); // Rückmeldung als Toast
    const after = await (await fetch(`${B}/api/games/${game.id}`, { headers: H })).json();
    assert.equal(after.ui, null);
    ok("Konfigurator: nur Schalter, Vorschau mit Beispieldaten folgt den Schaltern, Zurücksetzen");

    // Vorschau im Look des Spiels: Das Spiel läuft im Rahmen ohne Verbindung und schickt Schrift/Farben/Ecken
    const sockets = []; cz.on("websocket", (w) => sockets.push(w.url()));
    await cz.goto(`${B}/customize?game=${game.id}`);
    await cz.waitForFunction(() => /start screen/.test(document.getElementById("lookNote")?.textContent || ""), null, { timeout: 15000 });
    const pv = await cz.evaluate(() => { const st = document.querySelector("#stage #__mp_lobby").style;
      return { bg: st.getPropertyValue("--mp-bg"), ink: st.getPropertyValue("--mp-ink"), accent: st.getPropertyValue("--mp-accent"), radius: st.getPropertyValue("--mp-radius"), font: /Georgia/.test(st.getPropertyValue("--mp-font")) }; });
    assert.deepEqual(pv, { bg: "rgb(16, 24, 32)", ink: "rgb(240, 230, 210)", accent: "rgb(255, 79, 154)", radius: "3px", font: true }, "Vorschau im Look des Spiels");
    await cz.click("[data-block=leaderboard]");
    assert.equal(await cz.evaluate(() => document.querySelector("#stage #__mp_lb").style.getPropertyValue("--mp-accent")), "rgb(255, 79, 154)");
    const frame = cz.frames().find((f) => f.url().includes("#__mp_look"));
    assert.ok(frame, "Spiel im Hintergrund");
    assert.equal(await frame.evaluate(() => !!document.getElementById("__mp_lobby") || !!document.getElementById("__hostbar")), false, "im Rahmen keine eigene Lobby und keine Leiste");
    assert.deepEqual(sockets, [], "Vorschau verbindet sich nicht mit dem Relay");
    ok("Konfigurator: Vorschau läuft auf dem Startbildschirm des Spiels und übernimmt dessen Look, ohne Lobby beizutreten");

    // Nur genutzte Bausteine: Spiel ohne Bausteine hat kein Customize, Spiel nur mit Chat nur den Chat-Reiter
    const plain = await (await fetch(B + "/api/games?title=Plain", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: "<!doctype html><title>Plain</title><p>solo</p>" })).json();
    const chatOnly = await (await fetch(B + "/api/games?title=Talk", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: "<!doctype html><title>Talk</title><script>Multiplayer.join().then(r => Multiplayer.chatBox(r));</script>" })).json();
    await cz.goto(`${B}/dashboard`);
    await cz.waitForFunction((id) => document.querySelector(`[data-id="${id}"]`), plain.id);
    // Dashboard-Karte zeigt keine SDK-Bausteine und kein Customize mehr, das liegt auf der Edit-Seite
    assert.equal(await cz.locator(`.customize, .tag2`).count(), 0, "keine Baustein-Tags/Customize auf der Karte");
    // Edit-Seite: erst der Spieltyp (bestimmt die Größengrenze), dann die erkannten Bausteine
    await cz.goto(`${B}/games/${game.id}/edit`);
    await cz.waitForSelector("#customize [role=tab]");
    assert.equal(await cz.textContent("#type"), "Multiplayer");
    assert.equal(await cz.locator("#customize .uses, #customize .pill").count(), 0, "keine Baustein-Tags, nur Einstellungen");
    assert.deepEqual(await cz.evaluate(() => [...document.querySelectorAll("#customize [role=tab]")].filter(b => b.offsetParent !== null).map(b => b.dataset.block)), ["lobby", "chat", "leaderboard"]);
    await cz.goto(`${B}/games/${plain.id}/edit`);
    await cz.waitForFunction(() => document.querySelector("#type") && document.querySelector("#type").textContent);
    assert.equal(await cz.textContent("#type"), "Singleplayer");
    await cz.goto(`${B}/games/${plain.id}/edit#customize`);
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
