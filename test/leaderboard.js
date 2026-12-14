// Bestenliste (optionaler Baustein): Logik mit Grenzen, HTTP-API für Spiele (ohne Account, CORS),
// Besitzer-Ansicht/Zurücksetzen im Dashboard, SDK und fertige Anzeige im gehosteten Spiel.
// Start: node test/leaderboard.js
"use strict";
// Spiel-Token für die Bestenliste holen (wie das SDK beim Laden des Spiels) und in den Eintrag legen
const withRun = async (lbUrl, body) => ({ ...body, run: (await (await fetch(lbUrl.replace(/\/_lb\/[^/?]+(\?.*)?$/, "/_lbrun"), { method: "POST" })).json().catch(() => ({}))).run });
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
      cleanName: (n, max) => String(n || "").trim().slice(0, max), requireRun: false });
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

    // Bestenliste pro Lobby: nur im Speicher, getrennt von der dauerhaften, nur solange die Lobby offen ist
    const open = new Set(["g1:ABCDE", "g1:MAIN"]);
    const lr = createLeaderboards({ store, limitsFor: () => ({ leaderboard: { maxBoards: 1, maxEntries: 3, maxNameChars: 5, submitsPerMin: 10 } }),
      cleanName: (n, max) => String(n || "").trim().slice(0, max), roomOpen: (g, r) => open.has(`${g}:${r}`), requireRun: false });
    assert.equal(lr.submit("g1", "main", { name: "Ola", score: 3, room: "abcde" }).room, "ABCDE", "Code egal ob klein oder groß");
    assert.equal(lr.submit("g1", "zwei", { name: "Ola", score: 3, room: "MAIN" }).improved, true, "Lobby-Listen zählen nicht zu maxBoards des Spiels");
    assert.deepEqual(lr.top("g1", "main", 10, "ABCDE").entries.map(e => e.name), ["Ola"]);
    assert.ok(!lr.top("g1", "main").entries.some(e => e.name === "Ola"), "dauerhafte Liste bleibt unberührt");
    assert.equal(lr.top("g1", "main", 10, "MAIN").entries.length, 0, "andere Lobby hat eigene Liste");
    assert.throws(() => lr.submit("g1", "main", { name: "X", score: 1, room: "ZZZZZ" }), (e) => e.status === 404, "geschlossene Lobby");
    assert.throws(() => lr.submit("g1", "main", { name: "X", score: 1, room: "../x" }), (e) => e.status === 400);
    lr.dropRoom("g1", "ABCDE");
    assert.equal(lr.top("g1", "main", 10, "ABCDE").entries.length, 0, "Lobby zu: Liste weg");
    ok("Bestenliste pro Lobby: getrennt von der dauerhaften, je Lobby eigene, verfällt mit der Lobby");

    {
    // Schutz gegen erfundene Punkte: Spiel-Token, einmal pro Liste, Punkte pro Sekunde, Ausreißer, einzelne Einträge löschen
    const rulesG = {};
    const lt = createLeaderboards({ store, rulesFor: (g) => rulesG[g] || {}, limitsFor: () => ({ leaderboard: { maxBoards: 3, maxEntries: 20, maxNameChars: 10, submitsPerMin: 10 } }),
      cleanName: (n, max) => String(n || "").trim().slice(0, max), secret: "s1" });
    assert.throws(() => lt.submit("t1", "main", { name: "A", score: 1 }), (e) => e.status === 403 && /running game/.test(e.message), "ohne Token");
    assert.throws(() => lt.submit("t1", "main", { name: "A", score: 1, run: "abc.def" }), (e) => e.status === 403, "kaputtes Token");
    const foreign = createLeaderboards({ store, secret: "anderes" }).run("t1");
    assert.throws(() => lt.submit("t1", "main", { name: "A", score: 1, run: foreign }), (e) => e.status === 403, "Token mit fremdem Schlüssel");
    assert.throws(() => lt.submit("t1", "main", { name: "A", score: 1, run: lt.run("t2") }), (e) => e.status === 403, "Token eines anderen Spiels");
    const t = lt.run("t1");
    const first = lt.submit("t1", "main", { name: "A", score: 1, run: t });
    assert.ok(first.next && first.next !== t, "Antwort bringt das nächste Token");
    assert.throws(() => lt.submit("t1", "main", { name: "A", score: 2, run: t }), (e) => e.status === 403 && /already sent/.test(e.message), "Token nur einmal pro Liste");
    assert.equal(lt.submit("t1", "zwei", { name: "A", score: 2, run: t }).improved, true, "dasselbe Token für eine andere Liste geht");
    assert.equal(lt.submit("t1", "main", { name: "A", score: 3, run: first.next }).best, 3, "nächstes Token geht");
    // Punkte pro Sekunde: Token mit Startzeit vor 10 s, 5 Punkte/s => höchstens 50
    rulesG.t1 = { rate: 5 };
    const old = (secs) => { const realNow = Date.now; Date.now = () => realNow() - secs * 1000; try { return lt.run("t1"); } finally { Date.now = realNow; } };
    assert.throws(() => lt.submit("t1", "main", { name: "B", score: 80, run: old(10) }), /too high for the time/, "zu schnell");
    assert.equal(lt.submit("t1", "main", { name: "B", score: 45, run: old(10) }).improved, true, "im Rahmen");
    const chained = lt.submit("t1", "main", { name: "C", score: 40, run: old(10) }).next;
    assert.equal(lt.submit("t1", "main", { name: "C", score: 48, run: chained }).improved, true, "nächstes Token behält die Startzeit");
    rulesG.t1 = { rate: 5, order: "asc" };
    assert.equal(lt.submit("t1", "zeit", { name: "B", score: 999, run: lt.run("t1") }).improved, true, "Grenze gilt nur, wenn höher besser ist");
    rulesG.t1 = {};
    assert.throws(() => lt.submit("t1", "main", { name: "D", score: 1, run: old(13 * 3600) }), /too old/, "Token nach 12 h abgelaufen");
    // Ausreißer: Wert weit über dem Rest wird markiert, öffentlich unsichtbar
    for (const [nm, sc] of [["E", 40], ["F", 42], ["G", 50], ["H", 38]]) lt.submit("t1", "main", { name: nm, score: sc, run: lt.run("t1") });
    lt.submit("t1", "main", { name: "Cheat", score: 99999, run: lt.run("t1") });
    const own = lt.list("t1").find((b) => b.board === "main");
    assert.equal(own.flagged, 1); assert.equal(own.entries[0].name, "Cheat"); assert.equal(own.entries[0].flag, true); assert.equal(own.entries[0].key, "cheat");
    assert.ok(!("flag" in lt.top("t1", "main").entries[0]) && !("key" in lt.top("t1", "main").entries[0]), "öffentliche Liste ohne Markierung und Schlüssel");
    lt.removeEntry("t1", "main", "cheat");
    assert.ok(!lt.top("t1", "main").entries.some((e) => e.name === "Cheat"), "einzelner Eintrag gelöscht");
    assert.throws(() => lt.removeEntry("t1", "main", "cheat"), (e) => e.status === 404);
    ok("Schutz: Spiel-Token (signiert, pro Spiel, einmal pro Liste, 12 h), Punkte pro Sekunde, Ausreißer markiert, Einträge einzeln löschen");
    }

    // ---------- Server ----------
    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-srv-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "lb@example.com" }) })).json();
    const u = new URL(devLink);
    const r = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: u.searchParams.get("token") }) });
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const html = `<!doctype html><html><head><title>Score Test</title></head><body><h1>Score Test</h1><script>window.lb = () => Multiplayer.leaderboard("main");</script></body></html>`;
    const game = await (await fetch(B + "/api/games?title=Score", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: html })).json();
    const LB = `${B}/g/${game.id}/_lb/main`;

    // Vom Spiel aus: ohne Cookie, CORS offen, text/plain ohne Vorab-Anfrage
    let res = await fetch(LB, { method: "POST", headers: { "content-type": "text/plain", origin: "null" }, body: JSON.stringify(await withRun(LB, { name: "Lea https://x.example", score: 42 })) });
    assert.equal(res.status, 200); assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal((await res.json()).name, "Lea", "Name gefiltert (Links raus)");
    res = await fetch(LB, { method: "POST", body: JSON.stringify({ name: "Fake", score: 1e9 }) });
    assert.equal(res.status, 403, "ohne Spiel-Token abgelehnt"); assert.match((await res.json()).error, /running game/);
    const top = await (await fetch(LB)).json();
    assert.deepEqual(top.entries.map(e => [e.name, e.score]), [["Lea", 42]]);
    for (let i = 2; i <= PLANS.free.leaderboard.maxBoards; i++)
      assert.equal((await fetch(`${B}/g/${game.id}/_lb/b${i}`, { method: "POST", body: JSON.stringify(await withRun(`${B}/g/${game.id}/_lb/b${i}`, { name: "A", score: 1 })) })).status, 200, `Free: Bestenliste ${i} erlaubt`);
    assert.equal((await fetch(`${B}/g/${game.id}/_lb/zuviel`, { method: "POST", body: JSON.stringify(await withRun(`${B}/g/${game.id}/_lb/zuviel`, { name: "A", score: 1 })) })).status, 409, `Free: ${PLANS.free.leaderboard.maxBoards} Bestenlisten`);
    assert.equal((await fetch(`${B}/g/nichtda1/_lb/main`)).status, 404);
    const plain = await (await fetch(B + "/api/games?title=Plain", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: "<!doctype html><title>Plain</title><p>no scores here</p>" })).json();
    assert.equal((await fetch(`${B}/g/${plain.id}/_lb/main`, { method: "POST", body: JSON.stringify(await withRun(`${B}/g/${plain.id}/_lb/main`, { name: "A", score: 1 })) })).status, 403, "Spiel ohne Bestenliste im Code");
    // Ratenlimit pro IP und Spiel
    let limited = 0;
    for (let i = 0; i < PLANS.free.leaderboard.submitsPerMin + 2; i++) {
      const x = await fetch(LB, { method: "POST", body: JSON.stringify(await withRun(LB, { name: "Spam" + i, score: i })) });
      if (x.status === 429) limited++;
    }
    assert.ok(limited >= 2, "zu viele Einträge pro Minute werden abgewiesen");
    ok("HTTP: Spiel trägt ohne Account ein, CORS offen, Namen gefiltert, Free-Grenze Bestenlisten, Ratenlimit");

    // Besitzer: Dashboard-API
    const H = { cookie, "x-requested-with": "app" };
    const all = (await (await fetch(`${B}/api/games`, { headers: H })).json()).games;
    const view = all.find(x => x.id === game.id), plainView = all.find(x => x.id === plain.id);
    assert.equal(view.leaderboards, PLANS.free.leaderboard.maxBoards);
    assert.deepEqual(view.blocks, ["leaderboard"]); assert.deepEqual(plainView.blocks, [], "Bausteine beim Upload erkannt");
    assert.equal((await fetch(`${B}/api/games/${plain.id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify({ ui: { lobby: { invite: "link" } } }) })).status, 409, "nichts anzupassen ohne Bausteine");
    const saved = await (await fetch(`${B}/api/games/${game.id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify({ ui: { lobby: { invite: "link" }, leaderboard: { show: "manual" } } }) })).json();
    assert.deepEqual(saved.settings.saved, ["lbShow"], "Einstellungen nur für genutzte Bausteine");
    // Relay: Chat und Raumzustand nur für Spiele, die sie nutzen
    const WebSocket = require("ws");
    const relayReply = (gid, msg) => new Promise((resolve, reject) => {
      const w = new WebSocket(`ws://localhost:${port}/ws?room=T1&game=${gid}`, { headers: { origin: "null" } });
      w.on("message", (raw) => { const m = JSON.parse(raw); if (m.t === "welcome") w.send(JSON.stringify(msg)); else if (m.t === "error" || m.t === "chat" || m.t === "state") { w.close(); resolve(m); } });
      w.on("error", reject); setTimeout(() => { w.close(); resolve(null); }, 3000);
    });
    // Singleplayer-Spiel (kein Multiplayer im Code) bekommt gar keinen Raum
    const closeCode = await new Promise((resolve) => { const w = new WebSocket(`ws://localhost:${port}/ws?room=T1&game=${plain.id}`, { headers: { origin: "null" } }); w.on("close", resolve); });
    assert.equal(closeCode, 4014, "Singleplayer: kein Raum");
    // Multiplayer-Spiel ohne Chat/Zustand im Code: Raum ja, Chat und Zustand nicht
    const joinOnly = await (await fetch(B + "/api/games?title=JoinOnly", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: "<!doctype html><title>JoinOnly</title><script>Multiplayer.join()</script>" })).json();
    assert.deepEqual(await relayReply(joinOnly.id, { t: "chat", text: "hi" }), { t: "error", code: "not_used", block: "chat" });
    assert.equal((await relayReply(joinOnly.id, { t: "state", d: { a: 1 } })).code, "not_used");
    const owned = await (await fetch(`${B}/api/games/${game.id}/leaderboards`, { headers: H })).json();
    assert.equal(owned.leaderboards[0].board, "main"); assert.ok(owned.leaderboards[0].entries.length >= 1);
    const other = await (async () => {
      const { devLink: l } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "fremd@example.com" }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(l).searchParams.get("token") }) });
      return v.headers.get("set-cookie").split(";")[0];
    })();
    assert.equal((await fetch(`${B}/api/games/${game.id}/leaderboards/main`, { method: "DELETE", headers: { cookie: other, "x-requested-with": "app" } })).status, 404, "fremde Spiele nicht");
    // Ohne Spiel-Token (z. B. per Skript) wird nichts gespeichert; einzelne Einträge löschen
    assert.equal((await fetch(`${B}/g/${game.id}/_lbrun`)).status, 405, "Token nur per POST");
    assert.equal((await fetch(`${B}/g/${plain.id}/_lbrun`, { method: "POST" })).status, 403, "kein Token für Spiele ohne Bestenliste");
    const leaKey = owned.leaderboards[0].entries.find((e) => e.name === "Lea").key;
    assert.equal((await fetch(`${B}/api/games/${game.id}/leaderboards/main/entries/${encodeURIComponent(leaKey)}`, { method: "DELETE", headers: { cookie: other, "x-requested-with": "app" } })).status, 404, "fremde Einträge nicht");
    assert.equal((await fetch(`${B}/api/games/${game.id}/leaderboards/main/entries/${encodeURIComponent(leaKey)}`, { method: "DELETE", headers: H })).status, 200);
    assert.ok(!(await (await fetch(LB)).json()).entries.some((e) => e.name === "Lea"), "Eintrag gelöscht");
    assert.equal((await fetch(`${B}/api/games/${game.id}/leaderboards/main/entries/${encodeURIComponent(leaKey)}`, { method: "DELETE", headers: H })).status, 404);
    assert.equal((await fetch(`${B}/api/games/${game.id}/leaderboards/main`, { method: "DELETE", headers: H })).status, 200);
    assert.equal((await (await fetch(LB)).json()).entries.length, 0);
    ok("Dashboard-API: Besitzer sieht und setzt zurück, Fremde nicht");
    ok("Nur genutzte Bausteine: erkannt beim Upload, Einstellungen und Bestenliste/Chat/Zustand nur dafür");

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
      const again = await Multiplayer.leaderboard("main").submit(8, { name: "Mo" }); // neues Objekt pro Eintrag: dasselbe Spiel-Token läuft weiter
      return { a, again, hasRun: typeof window.MULTIPLAYER_RUN === "string", top: await lb.top(5) };
    });
    assert.equal(sub.a.rank, 1); assert.deepEqual(sub.top.entries.map(e => e.name), ["Ida", "Mo"]); assert.ok(sub.hasRun, "Token beim Laden eingesetzt");
    assert.equal(sub.again.best, 8); assert.ok(!("next" in sub.a), "Token bleibt im SDK");
    await page.evaluate(() => Multiplayer.leaderboardBox("main"));
    await page.waitForFunction(() => /Ida/.test(document.getElementById("__mp_lb").shadowRoot.textContent));
    await page.screenshot({ path: path.join(os.tmpdir(), "leaderboard.png") });
    assert.deepEqual(errors, []);
    ok("SDK: eintragen und lesen aus der Sandbox, fertige Anzeige");

    // Punkte-Regeln: Server zählt die Punkte aus Ereignissen; der Wert aus dem Browser zählt nicht
    {
      const { sanitizeRules, createScorer } = require("../lib/scoring");
      assert.equal(sanitizeRules({ events: [] }), null);
      assert.deepEqual(sanitizeRules({ events: [{ name: "star", points: 10, perSecond: 2, perRound: 5.7 }, { name: "star", points: 1 }, { name: "bad name", points: 1 }, { name: "x", points: "1" }] }),
        { board: "main", events: [{ name: "star", points: 10, perSecond: 2, perRound: 5 }] }, "doppelt, ungültige Namen und Punkte raus");
      const sc = createScorer({ board: "main", events: [{ name: "star", points: 10, perSecond: 2, perRound: 5 }, { name: "hit", points: -3 }] });
      const st = sc.start(0);
      assert.deepEqual(sc.event(st, "star", 10, 1000), { accepted: 4, ignored: 6 }, "nach 1 s: 2/s + 1 s Puffer = 4");
      assert.deepEqual(sc.event(st, "star", 10, 60000), { accepted: 1, ignored: 9 }, "höchstens 5 pro Runde");
      sc.event(st, "hit", 2, 60000);
      assert.equal(sc.total(st), 44); assert.equal(sc.event(st, "nope", 1, 60000).unknown, true);

      const H2 = { ...H, "content-type": "application/json" };
      const g4 = await (await fetch(B + "/api/games?title=Counted", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: html })).json();
      const EV = `${B}/g/${g4.id}/_lbev`, LB4 = `${B}/g/${g4.id}/_lb/main`;
      const tok = async () => (await (await fetch(`${B}/g/${g4.id}/_lbrun`, { method: "POST" })).json()).run;
      let t = await tok();
      res = await fetch(EV, { method: "POST", body: JSON.stringify({ run: t, events: { star: 1 } }) });
      assert.equal(res.status, 400, "ohne Regeln keine Ereignisse"); assert.match((await res.json()).error, /no point rules/);
      res = await fetch(`${B}/api/games/${g4.id}`, { method: "PATCH", headers: H2, body: JSON.stringify({ settings: { lbPoints: { events: [{ name: "star", points: 10, perSecond: 3 }, { name: "coin", points: 1, perRound: 2 }] } } }) });
      assert.equal(res.status, 200);
      assert.equal((await fetch(EV, { method: "POST", body: JSON.stringify({ run: "forged.x", events: { star: 1 } }) })).status, 403, "Ereignisse nur mit Spiel-Token");
      const e1 = await (await fetch(EV, { method: "POST", body: JSON.stringify({ run: t, events: { star: 2, coin: 5, ghost: 1 } }) })).json();
      assert.deepEqual(e1, { score: 22, ignored: 4, unknown: ["ghost"] }, "coin höchstens 2, unbekanntes Ereignis nicht gezählt");
      const e2 = await (await fetch(EV, { method: "POST", body: JSON.stringify({ run: t, events: { star: 500 } }) })).json();
      assert.ok(e2.score < 22 + 500 * 10 && e2.ignored > 400, "star höchstens 3 pro Sekunde Spielzeit");
      const counted = e2.score;
      res = await fetch(LB4, { method: "POST", body: JSON.stringify({ name: "Cheaty", score: 1e9, run: t }) });
      const c = await res.json();
      assert.equal(res.status, 200); assert.equal(c.score, counted, "Server-Stand statt Wert aus dem Browser"); assert.equal(c.counted, true);
      assert.equal((await (await fetch(LB4)).json()).entries[0].score, counted);
      assert.equal((await fetch(LB4, { method: "POST", body: JSON.stringify({ name: "Cheaty2", score: 5 }) })).status, 403, "gezählte Liste nur mit Token");
      const n0 = await (await fetch(LB4, { method: "POST", body: JSON.stringify({ name: "Lazy", score: 99, run: c.next }) })).json();
      assert.equal(n0.score, 0, "neue Runde beginnt bei 0");

      // SDK: lb.event + lb.submit({ name })
      await page.goto(g4.url);
      const sdk = await page.evaluate(async () => {
        const lb = Multiplayer.leaderboard("main");
        let seen = null; lb.onPoints((p) => { seen = p; });
        lb.event("star"); lb.event("star"); lb.event("coin", 3);
        const f = await lb.flush();
        lb.event("star");
        const r = await lb.submit({ name: "Pia" });
        return { f, r, seen, after: lb.points };
      });
      assert.equal(sdk.f.score, 22); assert.equal(sdk.r.score, 32, "submit sendet offene Ereignisse vorher"); assert.equal(sdk.after, 0, "nächste Runde ab 0");
      assert.equal(sdk.seen, 0);
      res = await fetch(`${B}/api/games/${g4.id}`, { method: "PATCH", headers: H2, body: JSON.stringify({ settings: { lbPoints: null } }) });
      assert.equal(res.status, 200);
      assert.deepEqual(errors, []);
      ok("Punkte-Regeln: Server zählt Ereignisse (pro Sekunde, pro Runde, unbekannte nicht), Eintrag mit Server-Stand, SDK lb.event/flush/submit");
    }

    // Konfigurator: zählt für Spiel + Lobby, immer sichtbar
    // Bestenliste pro Lobby braucht Räume: Spiel ruft Multiplayer.join() im eigenen Code auf (sonst Singleplayer ohne Raum)
    const htmlMp = html.replace("</script>", "window.joinRoom = (o) => Multiplayer.join(o);</script>");
    const game3 = await (await fetch(B + "/api/games?title=Scope", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: htmlMp })).json();
    assert.equal(game3.type, "multiplayer");
    assert.equal((await fetch(`${B}/api/games/${game3.id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ ui: { leaderboard: { scope: "both", show: "always" } } }) })).status, 200);
    const pa = await browser.newPage(), pb = await browser.newPage();
    for (const p of [pa, pb]) p.on("pageerror", (e) => errors.push(e.message));
    await pa.goto(game3.url); await pb.goto(game3.url);
    const codeA = await pa.evaluate(async () => { const r = await Multiplayer.join(); await Multiplayer.leaderboard("main").submit(50, { name: "Ana" }); return r.code; });
    const codeB = await pb.evaluate(async () => { const r = await Multiplayer.join({ newRoom: true }); await Multiplayer.leaderboard("main").submit(30, { name: "Ben" }); return r.code; });
    assert.notEqual(codeA, codeB);
    const shadow = (p) => p.evaluate(() => { const h = document.getElementById("__mp_lb_main"); return h ? h.shadowRoot.querySelector(".box").textContent : ""; });
    await pb.waitForFunction(() => { const h = document.getElementById("__mp_lb_main"); return h && /This lobby/.test(h.shadowRoot.textContent) && /Ben/.test(h.shadowRoot.textContent); });
    let t = await shadow(pb);
    assert.ok(!/Ana/.test(t) && !/Close|✕/.test(t), "Reiter \"This lobby\" zeigt nur die eigene Lobby, ohne Schließen-Knopf");
    await pb.evaluate(() => [...document.getElementById("__mp_lb_main").shadowRoot.querySelectorAll("[role=tab]")].find(b => /All time/.test(b.textContent)).click());
    await pb.waitForFunction(() => /Ana/.test(document.getElementById("__mp_lb_main").shadowRoot.textContent));
    assert.ok(/Ben/.test(await shadow(pb)), "All time enthält beide Lobbys");
    await pb.evaluate(() => Multiplayer.leaderboardBox("main"));
    assert.equal(await pb.evaluate(() => document.querySelectorAll("[id^=__mp_lb]").length), 1, "kein zweites Fenster, nur neu laden");
    assert.equal((await (await fetch(`${B}/g/${game3.id}/_lb/main?room=${codeB}`)).json()).entries.length, 1);
    await pb.goto("about:blank"); // Tab verlassen = sofort raus
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await (await fetch(`${B}/g/${game3.id}/_lb/main?room=${codeB}`)).json()).entries.length, 0, "Lobby zu: Liste verfällt");
    assert.equal((await fetch(`${B}/g/${game3.id}/_lb/main?room=${codeB}`, { method: "POST", body: JSON.stringify(await withRun(`${B}/g/${game3.id}/_lb/main?room=${codeB}`, { name: "Z", score: 1 })) })).status, 404);
    assert.equal((await (await fetch(`${B}/g/${game3.id}/_lb/main`)).json()).entries.length, 2, "dauerhafte Liste bleibt");
    assert.deepEqual(errors, []);
    ok("Konfigurator: Bestenliste pro Lobby + dauerhaft (Reiter), immer sichtbar, verfällt mit der Lobby");

    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
