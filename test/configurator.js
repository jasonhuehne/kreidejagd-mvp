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
const { createLeaderboards, periodStart } = require("../lib/leaderboard");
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
    // Startwerte aus dem Code: zwischen Vorlage und Dashboard
    const code = S.fromCode([["index.html", Buffer.from("<script>Multiplayer.lobby({ minPlayers: 3, maxPlayers: 5 })</script>")], ["a.png", Buffer.from("maxPlayers: 9")]]);
    assert.deepEqual(code, { players: { min: 3, max: 5 } });
    assert.equal(S.fromCode([["index.html", Buffer.from("<p>hi</p>")]]), null);
    e = S.effectiveSettings({ codeSettings: code }, ["lobby"], free);
    assert.deepEqual([e.values.players, e.fromCode], [{ min: 3, max: 5 }, ["players"]]);
    e = S.effectiveSettings({ codeSettings: code, settings: { players: { min: 2, max: 4 } } }, ["lobby"], free);
    assert.deepEqual([e.values.players, e.fromCode], [{ min: 2, max: 4 }, []], "Dashboard gewinnt gegen den Code");
    assert.equal(S.effectiveSettings({ codeSettings: { players: { max: 20 } } }, ["lobby"], free).values.players.max, 8, "Code auf den Plan gekappt");
    // Greifen die Einstellungen im Code? Fest eingebaute Teams/Zeiten und fehlender Start werden erkannt
    const cu = (t) => S.codeUse([["index.html", Buffer.from(t)]]).ignores;
    assert.deepEqual(cu(`room.makeTeams(["red", "blue"]); room.startTimer("answer", 30); Multiplayer.lobby({})`), { teamCount: { why: "fixed", value: 2 }, roundTime: { why: "fixed" } });
    assert.deepEqual(cu(`room.joinTeam("red"); room.joinTeam('blue'); room.joinTeam("red"); room.setLobby({ started: true, locked: true })`), { teamCount: { why: "fixed", value: 2 } });
    assert.deepEqual(cu(`const s = room.settings; room.makeTeams(ALL.slice(0, s.teams.count)); const { roundTime } = room.settings; room.startTimer("a", roundTime); lobby({})`), {});
    assert.deepEqual(cu(`room.teamNames().forEach(addButton); room.startTimer("round", 20); room.setLobby({ started: true, locked: true })`), {});
    assert.deepEqual(cu(`Multiplayer.join().then((r) => r.setState({ a: 1 }))`), { playersMin: { why: "no_start" }, afterStart: { why: "no_lock" } });
    e = S.effectiveSettings({ codeUse: S.codeUse([["index.html", Buffer.from(`room.makeTeams(["a","b"]); room.startTimer("x", 5)`)]]) }, ["teams", "timer"], free);
    assert.deepEqual(Object.keys(e.ignores), ["teamCount", "roundTime", "playersMin", "afterStart"]);
    assert.deepEqual(Object.keys(S.effectiveSettings({ codeUse: { v: 1, ignores: { teamCount: { why: "fixed" }, afterStart: { why: "no_lock" } } }, settings: { afterStart: "open" } }, [], free).ignores), [], "nur genutzte Funktionen, Plays along braucht keine Sperre");
    assert.deepEqual(S.toUi({ join: "same", afterStart: "open", chat: "off", chatOpen: true, lbScope: "lobby", lbShow: "always" }),
      { lobby: { invite: "code", newLobby: false, lockOnStart: false, chat: false }, chat: { open: true }, leaderboard: { scope: "lobby", show: "always" } });
    assert.equal(kidSafeText("ruf an 0176 1234567 oder mail kid@example.com, @cool_kid, add me on Snapchat, 1200 Punkte"),
      "ruf an [number hidden] oder mail [hidden] [hidden], add me on ***, 1200 Punkte");
    ok("Einstellungen: Vorlage je Spieltyp, Plan kappt, alte Customize-Werte übernommen, kindersicherer Filter");

    // Schritt 2: Teams, Zuschauer, Bildschirme, Timer, Bestenlisten-Regeln
    e = S.effectiveSettings({ settings: { teamCount: 8, watchers: 50, screens: 4, lbReset: "weekly", lbMin: 0, lbMax: 999, lbOrder: "low" } }, ["teams", "leaderboard"], free);
    assert.deepEqual([e.values.teamCount, e.values.watchers, e.values.screens, e.values.lbReset], [4, 10, 2, "never"], "Free kappt");
    assert.deepEqual(e.caps.lbReset, ["never"]);
    assert.deepEqual(S.leaderboardRules(e), { order: "asc", reset: "never", min: 0, max: 999, rate: null, points: null });
    e = S.effectiveSettings({ settings: { teamCount: 8, lbReset: "weekly", turnTime: 30 } }, ["teams", "turns"], pro);
    assert.deepEqual([e.values.teamCount, e.values.lbReset, e.values.watchers, S.forGame(e).teams.count, S.forGame(e).turnTime], [8, "weekly", 50, 8, 30]);
    assert.deepEqual(S.sanitizeSettings({ lbMin: 500, lbMax: 10, teamCount: 9, watchers: 7 }), { lbMin: 10, lbMax: 500 });
    const mon = Date.UTC(2026, 11, 14), wed = Date.UTC(2026, 11, 16, 15);
    assert.equal(periodStart("weekly", wed), mon); assert.equal(periodStart("daily", wed), Date.UTC(2026, 11, 16)); assert.equal(periodStart("monthly", wed), Date.UTC(2026, 11, 1)); assert.equal(periodStart("never", wed), null);
    // Bestenliste: feste Wertung, erlaubter Bereich, abgelaufener Zeitraum = leer
    const boards = new Map(), rulesOf = { g1: { order: "asc", min: 0, max: 100 }, g2: { reset: "daily" } };
    const LB = createLeaderboards({ store: { leaderboard: (g, b) => boards.get(g + b), putLeaderboard: (g, b, v) => boards.set(g + b, v), leaderboardNames: () => [] },
      rulesFor: (g) => rulesOf[g], limitsFor: () => ({ leaderboard: { maxBoards: 3, maxEntries: 10 } }), requireRun: false });
    LB.submit("g1", "main", { name: "A", score: 50, order: "desc" }); LB.submit("g1", "main", { name: "B", score: 20 });
    assert.deepEqual(LB.top("g1").entries.map((x) => x.name), ["B", "A"], "niedriger besser trotz order desc im Code");
    assert.throws(() => LB.submit("g1", "main", { name: "C", score: 101 }), /outside the range/);
    boards.set("g2main", { order: "desc", period: Date.UTC(2020, 0, 1), entries: [{ key: "old", name: "Old", score: 9, at: 1 }] });
    assert.deepEqual(LB.top("g2").entries, [], "gestern = heute leer");
    LB.submit("g2", "main", { name: "New", score: 1 });
    assert.deepEqual(boards.get("g2main").entries.map((x) => x.name), ["New"]); assert.equal(boards.get("g2main").period, periodStart("daily"));
    ok("Schritt 2: Teams/Zuschauer/Bildschirme gekappt, Bestenliste mit fester Wertung, Bereich und automatischem Neustart");

    // ---------------- Teil 2: Relay setzt durch ----------------
    const games = {
      one: { join: "same" },
      small: { players: { min: 2, max: 2 }, fixed: ["players"], chat: "off", hostKick: false },
      kids: { chat: "lobby", kidSafe: true, afterStart: "watch", players: { min: 3, max: 8 }, fixed: ["players"], slowMode: 5 },
      open: { afterStart: "open" },
      teams: { teams: { count: 2, pick: "host", balance: false } },
      fair: { teams: { count: 2, pick: "players", balance: true } },
      nowatch: { watchers: 0, afterStart: "watch", screens: 1 },
      quiet: { spectatorChat: false },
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

    const t1 = wsOpen(`${W}?game=teams&room=T1`), tw1 = await t1.next("welcome");
    const t2 = wsOpen(`${W}?game=teams&room=T1`), tw2 = await t2.next("welcome");
    t2.j({ t: "state", d: { ["$team:" + tw2.id]: "red" } });
    assert.equal((await t2.next("error")).code, "not_allowed", "nur der Host verteilt Teams");
    t1.j({ t: "state", d: { ["$team:" + tw1.id]: "red", ["$team:" + tw2.id]: "blue" } }); await t1.next("state");
    t1.j({ t: "state", d: { ["$team:ghost"]: "green" } }); assert.equal((await t1.next("error")).code, "too_many_teams");
    const f1 = wsOpen(`${W}?game=fair&room=F1`), fw1 = await f1.next("welcome");
    const f2 = wsOpen(`${W}?game=fair&room=F1`), fw2 = await f2.next("welcome");
    f1.j({ t: "state", d: { ["$team:" + fw1.id]: "red" } }); await f2.next("state");
    f2.j({ t: "state", d: { ["$team:" + fw2.id]: "red" } }); assert.equal((await f2.next("error")).code, "team_full", "Teams bleiben gleich groß");
    f2.j({ t: "state", d: { ["$team:" + fw2.id]: "blue" } }); assert.ok(await f2.next("state"));
    const q1 = wsOpen(`${W}?game=nowatch&room=Q1`); await q1.next("welcome");
    assert.equal(await closeCode(wsOpen(`${W}?game=nowatch&room=Q1&as=spectator`)), 4001, "keine Zuschauer erlaubt");
    q1.j({ t: "lobby", d: { started: true, locked: true } }); await q1.next("lobby");
    assert.equal(await closeCode(wsOpen(`${W}?game=nowatch&room=Q1`)), 4002, "\"Watches\" ohne Zuschauerplätze = gesperrt");
    const sc = wsOpen(`${W}?game=nowatch&room=Q1&as=screen`); await sc.next("welcome");
    assert.equal(await closeCode(wsOpen(`${W}?game=nowatch&room=Q1&as=screen`)), 4001, "nur 1 Bildschirm");
    const v1 = wsOpen(`${W}?game=quiet&room=W1`); await v1.next("welcome");
    const v2 = wsOpen(`${W}?game=quiet&room=W1&as=spectator`); await v2.next("welcome");
    v2.j({ t: "chat", text: "hallo" }); assert.equal((await v2.next("error")).code, "not_allowed", "Zuschauer chatten nicht");
    for (const w of [t1, t2, f1, f2, q1, sc, v1, v2]) w.close();
    ok("Relay: Teams nur vom Host, höchstens N Teams, gleich groß; Zuschauer aus; Bildschirme begrenzt; Zuschauer ohne Chat");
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
    assert.equal((await patch(game.id, { settings: { lbReset: "weekly" } })).status, 403, "Neustart = Pro");
    assert.equal((await patch(game.id, { settings: { teamCount: 6 } })).status, 403, "mehr als 4 Teams = Pro");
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
    assert.match(await ed.textContent("#gsSummary"), /Set up as a multiplayer game.*1–8 players, friends join with a room code/, "minPlayers: 1 aus dem Code");
    assert.match(await ed.textContent("#gs-players-hint"), /From your game's code/);
    const top = await ed.$$eval("#settings .gs > .gs-row", (rows) => rows.map((r) => r.querySelector(".gs-q").textContent));
    assert.deepEqual(top, ["How many players?", "How do friends join?"]);
    const groupsOf = () => ed.$$eval("#gsGroups > .gs-group", (l) => l.map((x) => x.dataset.group + (x.querySelector("[role=switch]") ? (x.querySelector("[role=switch]").checked ? ":on" : ":off") : "")));
    assert.deepEqual(await groupsOf(), ["late:off", "chat:on", "leaderboard", "host", "reconnect"], "eine Zeile pro Funktion, Schalter nur wo aus Sinn ergibt");
    assert.equal(await ed.locator('[data-group="late"] .gs-gbody').count(), 0, "aus = keine Details");
    assert.ok(await ed.isVisible("#gs-kidSafe"), "Chat an = Details sichtbar");
    assert.equal(await ed.isVisible("#gs-lbOrder, [data-group=leaderboard] [data-val=high]"), false, "Bestenliste zugeklappt");
    assert.equal(await ed.locator("section#leaderboard").count(), 0, "kein eigener Abschnitt Leaderboard mehr");
    await ed.waitForFunction(() => /No scores yet|Reset/.test(document.querySelector("#settings .lbpanel")?.textContent || ""));
    assert.equal(await ed.isDisabled("#gsSave"), true);
    assert.equal(await ed.locator("#settings .pro-lock").count(), 3, "Pro-Schloss am Feld: 32 Spieler, 5 min, Bestenliste neu starten");
    assert.equal(await ed.locator("#settings input[type=color], #stage, iframe").count(), 0, "kein Design, keine Vorschau");
    await ed.click('#settings [data-val="link"]');
    await ed.selectOption("#gs-players-max", "4");
    await ed.click("#gs-kidSafe");
    await ed.click('[data-group="chat"] [data-val="10"]');
    await ed.click("#gs-sw-late");
    assert.deepEqual(await groupsOf(), ["late:on", "watch:on", "chat:on", "leaderboard", "host", "reconnect"], "Nachzügler schauen zu: Zuschauer-Zeile erscheint");
    assert.match(await ed.textContent("#gsSummary"), /1–4 players, friends join with an invite link, latecomers watch.*\(kid-safe\)/);
    await ed.click("#gsSave");
    await ed.waitForFunction(() => /New lobbies use these settings/.test(document.getElementById("toasts")?.textContent || ""));
    g = await (await fetch(`${B}/api/games/${game.id}`, { headers: H })).json();
    assert.deepEqual({ join: g.settings.values.join, players: g.settings.values.players, kidSafe: g.settings.values.kidSafe, slowMode: g.settings.values.slowMode, afterStart: g.settings.values.afterStart },
      { join: "link", players: { min: 1, max: 4 }, kidSafe: true, slowMode: 10, afterStart: "watch" });
    assert.deepEqual(g.settings.saved.sort(), ["afterStart", "join", "kidSafe", "players", "slowMode"], "nur Angefasstes wird gespeichert");
    await ed.click("#gsReset");
    await ed.waitForFunction(() => /suggested settings/.test(document.getElementById("toasts")?.textContent || ""));
    // Ideen: Bausteine, die das Spiel noch nicht nutzt, mit Prompt zum Kopieren
    const ideas = await ed.$$eval("#gsIdeas .gs-idea", (l) => l.map((x) => x.dataset.idea));
    assert.deepEqual(ideas, ["screen", "teams", "timer", "submit"]);
    await ed.click('#gsIdeas [data-idea="teams"] button');
    assert.match(await ed.evaluate(() => navigator.clipboard.readText()), /teams/);
    ok("Edit-Seite: Vorlage, eine Zeile pro Funktion mit Schalter, Details nur wenn an, Pro-Schloss am Feld, speichert nur Angefasstes, Ideen mit Prompt");

    // Spiel mit Teams, Zügen und Timer: passende Fragen, Vorlage "team game"
    const tg = await (await fetch(B + "/api/games?title=Teams", { method: "POST", headers: { ...H, "content-type": "text/html" },
      body: "<!doctype html><title>Teams</title><script>Multiplayer.join().then(r => { r.makeTeams(); r.setTurnOrder(); r.startTimer('round'); });</script>" })).json();
    await ed.goto(`${B}/games/${tg.id}/edit#settings`);
    await ed.waitForSelector("#gsSummary");
    assert.match(await ed.textContent("#gsSummary"), /team game.*2 teams/);
    assert.deepEqual(await groupsOf(), ["late:off", "chat:off", "teams", "round", "turn:off", "host", "reconnect"], "Chat zum Nachrüsten auch ohne Chat im Code");
    await ed.click("#gs-sw-chat");
    assert.ok(await ed.isVisible("#gs-kidSafe"), "nachgerüsteter Chat: Details sichtbar");
    assert.equal(await ed.locator('[data-group="chat"] [data-val="lobby"]').count(), 0, "ohne eigene Lobby kein \"In the lobby\"");
    await ed.click('[data-group="teams"] summary'); await ed.selectOption("#gs-teamCount", "3"); await ed.click('[data-group="teams"] [data-val="host"]');
    await ed.click('[data-group="round"] summary'); await ed.selectOption("#gs-roundTime", "45");
    assert.ok(await ed.isVisible("#gs-teamCount"), "aufgeklappte Gruppe bleibt nach Änderung offen");
    await ed.click("#gs-sw-turn"); assert.match(await ed.textContent('[data-group="turn"]'), /30 s per turn/);
    await ed.click("#gsSave");
    await ed.waitForFunction(() => /New lobbies use these settings/.test(document.getElementById("toasts")?.textContent || ""));
    const tgv = (await (await fetch(`${B}/api/games/${tg.id}`, { headers: H })).json()).settings.values;
    assert.deepEqual([tgv.teamCount, tgv.teamPick, tgv.roundTime, tgv.turnTime, tgv.addChat], [3, "host", 45, 30, true]);
    // Im Spiel: makeTeams() nimmt 3 Teams, startTimer("round") 45 s, Zug-Timer läuft
    const tp = await browser.newPage(); tp.on("pageerror", (e) => errors.push(e.message));
    await tp.goto(tg.url);
    await tp.waitForFunction(() => window.Multiplayer && document.readyState === "complete");
    const r = await tp.evaluate(async () => { const room = await Multiplayer.join({ room: "TEAMS" }); window.r2 = room;
      room.makeTeams(); room.setTurnOrder(); room.startTimer("round", 10);
      await new Promise((res) => setTimeout(res, 600));
      return { teams: room.settings.teams.count, round: Math.round(room.timer("round").duration / 1000), turn: Math.round(room.timer("turn")?.duration / 1000) }; });
    assert.deepEqual(r, { teams: 3, round: 45, turn: 30 });
    // Nachgerüsteter Chat: fertiges Fenster erscheint, der Server nimmt Nachrichten an
    await tp.waitForFunction(() => !!document.getElementById("__mp_chat"));
    const said = await tp.evaluate(() => new Promise((res) => { const off = window.r2.chat.onMessage((m) => { if (m.text === "hi team") res(true); }); window.r2.chat.send("hi team"); setTimeout(() => res(false), 3000); }));
    assert.equal(said, true, "Chat-Nachricht kommt an");
    ok("Teams-Spiel: Zeilen Teams, Rundenzeit, Zugzeit (Schalter), Chat nachgerüstet; im Spiel gelten Rundenzeit, Zugzeit und Anzahl Teams");

    // Fest eingebaute zwei Teams und Timer mit eigenen Sekunden: Edit-Seite sagt klar, dass die Einstellung (noch) nicht greift
    const hc = await (await fetch(B + "/api/games?title=Fixed", { method: "POST", headers: { ...H, "content-type": "text/html" },
      body: "<!doctype html><title>Fixed</title><script>Multiplayer.lobby({}); window.go = (r) => { r.makeTeams(['red', 'blue']); r.startTimer('answer', 30); };</script>" })).json();
    await ed.goto(`${B}/games/${hc.id}/edit#settings`);
    await ed.waitForSelector("#gsSummary");
    assert.match(await ed.textContent("#gsSummary"), /2 teams \(set in the code\)/);
    assert.match(await ed.textContent('[data-group="teams"] [data-ignored="teamCount"]'), /always makes 2 teams, so changing this here does nothing yet/);
    assert.ok(await ed.isVisible('[data-ignored="teamCount"]'), "Hinweis auch zugeklappt sichtbar");
    assert.equal(await ed.locator('[data-ignored="roundTime"]').count(), 0, "Rundenzeit \"Game decides\": kein Hinweis");
    await ed.click('[data-ignored="teamCount"] button');
    assert.match(await ed.evaluate(() => navigator.clipboard.readText()), /room\.teamNames\(\)/);
    assert.equal(await ed.locator('[data-group="teams"][open]').count(), 0, "Copy prompt klappt die Gruppe nicht auf");
    await ed.click('[data-group="round"] summary'); await ed.selectOption("#gs-roundTime", "45");
    assert.match(await ed.textContent('[data-ignored="roundTime"]'), /starts its timers with its own times/);
    assert.equal(await ed.locator('[data-ignored="playersMin"], [data-ignored="afterStart"]').count(), 0, "fertige Lobby: Start und Sperre greifen");
    // Im Spiel: teamNames() folgt der Anzahl, makeTeams mit zu vielen Namen wird auf die festgelegte Anzahl gekürzt
    await patch(tg.id, { settings: { teamCount: 3, teamPick: "host" } });
    const tn = await tp.evaluate(async () => { const room = await Multiplayer.join({ room: "TNAMES" });
      const names = room.teamNames(), own = room.teamNames(["cats"]);
      room.makeTeams(["a", "b", "c", "d", "e"]); await new Promise((res) => setTimeout(res, 400));
      return { names, own, made: Object.keys(room.teams()).length, err: room.lastError || null }; });
    assert.deepEqual([tn.names, tn.own, tn.made], [["red", "blue", "green"], ["cats", "red", "blue"], 1]);
    ok("Fest eingebaute Teams/Zeiten: klarer Hinweis mit Prompt am Feld; teamNames() folgt der Anzahl, makeTeams kürzt auf die Einstellung");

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
