// Wortfilter (Beleidigungen) überall, wo Nutzer etwas benennen, und Neustart des Servers mitten im Spiel.
// Start: node test/wortfilter.js
"use strict";
// Spiel-Token für die Bestenliste holen (wie das SDK beim Laden des Spiels) und in den Eintrag legen
const withRun = async (lbUrl, body) => ({ ...body, run: (await (await fetch(lbUrl.replace(/\/_lb\/[^/?]+(\?.*)?$/, "/_lbrun"), { method: "POST" })).json().catch(() => ({}))).run });
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { isOffensive, maskOffensive } = require("../lib/wordfilter");
const { checkAddress } = require("../lib/address");

const ok = (m) => console.log("✓", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let srv, browser;
  try {
    // ---------- Filter ----------
    for (const t of ["fuck you", "F.U.C.K", "f u c k", "fuuuuck", "Fu*k", "motherfucker", "Hurensohn", "du wichser", "Arschloch!", "n1gger",
      "b1tch", "kill yourself", "K Y S", "h1tler", "Sieg Heil", "Fotze", "ficken", "xXfuckerXx", "retarded", "a$$hole", "Wixxer", "Schlampe"]) {
      assert.ok(isOffensive(t), "gesperrt: " + t);
    }
    for (const t of ["Lea", "damn", "crap", "hell yeah", "Mist", "Scheiße", "Scunthorpe", "cockpit", "Dickens", "assassin", "classic", "grape",
      "therapist", "Sussex", "Hancock", "Arschbombe", "Kunst", "Pakistan", "Cocktail", "Big Hunt", "Peacock", "Nigeria", "Spice", "Analyse", "Player 3"]) {
      assert.ok(!isOffensive(t), "erlaubt: " + t);
    }
    assert.ok(isOffensive("bananenbrot", ["banane"]), "Admin-Wortliste kommt dazu");
    assert.equal(maskOffensive("gg du Hurensohn!"), "gg du *********!");
    assert.equal(maskOffensive("nice cockpit"), "nice cockpit");
    assert.throws(() => checkAddress("fuck-this"), /isn't allowed/);
    assert.throws(() => checkAddress("bigfuckgame"), /isn't allowed/);
    assert.equal(checkAddress("big-hunt"), "big-hunt");
    ok("Filter: Beleidigungen auch mit Tricks erkannt (f.u.c.k, f u c k, Leetspeak, gedehnt), harmlose Wörter gehen durch");

    // ---------- Server ----------
    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-"));
    const start = async () => {
      srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
      await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    };
    await start();
    const B = `http://localhost:${port}`;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "wf@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = v.headers.get("set-cookie").split(";")[0];
    const H = { cookie, "x-requested-with": "app" };
    const post = (title, html) => fetch(`${B}/api/games?title=${encodeURIComponent(title)}`, { method: "POST", headers: { ...H, "content-type": "text/html" }, body: html });

    // Spieltitel: per Parameter und aus <title>
    let r = await post("Fuck Game", "<!doctype html><title>x</title><p>x</p>");
    assert.equal(r.status, 400); assert.match((await r.json()).error, /title/);
    r = await fetch(`${B}/api/games`, { method: "POST", headers: { ...H, "content-type": "text/html" }, body: "<!doctype html><title>Hurensohn Quiz</title><p>x</p>" });
    assert.equal(r.status, 400, "<title> zählt auch");
    const html = `<!doctype html><html><head><title>Party</title></head><body><div id="s"></div><script>
      window.lb = () => Multiplayer.leaderboard("main");
      Multiplayer.join().then((room) => { window.room = room; room.onState((s) => { document.getElementById("s").textContent = "round " + (s.round || 0); });
        if (room.isHost) room.setState({ round: 1 }); Multiplayer.lobby({ room, minPlayers: 2 }); });
    </script></body></html>`;
    const game = await (await post("Party", html)).json();
    assert.ok(game.id);
    r = await fetch(`${B}/api/games/${game.id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify({ title: "Arschloch Party" }) });
    assert.equal(r.status, 400, "Umbenennen auch");
    ok("Spieltitel mit Beleidigungen werden abgelehnt (Parameter, <title>, Umbenennen)");

    // Bestenlisten-Namen
    r = await fetch(`${B}/g/${game.id}/_lb/main`, { method: "POST", body: JSON.stringify(await withRun(`${B}/g/${game.id}/_lb/main`, { name: "B1tch", score: 1 })) });
    assert.equal(r.status, 400); assert.match((await r.json()).error, /isn't allowed/);
    r = await fetch(`${B}/g/${game.id}/_lb/main`, { method: "POST", body: JSON.stringify(await withRun(`${B}/g/${game.id}/_lb/main`, { name: "Mia", score: 1 })) });
    assert.equal(r.status, 200);
    ok("Bestenlisten-Namen: Beleidigungen abgelehnt, normale Namen gehen");

    // Spielernamen und Chat in der Lobby
    browser = await chromium.launch();
    const errors = [];
    const ctx = await browser.newContext();
    const a = await ctx.newPage(), b = await ctx.newPage();
    for (const p of [a, b]) p.on("pageerror", (e) => errors.push(e.message));
    await a.goto(game.url + "?room=WFTST&name=Wichser");
    await a.waitForFunction(() => window.room);
    assert.match(await a.evaluate(() => room.me.name), /^Player \d+$/, "beleidigender Name beim Beitreten wird zu Player N");
    await a.evaluate(() => room.setName("Fotze"));
    await a.waitForFunction(() => /isn't allowed/.test(document.getElementById("__mp_lobby").shadowRoot.textContent));
    await a.evaluate(() => room.setName("Lea"));
    await a.waitForFunction(() => room.me.name === "Lea");
    await b.goto(game.url + "?room=WFTST&name=Ben");
    await b.waitForFunction(() => window.room && room.peers().length === 1);
    await a.evaluate(() => room.chat.send("gg du Hurensohn"));
    await b.waitForFunction(() => room.chat.messages().some((m) => /\*\*\*/.test(m.text)));
    assert.equal(await b.evaluate(() => room.chat.messages().find((m) => /\*/.test(m.text)).text), "gg du *********");
    ok("Spielernamen: Beleidigung abgelehnt (Hinweis in der Lobby); Chat: Beleidigung mit Sternchen");

    // Neustart des Servers mitten im Spiel: Lobby darf nicht wieder aufgehen, Zustand bleibt
    await a.evaluate(() => [...document.getElementById("__mp_lobby").shadowRoot.querySelectorAll("button")].find((x) => /Start game/.test(x.textContent)).click());
    for (const p of [a, b]) await p.waitForFunction(() => room.lobby.started);
    await a.evaluate(() => room.setState({ round: 3 }));
    await b.waitForFunction(() => room.state.round === 3);
    srv.kill(); await new Promise((res) => srv.on("exit", res));
    await sleep(500);
    await start();
    for (const p of [a, b]) await p.waitForFunction(() => room.status === "connected" && room.lobby.started && room.state.round === 3, null, { timeout: 20000 });
    await a.waitForFunction(() => room.peers().length === 1, null, { timeout: 20000 });
    const shown = await Promise.all([a, b].map((p) => p.evaluate(() => getComputedStyle(document.getElementById("__mp_lobby")).display)));
    assert.deepEqual(shown, ["none", "none"], "Lobby bleibt zu");
    assert.deepEqual(errors, []);
    ok("Server-Neustart mitten im Spiel: alle wieder drin, Zustand und gestartete Lobby bleiben");

    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
