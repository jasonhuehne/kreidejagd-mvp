// SDK-Bausteine für Party- und Rundenspiele: Host, Raumzustand, Lobby, Namen, Chat, Moderation, Grenzen.
// Teil 1 prüft das Protokoll direkt an einem Relay ohne Server, Teil 2 SDK und fertige Lobby im Browser.
// Start: node test/bausteine.js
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

(async () => {
  let browser, srv;
  const servers = [];
  try {
    // ---------------- Teil 1: Protokoll ----------------
    const R = await relayServer({ limits: { graceMs: 400 }, blockedWords: () => ["mist"] });
    servers.push(R.server);
    const W = R.W;

    // Host
    // Nacheinander verbinden (wie überall hier): wer zuerst ankommt, wird Host
    const a = wsOpen(`${W}?room=h1&name=Anna`); const wa = await a.next("welcome");
    const b = wsOpen(`${W}?room=h1`); const wb = await b.next("welcome");
    assert.equal(wa.host, wa.id); assert.equal(wb.host, wa.id);
    assert.equal(wa.name, "Anna"); assert.match(wb.name, /^Player \d+$/);
    assert.equal(wb.peers[0].name, "Anna");
    b.j({ t: "lobby", d: { locked: true } });
    assert.equal((await b.next("error")).code, "not_host");
    a.j({ t: "sethost", peer: wb.id });
    assert.equal((await a.next("host")).peer, wb.id);
    b.j({ t: "sethost", peer: wa.id }); await b.next("host", 2000, (m) => m.peer === wa.id);
    b.msgs.length = 0;
    a.j({ t: "bye" }); a.close();
    assert.equal((await b.next("host")).peer, wb.id, "nach dem Gehen wird der Nächste Host");
    ok("Host: Erster ist Host, abgeben geht, nur Host darf Lobby, Nachfolger automatisch");

    // Raumzustand
    const c = wsOpen(`${W}?room=h1`); await c.next("welcome"); await b.next("join");
    b.j({ t: "state", d: { round: 1, phase: "vote", q: "x" } });
    const sb = await b.next("state"), sc = await c.next("state");
    assert.deepEqual(sb.d, { round: 1, phase: "vote", q: "x" }); assert.equal(sc.from, wb.id);
    c.j({ t: "state", d: { q: null, votes: { [wb.id]: 2 } } }); await b.next("state");
    const d = wsOpen(`${W}?room=h1`); const wd = await d.next("welcome");
    assert.deepEqual(wd.state, { round: 1, phase: "vote", votes: { [wb.id]: 2 } }, "Später Beitretende sehen den Stand, null löscht");
    c.j({ t: "state", d: { big: "x".repeat(15000) } }); await c.next("state");
    c.j({ t: "state", d: { big2: "x".repeat(15000) } }); await c.next("state");
    c.j({ t: "state", d: { big3: "x".repeat(15000) } }); await c.next("state");
    c.j({ t: "state", d: { big4: "x".repeat(15000) } }); await c.next("state");
    c.j({ t: "state", d: { big5: "x".repeat(15000) } });
    const err = await c.next("error");
    assert.equal(err.code, "state_too_large"); assert.ok(err.state && !err.state.big5);
    c.j({ t: "state", d: { big: null, big2: null, big3: null, big4: null } }); await c.next("state");
    ok("Raumzustand: Felder setzen/löschen, alle in gleicher Reihenfolge, Neue sehen Stand, Obergrenze");

    // Namen und Chat
    c.j({ t: "name", name: "Carl https://evil.example" });
    const nm = await b.next("name");
    assert.equal(nm.name, "Carl");
    c.j({ t: "chat", text: "hallo www.phish.example und Mist!" });
    const ch = await b.next("chat");
    assert.equal(ch.m.text, "hallo [link removed] und ****!"); assert.equal(ch.m.name, "Carl");
    await c.next("chat"); // Absender bekommt seine Zeile auch
    for (let i = 0; i < 6; i++) c.j({ t: "chat", text: "spam " + i });
    assert.equal((await c.next("error")).code, "chat_too_fast");
    b.j({ t: "mute", peer: wd.id });
    await c.next("mute");
    d.j({ t: "chat", text: "darf ich?" });
    assert.equal((await d.next("error")).code, "muted");
    const e = wsOpen(`${W}?room=h1`); const we = await e.next("welcome");
    assert.ok(we.chat.length >= 2 && we.chat[0].text.startsWith("hallo"), "Neue sehen den Chatverlauf");
    assert.deepEqual(we.muted, [wd.id]);
    ok("Namen und Chat: gefiltert (Links, gesperrte Wörter), Verlauf für Neue, Ratenlimit, Stummschalten");

    // Lobby und Moderation
    b.j({ t: "lobby", d: { maxPlayers: 4 } }); await b.next("lobby");
    const f = wsOpen(`${W}?room=h1`);
    assert.equal(await closeCode(f), 4001, "Raum voll bei maxPlayers");
    b.j({ t: "kick", peer: we.id });
    assert.equal(await closeCode(e), 4010);
    const e2 = wsOpen(`${W}?room=h1`); assert.ok(await e2.next("welcome"), "Kick ohne Bann: darf wieder rein");
    b.j({ t: "lobby", d: { locked: true, started: true } });
    assert.deepEqual((await c.next("lobby", 2000, (m) => m.d.locked)).d, { maxPlayers: 4, locked: true, started: true });
    const g = wsOpen(`${W}?room=h1`);
    assert.equal(await closeCode(g), 4002, "gesperrter Raum");
    ok("Lobby: maxPlayers, sperren, started; Kick entfernt");

    // Bann (eigener Raum, damit die IP-Sperre die anderen Prüfungen nicht stört)
    const h = wsOpen(`${W}?room=ban`); await h.next("welcome");
    const i = wsOpen(`${W}?room=ban`); const wi = await i.next("welcome");
    h.j({ t: "kick", peer: wi.id, ban: true });
    assert.equal(await closeCode(i), 4010);
    const i2 = wsOpen(`${W}?room=ban`);
    assert.equal(await closeCode(i2), 4010, "gebannt: kommt nicht wieder in diesen Raum");
    const i3 = wsOpen(`${W}?room=anderer`); assert.ok(await i3.next("welcome"), "anderer Raum geht");
    [h, i3].forEach((x) => x.close());
    ok("Moderation: Bann sperrt nur diesen Raum");

    // Reconnect in gesperrten Raum
    const k1 = wsOpen(`${W}?room=lock`); await k1.next("welcome");
    const k2 = wsOpen(`${W}?room=lock`); const wk2 = await k2.next("welcome");
    k1.j({ t: "lobby", d: { locked: true } }); await k2.next("lobby");
    k2.terminate(); await sleep(50);
    const k3 = wsOpen(`${W}?room=lock&peer=${wk2.id}&key=${wk2.key}`);
    const wk3 = await k3.next("welcome");
    assert.ok(wk3 && wk3.resumed, "Wiederkehrer kommt trotz Sperre zurück");
    [k1, k3, b, c, d, e2].forEach((x) => x.close());
    ok("Lobby: Wiederkehrer mit Schlüssel dürfen in gesperrte Räume");

    // Grenzen aus limitsFor (wie lib/limits.js): pro Spiel
    const R2 = await relayServer({
      limits: { sweepMs: 200 },
      limitsFor: (game) => game === "klein" ? {
        relay: { maxPlayersPerRoom: 2, maxPresenceBytes: 50, maxMessageBytes: 200, maxPlayersPerGame: 3, roomMsgsPerSecond: 5, idleCloseMs: 1500 },
        state: { maxBytes: 100 }, chat: { maxChars: 10, historySize: 2 },
      } : {},
    });
    servers.push(R2.server);
    const K = `${R2.W}?game=klein&room=`;
    const p1 = wsOpen(K + "r1"), p2 = wsOpen(K + "r1");
    await p1.next("welcome"); await p2.next("welcome");
    assert.equal(await closeCode(wsOpen(K + "r1")), 4001, "maxPlayersPerRoom aus limitsFor");
    const p3 = wsOpen(K + "r2"); await p3.next("welcome");
    assert.equal(await closeCode(wsOpen(K + "r3")), 4011, "maxPlayersPerGame");
    p1.j({ t: "presence", d: { x: "y".repeat(60) } });
    assert.equal((await p1.next("error")).code, "presence_too_large");
    p1.j({ t: "msg", type: "x", d: "z".repeat(300) });
    assert.equal((await p1.next("error")).code, "message_too_large");
    p1.j({ t: "state", d: { s: "z".repeat(120) } });
    assert.equal((await p1.next("error")).code, "state_too_large");
    p1.j({ t: "chat", text: "0123456789abcdef" });
    assert.equal((await p2.next("chat")).m.text, "0123456789");
    await sleep(1100);
    for (let n = 0; n < 20; n++) p1.j({ t: "msg", type: "flood", d: n });
    await sleep(300);
    const got = p2.msgs.filter((m) => m.t === "msg" && m.type === "flood").length;
    assert.ok(got <= 6 && got >= 4, `Raum-Ratenlimit greift (${got} von 20 durch)`);
    // Andere Spiele behalten die Standardwerte
    const o = wsOpen(`${R2.W}?game=gross&room=r1`); await o.next("welcome");
    o.j({ t: "presence", d: { x: "y".repeat(60) } });
    assert.equal(await o.next("error", 300), null);
    o.close();
    // Leerlauf: Raum wird nach idleCloseMs geschlossen
    assert.equal(await closeCode(p3, 2500), 4008, "Raum ohne Nachrichten wird geschlossen");
    [p1, p2].forEach((x) => x.close());
    // Ein Raum pro Spiel: Raum-ID egal, alle landen zusammen; mehrere Räume: Obergrenze
    const R3 = await relayServer({ limitsFor: (game) => game === "einer" ? { relay: { maxRoomsPerGame: 1 } } : { relay: { maxRoomsPerGame: 2 } } });
    servers.push(R3.server);
    // nacheinander verbinden: gleichzeitig geöffnet kann unter Last der zweite zuerst ankommen
    const s1 = wsOpen(`${R3.W}?game=einer&room=AAAAA`); const ws1 = await s1.next("welcome");
    const s2 = wsOpen(`${R3.W}?game=einer&room=BBBBB`); const ws2 = await s2.next("welcome");
    assert.equal(ws1.room, "MAIN"); assert.equal(ws2.peers.length, 1, "beide im selben Raum");
    s2.terminate(); await sleep(50);
    const s3 = wsOpen(`${R3.W}?game=einer&room=CCCCC&peer=${ws2.id}&key=${ws2.key}`);
    assert.ok((await s3.next("welcome")).resumed, "Wiederkehr klappt auch mit anderer Raum-ID");
    const m1 = wsOpen(`${R3.W}?game=zwei&room=r1`), m2 = wsOpen(`${R3.W}?game=zwei&room=r2`);
    await m1.next("welcome"); await m2.next("welcome");
    assert.equal(await closeCode(wsOpen(`${R3.W}?game=zwei&room=r3`)), 4012, "maxRoomsPerGame");
    [s1, s3, m1, m2].forEach((x) => x.close());
    ok("Grenzen pro Spiel aus limitsFor: Spieler pro Raum/Spiel, Presence, Nachricht, Zustand, Chat, Raum-Rate, Leerlauf");

    // ---------------- Teil 2: SDK und fertige Lobby im Browser ----------------
    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bausteine-test-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    browser = await chromium.launch();
    const errors = [];
    const page = async (name) => {
      const pg = await browser.newPage();
      pg.on("pageerror", (x) => errors.push(x.message));
      await pg.goto(B + "/health?room=party");
      await pg.addScriptTag({ url: "/multiplayer.js" });
      await pg.evaluate((n) => {
        window.__started = 0;
        window.__lobby = Multiplayer.lobby({ title: "Test Party", name: n, minPlayers: 2, onStart: () => { window.__started++; } }).then((r) => { window.room = r; });
      }, name);
      return pg;
    };
    const host = await page("Hosty"), guest = await page("Gast");
    const lobbyText = (pg) => pg.evaluate(() => document.getElementById("__mp_lobby").shadowRoot.textContent);
    await host.waitForFunction(() => /Gast/.test(document.getElementById("__mp_lobby")?.shadowRoot.textContent || ""), null, { timeout: 5000 }); // Start-Knopf gibt es immer, auf den zweiten Spieler warten
    assert.match(await lobbyText(host), /PARTY/); assert.match(await lobbyText(host), /Gast/);
    await guest.waitForFunction(() => /Waiting for the host/.test(document.getElementById("__mp_lobby")?.shadowRoot.textContent || ""), null, { timeout: 5000 });
    await host.screenshot({ path: path.join(os.tmpdir(), "lobby-host.png") });
    // Chat über das fertige Fenster
    await guest.evaluate(() => {
      const r = document.getElementById("__mp_chat").shadowRoot;
      r.querySelector(".head").click();
      r.querySelector("input").value = "hallo zusammen";
      r.querySelector("form").requestSubmit();
    });
    await host.waitForFunction(() => /hallo zusammen/.test(document.getElementById("__mp_chat").shadowRoot.textContent), null, { timeout: 3000 });
    // Start: beide kommen ins Spiel, Raum ist gesperrt
    await host.evaluate(() => [...document.getElementById("__mp_lobby").shadowRoot.querySelectorAll("button")].find((x) => x.textContent === "Start game").click());
    await guest.waitForFunction(() => window.room && window.__started === 1, null, { timeout: 3000 });
    await host.waitForFunction(() => window.room && window.room.lobby.locked && window.room.isHost);
    assert.equal(await guest.evaluate(() => getComputedStyle(document.getElementById("__mp_lobby")).display), "none");
    // Zustand über das SDK
    await host.evaluate(() => room.setState({ round: 1 }));
    await guest.waitForFunction(() => room.state.round === 1);
    // Zu spät: gesperrter Raum zeigt Hinweis statt abzustürzen
    const late = await page("Spät");
    await late.waitForFunction(() => /already started/.test(document.getElementById("__mp_lobby").shadowRoot.textContent), null, { timeout: 3000 });
    // Zurück in die Lobby: Ansicht erscheint wieder, zweiter Start ruft onStart erneut
    await host.evaluate(() => room.setLobby({ started: false, locked: false }));
    await guest.waitForFunction(() => getComputedStyle(document.getElementById("__mp_lobby")).display !== "none");
    await host.evaluate(() => room.setLobby({ started: true }));
    await guest.waitForFunction(() => window.__started === 2);
    // Host entfernt Gast über das SDK
    await guest.evaluate(() => { window.__closed = null; room.onPeers(() => {}, (why) => { window.__closed = why; }); });
    await host.evaluate(() => room.kick(room.peers()[0].peer));
    await guest.waitForFunction(() => window.__closed === "kicked", null, { timeout: 3000 });
    ok("Browser: fertige Lobby (Code, Namen, Start, Sperre, zurück), Chat-Fenster, Zustand, Kick");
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
