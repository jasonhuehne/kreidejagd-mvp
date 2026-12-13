// Game settings: Regeln pro Spiel auf der Edit-Seite (lib/game-settings.js), durchgesetzt vom Relay, im Spiel als room.settings.
// Teil 1 Logik, Teil 2 Relay direkt, Teil 3 Server-API, Teil 4 Spiel und Edit-Seite im Browser.
// Start: node test/configurator.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const WebSocket = require("ws");
const { chromium } = require("playwright");
const S = require("../lib/game-settings");
const { attachRelay, kidSafeText } = require("../lib/relay");
const { limitsFor } = require("../lib/limits");

const ok = (m) => console.log("✓", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function wsOpen(url) {
  const ws = new WebSocket(url);
  ws.msgs = [];
  ws.closed = new Promise((res) => ws.on("close", (code) => res(code)));
  ws.on("message", (d) => ws.msgs.push(JSON.parse(d)));
  ws.on("error", () => {});
  ws.next = async (t, ms = 2000, pred = () => true) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const i = ws.msgs.findIndex((m) => m.t === t && pred(m)); if (i >= 0) return ws.msgs.splice(i, 1)[0]; await sleep(10); }
    return null;
  };
  ws.j = (o) => ws.send(JSON.stringify(o));
  return ws;
}
const closeCode = (ws, ms = 1500) => Promise.race([ws.closed, sleep(ms).then(() => "open")]);

