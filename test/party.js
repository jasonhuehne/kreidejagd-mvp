// Party-Bausteine: Bildschirm + Handys (Rollen, Beitrittscode, /join, QR), Serverzeit und Timer, Geheimes pro Spieler,
// Abgaben/Abstimmungen. Teil 1 prüft das Protokoll am Relay ohne Server, Teil 2 SDK, Beitrittsseite und Lobby im Browser.
// Start: node test/party.js
"use strict";
const http = require("http");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");
const assert = require("assert");
const WebSocket = require("ws");
const { chromium } = require("playwright");
const { attachRelay } = require("../lib/relay");
const { createStore } = require("../lib/store");
const { detectBlocks, gameType } = require("../lib/blocks");

const ok = (m) => console.log("✓", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function relayServer(opts) {
  const server = http.createServer();
  const relay = attachRelay(server, opts);
  return new Promise((res) => server.listen(0, () => res({ server, relay, W: `ws://localhost:${server.address().port}/ws` })));
}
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
const closeCode = (ws, ms = 1500) => Promise.race([ws.closed, sleep(ms).then(() => "offen")]);

const GAME = `<!doctype html><html><head><title>Party</title></head><body><h1>Party</h1><script>
  // Nie aufgerufen, nur damit die Bausteine erkannt werden (lib/blocks.js)
  async function never() {
    const room = await Multiplayer.join({ as: "screen" });
    room.setSecret("x", {}); room.submit("answer", 1); room.startTimer("t", 5); room.setState({ a: 1 }); room.joinTeam("red"); room.nextTurn();
    await Multiplayer.join({ as: "spectator" });
    Multiplayer.lobby({ title: "x" });
  }
</script></body></html>`;

(async () => {
  let browser, srv;
  const servers = [];
  try {
    // ---------------- Erkennung ----------------
    const files = (t) => new Map([["index.html", Buffer.from(t)]]);
    assert.deepEqual(detectBlocks(files(GAME)).filter((b) => ["screen", "timer", "secret", "submit", "state"].includes(b)).sort(), ["screen", "secret", "state", "submit", "timer"]);
    assert.ok(detectBlocks(files("<script>room.timeLeft('a')</script>")).includes("state"), "Timer brauchen den Raumzustand");
    const lbOnly = "<script>const lb = Multiplayer.leaderboard('main'); lb.submit(123); form.submit();</script>";
    assert.ok(!detectBlocks(files(lbOnly)).includes("submit"), "lb.submit(Zahl) ist keine Abgabe");
    assert.equal(gameType(files(lbOnly)), "singleplayer");
    assert.equal(gameType(files("<script>room.vote('best', id)</script>")), "multiplayer");
    const b2 = detectBlocks(files("<script>Multiplayer.join({ as: 'spectator' }); room.makeTeams(['a','b']); if (room.isMyTurn) room.nextTurn();</script>"));
    for (const b of ["spectate", "teams", "turns", "state"]) assert.ok(b2.includes(b), b);
    assert.ok(detectBlocks(files("<script>room.newSeed()</script>")).includes("state"));
    ok("Erkennung: screen, timer (+state), secret, submit, spectate, teams/turns (+state); Bestenliste allein bleibt Singleplayer");

    // ---------------- Teil 1: Protokoll ----------------
    const R = await relayServer({ limits: { graceMs: 400, maxPlayersPerRoom: 2, maxScreensPerRoom: 1, submitKeys: 2, submitBytes: 64, secretBytes: 64 } });
    servers.push(R.server);
    const W = R.W;

    // Rollen: Spieler zuerst, dann Bildschirm übernimmt den Host
    const p1 = wsOpen(`${W}?room=MAIN&name=Ana`); const w1 = await p1.next("welcome");
    assert.equal(w1.role, "player"); assert.equal(w1.host, w1.id);
    assert.match(w1.code, /^[A-HJKMNP-Z2-9]{5}$/, "Raum MAIN bekommt einen eigenen Beitrittscode");
    assert.ok(Math.abs(w1.now - Date.now()) < 1000);
    const sc = wsOpen(`${W}?room=MAIN&as=screen`); const ws_ = await sc.next("welcome");
    assert.equal(ws_.role, "screen"); assert.equal(ws_.host, ws_.id, "Bildschirm wird Host"); assert.equal(ws_.name, "Screen");
    assert.equal((await p1.next("host")).peer, ws_.id);
    const j = await p1.next("join"); assert.equal(j.role, "screen");
    assert.equal(ws_.code, w1.code);
    // Bildschirm zählt nicht als Spieler: noch ein Spieler passt (max 2), der dritte nicht
    const p2 = wsOpen(`${W}?room=${w1.code}&name=Ben`); const w2 = await p2.next("welcome");
    assert.equal(w2.room, "MAIN", "Beitrittscode führt in denselben Raum");
    assert.deepEqual(w2.peers.map((p) => p.role).sort(), ["player", "screen"]);
    const p3 = wsOpen(`${W}?room=MAIN`); assert.equal(await closeCode(p3), 4001);
    const sc2 = wsOpen(`${W}?room=MAIN&as=screen`); assert.equal(await closeCode(sc2), 4001, "Grenze für Bildschirme");
    assert.deepEqual(R.relay.findCode(w1.code.toLowerCase()), { gameId: "_lokal", roomId: "MAIN" });
    assert.equal(R.relay.findCode("ZZZZZ"), null); assert.equal(R.relay.findCode("../x"), null);
    // Zufälliger Raumcode = Beitrittscode
    const r2 = wsOpen(`${W}?room=KXQPA`); assert.equal((await r2.next("welcome")).code, "KXQPA"); r2.close();
    ok("Rollen: Bildschirm wird Host, zählt nicht als Spieler, eigene Grenze; Beitrittscode (auch für MAIN), findCode");

    // Serverzeit
    p1.j({ t: "time", c: 42 }); const tm = await p1.next("time"); assert.equal(tm.c, 42); assert.ok(Math.abs(tm.now - Date.now()) < 1000);
    ok("Serverzeit");

    // Geheimes: nur Host, nur an den Spieler, bleibt beim Wiederverbinden
    p1.j({ t: "secret", peer: w2.id, d: { role: "spy" } }); assert.equal((await p1.next("error")).code, "not_host");
    sc.j({ t: "secret", peer: w2.id, d: { role: "spy" } });
    assert.deepEqual((await p2.next("secret")).d, { role: "spy" });
    assert.equal(await p1.next("secret", 300), null, "andere sehen das Geheimnis nicht");
    sc.j({ t: "secret", peer: w2.id, d: "x".repeat(100) }); assert.equal((await sc.next("error")).code, "secret_too_large");
    p2.terminate(); await sleep(100);
    const p2b = wsOpen(`${W}?room=MAIN&peer=${w2.id}&key=${w2.key}`); const w2b = await p2b.next("welcome");
    assert.ok(w2b.resumed); assert.deepEqual(w2b.secret, { role: "spy" });
    ok("Geheimes: nur vom Host, nur an den Empfänger, Größengrenze, bleibt nach Reconnect");

    // Abgaben
    p1.j({ t: "submit", key: "answer", d: "Paris" });
    assert.equal((await p1.next("submit")).d, "Paris", "Absender sieht eigenen Wert");
    assert.equal((await sc.next("submit")).d, "Paris", "Host sieht den Wert");
    const hid = await p2b.next("submit"); assert.equal(hid.hidden, true); assert.equal(hid.d, null, "andere sehen nur, dass abgegeben wurde");
    sc.j({ t: "submit", key: "answer", d: 1 }); assert.equal((await sc.next("error")).code, "not_player");
    p2b.j({ t: "submit", key: "answer", d: "x".repeat(100) }); assert.equal((await p2b.next("error")).code, "submit_too_large");
    p2b.j({ t: "submit", key: "k2", d: 1 }); await p2b.next("submit");
    p2b.j({ t: "submit", key: "k3", d: 1 }); assert.equal((await p2b.next("error")).code, "too_many_keys");
    // Neu Verbindender sieht den verdeckten Stand
    const late = wsOpen(`${W}?room=MAIN&peer=${w2.id}&key=${w2.key}`); const wl = await late.next("welcome");
    assert.deepEqual(wl.subs.answer, { revealed: false, d: {}, hidden: [w1.id] });
    p2b.terminate();
    // Host wechselt: neuer Host bekommt alle Werte
    sc.j({ t: "sethost", peer: w1.id }); assert.equal((await p1.next("host")).peer, w1.id);
    const sub = await p1.next("subs"); assert.equal(sub.d.answer.d[w1.id], "Paris");
    p1.j({ t: "sethost", peer: ws_.id }); await sc.next("host", 2000, (m) => m.peer === ws_.id);
    late.j({ t: "submit", key: "answer", d: "Rom" }); await sc.next("submit", 2000, (m) => m.d === "Rom");
    p1.j({ t: "reveal", key: "answer" }); assert.equal((await p1.next("error")).code, "not_host");
    sc.j({ t: "reveal", key: "answer" });
    const rv = await late.next("reveal"); assert.deepEqual(rv.d, { [w1.id]: "Paris", [w2.id]: "Rom" });
    late.j({ t: "submit", key: "answer", d: "Oslo" }); assert.equal((await late.next("error")).code, "submit_closed");
    sc.j({ t: "clear", key: "answer" }); assert.equal((await late.next("clear")).key, "answer");
    late.j({ t: "submit", key: "answer", d: "Oslo" }); assert.ok(await late.next("submit", 2000, (m) => m.d === "Oslo"), "nach clear neue Runde");
    late.j({ t: "submit", key: "answer", d: null }); assert.equal((await sc.next("submit", 2000, (m) => m.d === null)).from, w2.id, "zurückziehen");
    ok("Abgaben: verdeckt für andere, Host/Absender sehen Werte, reveal, clear, zurückziehen, Grenzen, neuer Host bekommt alles");

    // Bildschirm geht: nächster Host ist ein Bildschirm, falls einer da ist; sonst ein Spieler
    sc.j({ t: "bye" }); sc.close();
    const nh = await p1.next("host", 2000, (m) => m.peer !== ws_.id); assert.ok(nh && [w1.id, w2.id].includes(nh.peer));
    // Gesperrter Raum: Bildschirm darf trotzdem rein und wird wieder Host
    const hostWs = nh.peer === w1.id ? p1 : late;
    hostWs.j({ t: "lobby", d: { locked: true } }); await p1.next("lobby");
    const sc3 = wsOpen(`${W}?room=MAIN&as=screen`); const w3 = await sc3.next("welcome");
    assert.ok(w3 && w3.host === w3.id, "Bildschirm kommt in gesperrten Raum und übernimmt den Host");
    [p1, late, sc3].forEach((w) => w.close());
    ok("Host-Nachfolge, Bildschirm in gesperrtem Raum");

    // Zuschauer und Abwesend
    const R2 = await relayServer({ limits: { graceMs: 600, maxPlayersPerRoom: 1, maxSpectatorsPerRoom: 1 } });
    servers.push(R2.server);
    const v1 = wsOpen(`${R2.W}?room=sp&as=spectator`); const wv1 = await v1.next("welcome");
    assert.equal(wv1.role, "spectator"); assert.match(wv1.name, /^Viewer \d+$/); assert.equal(wv1.host, wv1.id, "allein im Raum: Zuschauer ist Host");
    const q1 = wsOpen(`${R2.W}?room=sp`); const wq1 = await q1.next("welcome");
    assert.equal(wq1.host, wq1.id, "Spieler übernimmt den Host vom Zuschauer"); assert.equal((await v1.next("host")).peer, wq1.id);
    q1.j({ t: "lobby", d: { locked: true } }); await v1.next("lobby");
    const q2 = wsOpen(`${R2.W}?room=sp`); assert.equal(await closeCode(q2), 4002, "Spieler kommen nicht in gesperrte Räume");
    v1.j({ t: "submit", key: "a", d: 1 }); assert.equal((await v1.next("error")).code, "not_player");
    const v2 = wsOpen(`${R2.W}?room=sp&as=spectator`); assert.equal(await closeCode(v2), 4001, "Grenze für Zuschauer");
    v1.close(); await q1.next("leave");
    const v3 = wsOpen(`${R2.W}?room=sp&as=spectator`); const wv3 = await v3.next("welcome");
    assert.ok(wv3, "Zuschauer kommen in gesperrte und volle Räume");
    // Abwesend: Tab im Hintergrund, dann Verbindung weg und zurück
    q1.j({ t: "away", d: true }); assert.deepEqual(await v3.next("away"), { t: "away", peer: wq1.id, away: true });
    q1.j({ t: "away", d: true }); assert.equal(await v3.next("away", 200), null, "nur Änderungen werden gemeldet");
    q1.j({ t: "away", d: false }); assert.equal((await v3.next("away")).away, false);
    q1.terminate(); assert.equal((await v3.next("away")).away, true, "Verbindung weg = abwesend");
    const v4 = wsOpen(`${R2.W}?room=sp&as=spectator`); await closeCode(v4, 300);
    const q1b = wsOpen(`${R2.W}?room=sp&peer=${wq1.id}&key=${wq1.key}`); await q1b.next("welcome");
    assert.equal((await v3.next("away")).away, false, "zurück = nicht mehr abwesend");
    q1b.j({ t: "away", d: true }); await v3.next("away");
    v3.close(); await q1b.next("leave", 2000, (m) => m.peer === wv3.id);
    const v5 = wsOpen(`${R2.W}?room=sp&as=spectator`); const wv5 = await v5.next("welcome");
    assert.equal(wv5.peers.find((p) => p.peer === wq1.id).away, true, "welcome enthält away");
    [q1b, v5].forEach((w) => w.close());
    ok("Zuschauer: eigene Grenze, auch in gesperrte Räume, kein Abgeben, Host-Rang; Abwesend bei Hintergrund und Abbruch");

    // ---------------- Teil 2: Server, SDK, Beitrittsseite, Lobby ----------------
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "party-test-"));
    const s0 = createStore(dataDir);
    s0.createUser({ id: "u_f", email: "free@example.com", role: "user", plan: "free", createdAt: Date.now() });
    s0.flush();
    await sleep(100);
    const port = require("./port")();
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "free@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const auth = { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    let r = await fetch(`${B}/api/games`, { method: "POST", headers: { ...auth, "content-type": "text/html" }, body: GAME });
    assert.equal(r.status, 201);
    const game = await r.json();
    const gameUrl = game.url;
    assert.ok(gameUrl, "Spiel-Link");

    // Beitrittsseite
    r = await fetch(`${B}/join`); assert.equal(r.status, 200); assert.match(await r.text(), /Join a game/);
    r = await fetch(`${B}/join/ZZZZZ`, { redirect: "manual" }); assert.equal(r.status, 302); assert.match(r.headers.get("location"), /^\/join\?code=ZZZZZ&missing=1$/);

    browser = await chromium.launch();
    const errors = [];
    const open = async (url) => { const pg = await browser.newPage(); pg.on("pageerror", (x) => errors.push(x.message)); await pg.goto(url); return pg; };
    const screen = await open(gameUrl);
    await screen.evaluate(async () => { window.room = await Multiplayer.join({ as: "screen" }); window.__timers = []; room.onTimer((n) => __timers.push(n)); });
    const info = await screen.evaluate(() => ({ role: room.role, isScreen: room.isScreen, isHost: room.isHost, code: room.code, joinUrl: room.joinUrl, qr: room.qrUrl, url: location.search }));
    assert.equal(info.role, "screen"); assert.ok(info.isScreen && info.isHost);
    assert.match(info.code, /^[A-HJKMNP-Z2-9]{5}$/);
    assert.equal(info.joinUrl, `${B}/join/${info.code}`);
    r = await fetch(info.qr); assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /svg/); assert.match(await r.text(), /^<svg[^>]+viewBox/);
    // Handy: Code auf der Beitrittsseite eintippen (kleingeschrieben, mit Leerzeichen) -> im Raum des Bildschirms
    const phone1 = await open(`${B}/join`);
    await phone1.fill("#code", ` ${info.code.toLowerCase()} `);
    await Promise.all([phone1.waitForURL(/\/g\//), phone1.click("button[type=submit]")]);
    assert.ok(phone1.url().includes("room="), phone1.url());
    const phone2 = await open(`${B}/join/${info.code}`);
    for (const ph of [phone1, phone2]) await ph.evaluate(async () => { window.room = await Multiplayer.join(); window.__timers = []; room.onTimer((n) => __timers.push(n)); });
    const ids = await Promise.all([phone1, phone2].map((ph) => ph.evaluate(() => room.me.id)));
    await screen.waitForFunction(() => room.players().length === 2);
    assert.deepEqual(await phone1.evaluate(() => [room.isHost, room.role, room.players().length, room.peers().length]), [false, "player", 2, 2]);
    ok("Browser: Bildschirm öffnet Raum, Handys kommen über /join + Code bzw. Link, players() ohne Bildschirm, QR-Code");

    // Serverzeit + Timer
    const skew = await Promise.all([screen, phone1].map((pg) => pg.evaluate(() => room.now() - Date.now())));
    assert.ok(Math.abs(skew[0] - skew[1]) < 300, String(skew));
    await screen.evaluate(() => room.startTimer("answer", 1));
    await phone1.waitForFunction(() => room.timeLeft("answer") > 500 && room.timer("answer").running);
    await phone2.waitForFunction(() => __timers.includes("answer"), null, { timeout: 4000 });
    await screen.waitForFunction(() => __timers.includes("answer"), null, { timeout: 4000 });
    assert.equal(await phone1.evaluate(() => room.timeLeft("answer")), 0);
    await screen.evaluate(() => { room.startTimer("p", 10); room.pauseTimer("p"); });
    await phone1.waitForFunction(() => room.timer("p") && room.timer("p").paused);
    const left = await phone1.evaluate(() => room.timeLeft("p")); await sleep(300);
    assert.equal(await phone1.evaluate(() => room.timeLeft("p")), left, "pausiert = steht");
    await screen.evaluate(() => room.resumeTimer("p")); await phone1.waitForFunction(() => room.timer("p").running);
    await screen.evaluate(() => room.stopTimer("p")); await phone1.waitForFunction(() => room.timer("p") === null);
    ok("Browser: Serverzeit gleich, Timer läuft überall ab (onTimer), Pause/Weiter/Stopp");

    // Geheimes
    await phone1.evaluate(() => { window.__sec = []; room.onSecret((d) => __sec.push(d)); });
    await screen.evaluate((id) => room.setSecret(id, { role: "spy", word: "Banane" }), ids[0]);
    await phone1.waitForFunction(() => room.secret && room.secret.role === "spy" && __sec.length === 1);
    await sleep(200); assert.equal(await phone2.evaluate(() => room.secret), null);
    ok("Browser: Geheimes nur beim Empfänger");

    // Abgaben + Abstimmung
    await screen.evaluate(() => { window.__subs = []; room.onSubmit((k, from, val) => __subs.push([k, val])); });
    await phone1.evaluate(() => room.submit("answer", "Paris"));
    await screen.waitForFunction(() => __subs.length === 1);
    await phone2.waitForFunction((id) => room.submitted("answer", id), ids[0]);
    assert.deepEqual(await phone2.evaluate(() => room.submissions("answer")), { [ids[0]]: true });
    assert.deepEqual(await screen.evaluate(() => [room.waitingFor("answer"), room.allSubmitted("answer")]), [[ids[1]], false]);
    await phone2.evaluate(() => room.submit("answer", "Rom"));
    await screen.waitForFunction(() => room.allSubmitted("answer"));
    assert.deepEqual(await screen.evaluate(() => room.submissions("answer")), { [ids[0]]: "Paris", [ids[1]]: "Rom" });
    await phone2.evaluate(() => { window.__rev = null; room.onReveal((k, all) => { __rev = all; }); });
    await screen.evaluate(() => room.reveal("answer"));
    await phone2.waitForFunction(() => __rev && Object.keys(__rev).length === 2);
    assert.ok(await phone2.evaluate(() => room.isRevealed("answer")));
    // Abstimmung: beide stimmen für Spieler 1
    for (const ph of [phone1, phone2]) await ph.evaluate((id) => room.vote("best", id), ids[0]);
    await screen.waitForFunction(() => room.allSubmitted("best"));
    assert.deepEqual(await screen.evaluate(() => room.tally("best")), [{ choice: ids[0], count: 2, voters: ids }]);
    assert.deepEqual(await phone1.evaluate(() => room.tally("best")), [{ choice: ids[0], count: 1, voters: [ids[0]] }], "vor reveal nur eigene Stimme sichtbar");
    await screen.evaluate(() => room.clearSubmissions());
    await phone1.waitForFunction(() => !room.submitted("best") && room.waitingFor("answer").length === 2);
    ok("Browser: Abgaben verdeckt/aufgedeckt, waitingFor/allSubmitted, vote/tally, clearSubmissions");

    // Teams, gemeinsamer Zufall, Zugreihenfolge
    await phone1.evaluate(() => room.joinTeam("red"));
    await screen.waitForFunction((id) => room.teamOf(id) === "red", ids[0]);
    await screen.evaluate(() => room.makeTeams(["red", "blue"]));
    await phone2.waitForFunction(() => Object.keys(room.teams()).length === 2);
    const teams = await phone2.evaluate(() => room.teams());
    assert.deepEqual(Object.values(teams).map((t) => t.length), [1, 1]);
    assert.ok(await phone1.evaluate(() => room.players().every((p) => p.team)));
    await screen.evaluate(() => room.newSeed());
    await phone1.waitForFunction(() => room.state.$seed);
    await phone2.waitForFunction(() => room.state.$seed);
    const rolls = await Promise.all([screen, phone1, phone2].map((pg) => pg.evaluate(() => { const r = room.random("dice"); return [r(), r(), room.shuffle([1, 2, 3, 4, 5, 6], "deck").join("")]; })));
    assert.deepEqual(rolls[0], rolls[1]); assert.deepEqual(rolls[1], rolls[2]);
    assert.ok(rolls[0][0] >= 0 && rolls[0][0] < 1 && rolls[0][0] !== rolls[0][1]);
    assert.equal(await screen.evaluate(() => Multiplayer.random("x")()), await phone1.evaluate(() => Multiplayer.random("x")()));
    for (const pg of [phone1, phone2]) await pg.evaluate(() => { window.__turns = []; room.onTurn((id) => __turns.push(id)); });
    await screen.evaluate((order) => room.setTurnOrder(order), ids);
    await phone1.waitForFunction(() => room.isMyTurn);
    await phone2.evaluate(() => room.nextTurn()); await sleep(200);
    assert.ok(await phone1.evaluate(() => room.isMyTurn), "nur wer dran ist (oder der Host) kann weitergeben");
    await phone1.evaluate(() => room.nextTurn());
    await phone2.waitForFunction(() => room.isMyTurn);
    assert.deepEqual(await phone2.evaluate(() => __turns), ids);
    ok("Browser: Teams (selbst wählen, makeTeams), gemeinsamer Zufall, Zugreihenfolge mit onTurn");

    // Abwesend + Zugreihenfolge überspringt abwesende Spieler
    await phone1.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    await screen.waitForFunction((id) => room.players().find((p) => p.peer === id).away === true, ids[0]);
    await phone2.evaluate(() => room.nextTurn());
    await sleep(200);
    assert.ok(await phone2.evaluate(() => room.isMyTurn), "abwesender Spieler wird übersprungen");
    await phone1.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
    await screen.waitForFunction((id) => !room.players().find((p) => p.peer === id).away, ids[0]);
    ok("Browser: Abwesend-Status (Tab im Hintergrund), nextTurn überspringt Abwesende");

    // Zuschauer im Browser
    const viewer = await open(gameUrl + "?room=" + info.code);
    await viewer.evaluate(async () => { window.room = await Multiplayer.join({ as: "spectator" }); });
    assert.deepEqual(await viewer.evaluate(() => [room.isSpectator, room.players().length, room.spectators().length]), [true, 2, 1]);
    await screen.waitForFunction(() => room.spectators().length === 1 && room.players().length === 2);
    await viewer.close();
    ok("Browser: Zuschauer sieht Spieler, zählt nicht als Spieler");

    // Fertige Lobby auf dem Bildschirm: Beitritt am Handy mit Code + QR, Bildschirm steht nicht in der Spielerliste
    const tv = await open(gameUrl);
    await tv.evaluate(() => { Multiplayer.lobby({ as: "screen", title: "TV" }); });
    await tv.waitForFunction(() => /Join with your phone/.test(document.getElementById("__mp_lobby")?.shadowRoot.textContent || ""), null, { timeout: 5000 });
    const lobbyText = await tv.evaluate(() => document.getElementById("__mp_lobby").shadowRoot.textContent);
    assert.match(lobbyText, /Players · 0/); assert.match(lobbyText, new RegExp(`localhost:${port}/join`));
    assert.ok(await tv.evaluate(() => !!document.getElementById("__mp_lobby").shadowRoot.querySelector("[part=qr] svg")));
    assert.match(await screen.evaluate(() => room.qrSvg()), /^<svg/);
    await tv.screenshot({ path: path.join(os.tmpdir(), "lobby-screen.png") });
    ok("Browser: fertige Lobby zeigt auf dem Bildschirm Beitrittsseite, Code und QR-Code");

    // Handy-Helfer: ohne Unterstützung kein Fehler
    assert.equal(typeof (await screen.evaluate(() => Multiplayer.vibrate(10))), "boolean");
    await screen.evaluate(() => Multiplayer.keepAwake());
    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
    servers.forEach((s) => s.close());
    setTimeout(() => process.exit(), 200);
  }
})();
