// Discover: sortieren (Popular / Playing now / New), nach Tag und Spieltyp filtern, suchen, mehr laden.
// Start: node test/discover.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };
const MP = (t) => `<!doctype html><title>${t}</title><body><script>Multiplayer.join().then(r => Multiplayer.lobby(r));</script></body>`;
const SP = (t) => `<!doctype html><title>${t}</title><body><h1>${t}</h1></body>`;

async function startServer(dataDir) {
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

(async () => {
  let srv, browser;
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "discover-"));
    const s = createStore(dataDir);
    const t = Date.now() - 2 * 86400000;
    s.createUser({ id: "u_p", email: "pia@example.com", role: "user", plan: "pro", handle: "pia", createdAt: t });
    s.createUser({ id: "u_o", email: "otto@example.com", role: "user", plan: "pro", handle: "otto", createdAt: t });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const pia = await login("pia@example.com"), otto = await login("otto@example.com");
    const up = async (h, title, html, tags) => {
      const r = await fetch(B + `/api/games?visibility=public&title=${encodeURIComponent(title)}`, { method: "POST", headers: { ...h, "content-type": "text/html" }, body: html });
      assert.equal(r.status, 201); const g = await r.json();
      if (tags) assert.equal((await fetch(B + `/api/games/${g.id}`, { method: "PATCH", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify({ tags }) })).status, 200);
      return g;
    };
    const quiz = await up(pia, "Quiz Night", MP("Quiz Night"), ["quiz", "party"]);
    const draw = await up(pia, "Doodle Duel", MP("Doodle Duel"), ["drawing", "party"]);
    const solo = await up(otto, "Solo Puzzle", SP("Solo Puzzle"), ["puzzle"]);
    for (let i = 0; i < 50; i++) await up(otto, "Filler " + i, SP("Filler " + i));
    // Likes machen "Doodle Duel" beliebt
    for (const h of [pia, otto]) assert.equal((await fetch(B + `/api/page/game/${draw.id}/like`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify({ on: true }) })).status, 200);
    // Ein Like für "Solo Puzzle": sein Tag soll vor dem gleich häufigen "quiz" stehen
    assert.equal((await fetch(B + `/api/page/game/${solo.id}/like`, { method: "POST", headers: { ...pia, "content-type": "application/json" }, body: JSON.stringify({ on: true }) })).status, 200);
    const get = async (q) => (await fetch(B + "/api/discover" + q)).json();

    let d = await get("");
    assert.equal(d.games.length, 53, "ohne Parameter wie bisher (bis 100)");
    d = await get("?sort=popular");
    assert.equal(d.games[0].id, draw.id, "Likes zuerst");
    assert.equal(d.games.length, 48); assert.ok(d.more);
    const rest = await get("?sort=popular&offset=48");
    assert.equal(rest.games.length, 5); assert.ok(!rest.more);
    assert.equal(new Set([...d.games, ...rest.games].map(g => g.id)).size, 53, "keine Doppelten beim Nachladen");
    d = await get("?sort=new");
    assert.equal(d.games[0].title, "Filler 49");
    d = await get("?tag=party");
    assert.deepEqual(d.games.map(g => g.id).sort(), [quiz.id, draw.id].sort());
    assert.deepEqual(d.tags.slice(0, 1), [{ tag: "party", games: 2 }], "beliebteste Tags zuerst");
    assert.deepEqual(d.tags.map(t => t.tag), ["party", "drawing", "puzzle", "quiz"], "gespielte/gelikte Tags vor gleich häufigen");
    assert.ok(d.tags.length <= 10);
    d = await get("?type=singleplayer&q=puzzle");
    assert.deepEqual(d.games.map(g => g.id), [solo.id]);
    d = await get("?q=doodle");
    assert.deepEqual(d.games.map(g => g.id), [draw.id]);
    d = await get("?q=" + encodeURIComponent("#party"));
    assert.deepEqual(d.games.map(g => g.id).sort(), [quiz.id, draw.id].sort(), "#tag in der Suche = Tag-Filter");
    d = await get("?q=drawing");
    assert.deepEqual(d.games.map(g => g.id), [draw.id], "Suche findet Tags");
    ok("API: popular/new, Tag, Typ, Suche (auch #tag), Seiten zu 48");

    // Vorschau beim Teilen: Titel und og:-Angaben stehen schon im HTML der Spielseite
    const html = await (await fetch(quiz.page)).text();
    assert.ok(html.includes('<meta property="og:title" content="Quiz Night">'), "og:title");
    assert.ok(html.includes("<title>Quiz Night – "), "Seitentitel");
    assert.ok(/og:description" content="A multiplayer game made in chat/.test(html));
    assert.ok((await (await fetch(B + "/")).text()).includes('property="og:title"'), "Startseite");
    ok("Spielseite und Startseite: Vorschau-Angaben (og:) für Links in Chats");

    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const page = await (await browser.newContext()).newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(B + "/discover");
    await page.waitForSelector("#grid .gcard");
    assert.match(await page.textContent("#grid .gcard h2"), /Doodle Duel/);
    assert.ok(await page.isVisible("#more"));
    await page.click("#more");
    await page.waitForFunction(() => document.querySelectorAll("#grid .gcard").length === 53);
    assert.ok(await page.isHidden("#more"));
    await page.click('#chips button:has-text("#party")');
    await page.waitForFunction(() => document.querySelectorAll("#grid .gcard").length === 2);
    assert.match(page.url(), /tag=party/);
    await page.click('.tabs button[data-sort="new"]');
    await page.waitForFunction(() => (document.querySelector("#grid .gcard h2") || {}).textContent === "Doodle Duel");
    await page.click('#chips button:has-text("#party")');
    await page.fill("#q", "nothing-like-this");
    await page.waitForSelector("#grid .empty-state");
    assert.match(await page.textContent("#grid .empty-state"), /No games match/);
    await page.goto(B + "/discover?type=singleplayer&q=solo");
    await page.waitForSelector("#grid .gcard");
    assert.equal(await page.$$eval("#grid .gcard", (x) => x.length), 1);
    assert.equal(await page.inputValue("#type"), "singleplayer");
    // Tag-Suche: "#tag" eintippen + Enter setzt den Tag-Chip; Tag auf der Karte filtert; Clear filters setzt zurück
    await page.goto(B + "/discover");
    await page.waitForSelector("#grid .gcard");
    await page.fill("#q", "#quiz"); await page.press("#q", "Enter");
    await page.waitForFunction(() => document.querySelectorAll("#grid .gcard").length === 1);
    assert.match(page.url(), /tag=quiz/); assert.equal(await page.inputValue("#q"), "");
    assert.ok(await page.isVisible('#chips .chip[aria-pressed="true"]:has-text("#quiz")'));
    await page.click("#result button:has-text('Clear filters')");
    await page.waitForFunction(() => document.querySelectorAll("#grid .gcard").length >= 48);
    await page.click('#grid .gcard .gtag[data-tag="drawing"]');
    await page.waitForFunction(() => document.querySelectorAll("#grid .gcard").length === 1);
    assert.match(page.url(), /\/discover\?.*tag=drawing/);
    assert.match(await page.textContent("#result"), /1 game tagged #drawing/);
    await page.goto(B + "/discover?q=%23party");
    await page.waitForFunction(() => document.querySelectorAll("#grid .gcard").length === 2);
    // Gleiche Höhe für Reiter, Auswahl und Suche
    const hs = await page.$$eval(".toolbar .segmented, .toolbar select, .toolbar input", (x) => x.map(e => Math.round(e.getBoundingClientRect().height)));
    assert.equal(new Set(hs).size, 1, "gleich hoch: " + hs);
    assert.deepEqual(errors, []);
    ok("Seite: Tabs, Tag-Chips, Suche inkl. #tag, Karten-Tags, Clear filters, Zustand in der Adresse");

    console.log("\nAlle Discover-Tests bestanden.");
  } catch (e) {
    console.error("✗", e && e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