(async () => {
  let srv, browser, relaySrv;
  try {
    // ---------------- Teil 1: Logik ----------------
    assert.deepEqual(S.sanitizeSettings({ join: "link", chat: "nope", players: { min: 3, max: 50 }, theme: { accent: "#f0f" }, kidSafe: true }, 8),
      { join: "link", kidSafe: true, players: { min: 3, max: 8 } });
    assert.equal(S.sanitizeSettings({ evil: 1 }), null); assert.equal(S.sanitizeSettings("x"), null);
    assert.deepEqual(S.fromUi({ lobby: { invite: "link", newLobby: false, lockOnStart: false, chat: false }, chat: { open: true }, leaderboard: { scope: "both" } }),
      { join: "same", afterStart: "open", chat: "off", chatOpen: true, lbScope: "both" });
    const free = limitsFor("free"), pro = limitsFor("pro");
    let e = S.effectiveSettings({}, ["screen", "submit"], free);
    assert.equal(e.preset.id, "party"); assert.deepEqual(e.values.players, { min: 3, max: 8 }); assert.equal(e.values.chat, "always"); assert.equal(e.values.afterStart, "watch"); assert.deepEqual(e.saved, []);
    assert.deepEqual(e.caps.reconnect, [20, 60]);
    e = S.effectiveSettings({ settings: { players: { min: 2, max: 20 }, reconnect: 300 } }, ["lobby"], free); // Pro ausgelaufen
    assert.deepEqual(e.values.players, { min: 2, max: 8 }); assert.equal(e.values.reconnect, 20);
    e = S.effectiveSettings({ settings: { reconnect: 300 } }, ["teams"], pro);
    assert.equal(e.preset.id, "teams"); assert.equal(e.values.reconnect, 300); assert.deepEqual(e.caps.reconnect, [20, 60, 300]);
    assert.deepEqual(S.effectiveSettings({ ui: { lobby: { newLobby: false } } }, ["lobby"], free).saved, ["join"], "alte Customize-Werte zählen als gespeichert");
    assert.deepEqual(S.toUi({ join: "same", afterStart: "open", chat: "off", chatOpen: true, lbScope: "lobby", lbShow: "always" }),
      { lobby: { invite: "code", newLobby: false, lockOnStart: false, chat: false }, chat: { open: true }, leaderboard: { scope: "lobby", show: "always" } });
    assert.equal(kidSafeText("ruf an 0176 1234567 oder mail kid@example.com, @cool_kid, add me on Snapchat, 1200 Punkte"),
      "ruf an [number hidden] oder mail [hidden] [hidden], add me on ***, 1200 Punkte");
    ok("Einstellungen: Vorlage je Spieltyp, Plan kappt, alte Customize-Werte übernommen, kindersicherer Filter");

    // ---------------- Teil 2: Relay setzt durch ----------------
    const games = {
      one: { join: "same" },
      small: { players: { min: 2, max: 2 }, fixed: ["players"], chat: "off", hostKick: false },
      kids: { chat: "lobby", kidSafe: true, afterStart: "watch", players: { min: 3, max: 8 }, fixed: ["players"], slowMode: 5 },
      open: { afterStart: "open" },
    };
    relaySrv = http.createServer();
    attachRelay(relaySrv, { settingsFor: (g) => games[g] || null });
    await new Promise((r) => relaySrv.listen(0, r));
    const W = `ws://localhost:${relaySrv.address().port}/ws`;

    const o1 = wsOpen(`${W}?game=one&room=AAAAA`), w1 = await o1.next("welcome");
    const o2 = wsOpen(`${W}?game=one&room=BBBBB`), w2 = await o2.next("welcome");
    assert.equal(w1.room, "MAIN"); assert.equal(w2.room, "MAIN"); assert.equal(w2.settings.join, "same");
    ok("Relay: \"One lobby\" bringt alle in dieselbe Lobby, egal welcher Code");

    const s1 = wsOpen(`${W}?game=small&room=R1`), sw1 = await s1.next("welcome");
    const s2 = wsOpen(`${W}?game=small&room=R1`); await s2.next("welcome");
    assert.equal(sw1.lobby.maxPlayers, 2);
    s1.j({ t: "lobby", d: { maxPlayers: 6 } }); assert.equal((await s1.next("lobby")).d.maxPlayers, 2, "Code kann festgelegte Zahl nicht überschreiten");
    const s3 = wsOpen(`${W}?game=small&room=R1`);
    assert.equal(await closeCode(s3), 4001, "dritter Spieler: voll");
    s1.j({ t: "chat", text: "hi" }); assert.equal((await s1.next("error")).code, "chat_off");
    s1.j({ t: "kick", peer: "irgendwer" }); assert.equal((await s1.next("error")).code, "not_allowed");
    ok("Relay: festgelegte Spielerzahl, Chat aus, Host darf nicht entfernen");

    const k1 = wsOpen(`${W}?game=kids&room=K1`); await k1.next("welcome");
    const k2 = wsOpen(`${W}?game=kids&room=K1`); await k2.next("welcome");
    k1.j({ t: "lobby", d: { started: true } }); assert.deepEqual([(await k1.next("error")).code], ["not_enough_players"]);
    k1.j({ t: "chat", text: "meine nummer 0176 99887766" });
    assert.equal((await k2.next("chat")).m.text, "meine nummer [number hidden]");
    k1.j({ t: "chat", text: "nochmal" }); assert.equal((await k1.next("error")).code, "chat_too_fast", "Langsam-Modus");
    const k3 = wsOpen(`${W}?game=kids&room=K1`); await k3.next("welcome");
    k1.j({ t: "lobby", d: { started: true, locked: true } }); await k1.next("lobby", 2000, (m) => m.d.started);
    k2.j({ t: "chat", text: "im spiel" }); assert.equal((await k2.next("error")).code, "chat_lobby_only");
    const k4 = wsOpen(`${W}?game=kids&room=K1`), kw4 = await k4.next("welcome");
    assert.equal(kw4.role, "spectator", "Nachzügler schaut zu");
    ok("Relay: Mindestzahl vor Start, kindersicherer Chat, Langsam-Modus, Chat nur in der Lobby, Nachzügler als Zuschauer");

    const p1 = wsOpen(`${W}?game=open&room=O1`); await p1.next("welcome");
    p1.j({ t: "lobby", d: { started: true } }); await p1.next("lobby");
    const p2 = wsOpen(`${W}?game=open&room=O1`), pw2 = await p2.next("welcome");
    assert.equal(pw2.role, "player");
    const n1 = wsOpen(`${W}?game=none&room=N1`); await n1.next("welcome");
    n1.j({ t: "lobby", d: { started: true } }); await n1.next("lobby");
    assert.equal(await closeCode(wsOpen(`${W}?game=one&room=X`), 300), "open");
    const n2 = wsOpen(`${W}?game=small&room=N2`); await n2.next("welcome");
    ok("Relay: \"Plays along\" lässt Nachzügler mitspielen");
    for (const w of [o1, o2, s1, s2, k1, k2, k3, k4, p1, p2, n1, n2]) w.close();

    // ---------------- Teil 3: Server-API ----------------
    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gs-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "gs@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = v.headers.get("set-cookie").split(";")[0];
    const H = { cookie, "x-requested-with": "app" };
    const patch = (id, body) => fetch(`${B}/api/games/${id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify(body) });
    const html = `<!doctype html><html><head><title>Party</title><style>body { font-family: Georgia, serif; background: #101820; color: #f0e6d2; } button { background: #ff4f9a; border-radius: 3px; }</style></head><body><button>Play</button><script>Multiplayer.lobby({ minPlayers: 1 }).then(r => { window.room = r; }); window.showScores = () => Multiplayer.leaderboardBox("main");</script></body></html>`;
    const game = await (await fetch(B + "/api/games?title=Party", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: html })).json();
    let g = await (await fetch(`${B}/api/games/${game.id}`, { headers: H })).json();
    assert.equal(g.settings.preset.id, "multiplayer"); assert.deepEqual(g.settings.saved, []); assert.equal(g.ui, undefined);

    assert.equal((await patch(game.id, { settings: { players: { min: 2, max: 12 } } })).status, 403, "mehr als 8 Spieler = Pro");
    assert.equal((await patch(game.id, { settings: { reconnect: 300 } })).status, 403, "5 min = Pro");
    g = await (await patch(game.id, { settings: { join: "link", afterStart: "open", chatOpen: true, theme: "x" } })).json();
    assert.deepEqual(g.settings.saved.sort(), ["afterStart", "chatOpen", "join"]);
    assert.equal(g.settings.values.join, "link");
    // alter Weg (Customize-Schalter) wird übersetzt
    g = await (await patch(game.id, { ui: { lobby: { newLobby: false } } })).json();
    assert.deepEqual(g.settings.saved, ["join"]); assert.equal(g.settings.values.join, "same");
    g = await (await patch(game.id, { settings: null })).json();
    assert.deepEqual(g.settings.saved, []);
    ok("API: speichern, Pro-Grenzen am Feld, Zurücksetzen, alte Customize-Schalter übersetzt");

    // ---------------- Teil 4: im Spiel und auf der Edit-Seite ----------------
    await patch(game.id, { settings: { join: "link", afterStart: "open", chatOpen: true } });
    browser = await chromium.launch();
    const errors = [];
    const page = await browser.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(game.url + "?room=ABCDE");
    await page.waitForFunction(() => document.getElementById("__mp_lobby")?.shadowRoot.querySelector("[part~=start]"));
    const look = await page.evaluate(() => {
      const h = document.getElementById("__mp_lobby"), c = document.getElementById("__mp_chat"), sr = h.shadowRoot;
      return { font: /Georgia/.test(h.style.getPropertyValue("--mp-font")), accent: h.style.getPropertyValue("--mp-accent"),
        tiles: !!sr.querySelector("[part~=code]"), chatOpen: !!c.shadowRoot.querySelector(".chat.open"), settings: window.room && window.room.settings && window.room.settings.join };
    });
    assert.deepEqual(look, { font: true, accent: "rgb(255, 79, 154)", tiles: false, chatOpen: true, settings: undefined });
    await page.waitForFunction(() => window.room || document.getElementById("__mp_lobby"));
    await page.evaluate(() => document.getElementById("__mp_lobby").shadowRoot.querySelector("[part~=start]").click());
    await page.waitForFunction(() => window.room && window.room.lobby.started);
    assert.equal(await page.evaluate(() => window.room.lobby.locked), false, "\"Plays along\": Lobby bleibt offen");
    assert.equal(await page.evaluate(() => window.room.settings.join), "link", "room.settings im Spiel");
    ok("Im Spiel: Einstellungen wirken ohne neuen Upload, room.settings lesbar, Look kommt weiter vom Spiel");

    // Chat aus: kein Chatfenster
    await patch(game.id, { settings: { chat: "off" } });
    await page.goto(game.url + "?room=CDEFG");
    await page.waitForFunction(() => document.getElementById("__mp_lobby")?.shadowRoot.querySelector("[part~=start]"));
    assert.equal(await page.evaluate(() => !!document.getElementById("__mp_chat")), false);
    await patch(game.id, { settings: null });
    ok("Im Spiel: Chat aus = kein Chatfenster");

    // Edit-Seite
    const ctx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: B }]);
    const ed = await ctx.newPage();
    ed.on("pageerror", (e) => errors.push(e.message));
    await ed.goto(`${B}/customize?game=${game.id}`);
    await ed.waitForSelector("#settings .gs-row");
    assert.match(await ed.textContent("#gsSummary"), /Set up as a multiplayer game.*2–8 players, friends join with a room code/);
    const questions = await ed.$$eval("#settings .gs-row", (rows) => rows.filter((r) => r.offsetParent && !r.closest("details:not([open])")).map((r) => r.querySelector(".gs-q").textContent));
    assert.deepEqual(questions, ["How many players?", "How do friends join?", "Someone comes after the start?", "Can players chat?", "Leaderboard counts for"]);
    assert.equal(await ed.isDisabled("#gsSave"), true);
    assert.equal(await ed.locator("#settings .pro-lock").count(), 2, "Pro-Schloss am Feld: 32 Spieler, 5 min");
    assert.equal(await ed.locator("#settings input[type=color], #stage, iframe").count(), 0, "kein Design, keine Vorschau");
    await ed.click('#settings [data-val="link"]');
    await ed.selectOption("#gs-players-max", "4");
    await ed.click("#gs-kidSafe");
    await ed.click("#gsMore summary");
    await ed.click('#settings [data-val="10"]');
    assert.match(await ed.textContent("#gsSummary"), /2–4 players, friends join with an invite link.*\(kid-safe\)/);
    await ed.click("#gsSave");
    await ed.waitForFunction(() => /New lobbies use these settings/.test(document.getElementById("toasts")?.textContent || ""));
    g = await (await fetch(`${B}/api/games/${game.id}`, { headers: H })).json();
    assert.deepEqual({ join: g.settings.values.join, players: g.settings.values.players, kidSafe: g.settings.values.kidSafe, slowMode: g.settings.values.slowMode },
      { join: "link", players: { min: 2, max: 4 }, kidSafe: true, slowMode: 10 });
    assert.deepEqual(g.settings.saved.sort(), ["join", "kidSafe", "players", "slowMode"], "nur Angefasstes wird gespeichert");
    await ed.click("#gsReset");
    await ed.waitForFunction(() => /suggested settings/.test(document.getElementById("toasts")?.textContent || ""));
    // Ideen: Bausteine, die das Spiel noch nicht nutzt, mit Prompt zum Kopieren
    const ideas = await ed.$$eval("#gsIdeas .gs-idea", (l) => l.map((x) => x.dataset.idea));
    assert.deepEqual(ideas, ["screen", "teams", "timer", "submit"]);
    await ed.click('#gsIdeas [data-idea="teams"] button');
    assert.match(await ed.evaluate(() => navigator.clipboard.readText()), /teams/);
    ok("Edit-Seite: Vorlage + fünf Fragen, More options, Pro-Schloss am Feld, speichert nur Angefasstes, Ideen mit Prompt");

    // Singleplayer: nichts einzustellen, aber Ideen
    const solo = await (await fetch(B + "/api/games?title=Solo", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: "<!doctype html><title>Solo</title><p>solo</p>" })).json();
    await ed.goto(`${B}/games/${solo.id}/edit#settings`);
    await ed.waitForSelector("#gsEmpty");
    assert.deepEqual(await ed.$$eval("#gsIdeas .gs-idea", (l) => l.map((x) => x.dataset.idea)), ["multiplayer", "leaderboard"]);
    ok("Singleplayer: keine Fragen, nur Ideen (mehrspielerfähig machen, Bestenliste)");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
    if (relaySrv) relaySrv.close();
    setTimeout(() => process.exit(), 200).unref();
  }
})();
