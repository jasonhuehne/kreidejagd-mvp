// Mehrspieler-Test vor dem Teilen (Jasons KI-Test 2026-12-14):
// 1. MCP-Werkzeug test_game liefert Testlink, Fehlerprotokoll und Code-Prüfung (unbekannte SDK-Aufrufe).
// 2. Die Testansicht öffnet das Spiel mehrmals, alle Rahmen landen im selben Test-Raum (eigene Grenze, nicht die Lobbys des Plans).
// 3. JavaScript-Fehler der Spieler erscheinen unter dem Spieler, im Fehlerprotokoll (Edit-Seite, API) und in test_game.
// 4. Ohne gültige Marke gibt es keine Testansicht; Bestenlisten-Einträge aus Testläufen werden nicht gespeichert.
// Start: node test/testlauf.js
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");

const PORT = require("./port")();
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const textOf = (r) => r.content.map((c) => c.text).join("\n");

const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: u.searchParams.get("token"), next: u.searchParams.get("next") }) }); };
async function signUp(email) {
  const { devLink } = await (await fetch(BASE + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
  const r = await redeem(devLink);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const { apiKey } = await (await fetch(BASE + "/api/key", { method: "POST", headers: { cookie, "x-requested-with": "app" } })).json();
  return { cookie, apiKey };
}

const GAME = `<!doctype html><html><head><title>Test Run Game</title></head><body><p id="n">0</p><p id="me"></p>
<script>
Multiplayer.join().then((room) => {
  const upd = () => { document.getElementById("n").textContent = String(room.players().length); };
  room.onPeers(upd); upd();
  document.getElementById("me").textContent = room.me.name + "|" + room.id;
  Multiplayer.leaderboard("main").submit(5).then((r) => { document.body.dataset.lb = JSON.stringify(r); });
  if (room.me.name === "Tester 2") setTimeout(() => { throw new Error("boom from tester 2"); }, 300);
});
function typo(room) { room.sendd("x"); }
</script></body></html>`;

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "testlauf-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  try {
    const owner = await signUp("tester@example.com");
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { requestInit: { headers: { authorization: "Bearer " + owner.apiKey } } }));
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(tools.includes("test_game"), "test_game fehlt");
    const pub = await client.callTool({ name: "publish_game", arguments: { html: GAME } });
    const id = pub.structuredContent.id;

    // 1. test_game: Link, noch keine Fehler, Code-Prüfung findet room.sendd
    let r = await client.callTool({ name: "test_game", arguments: { game_id: id, players: 3 } });
    let t = textOf(r);
    assert.ok(r.structuredContent.testLink.includes(`/test/${id}?players=3&t=`), t);
    assert.match(t, /No JavaScript errors reported/);
    assert.match(t, /room\.sendd isn't part of the room API/);
    ok("test_game liefert Testlink, leeres Fehlerprotokoll und findet room.sendd");

    // 2. Ohne Marke und ohne Anmeldung: kein Zugang; falsche Marke auch nicht
    assert.strictEqual((await fetch(`${BASE}/api/test/${id}?players=2`)).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/test/${id}?players=2&t=abc.def`)).status, 403);
    const other = await signUp("other@example.com");
    assert.strictEqual((await fetch(`${BASE}/api/test/${id}`, { headers: { cookie: other.cookie } })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/test/${id}`, { headers: { cookie: owner.cookie } })).status, 200);
    ok("Testansicht nur für Ersteller oder mit gültigem Testlink");

    // Eine echte Lobby läuft schon (Standard-Lobby MAIN): der Test-Raum ist ein eigener Raum
    const real = await browser.newPage();
    await real.goto(`${BASE}/g/${id}/`);
    await real.waitForFunction(() => document.getElementById("me").textContent.includes("|"));

    // 3. Testansicht: drei Rahmen im selben Test-Raum, Fehler von Tester 2 erscheint unter ihm
    const page = await browser.newPage();
    const errs = []; page.on("pageerror", (e) => errs.push(e.message));
    await page.goto(r.structuredContent.testLink);
    await page.waitForFunction(() => document.querySelectorAll(".pl iframe").length === 3);
    const frames = () => page.frames().filter((f) => f.url().includes("hjtest="));
    for (let i = 0; i < 50 && frames().length < 3; i++) await page.waitForTimeout(100);
    for (const f of frames()) await f.waitForFunction(() => document.getElementById("n").textContent === "3", null, { timeout: 15000 });
    const codes = new Set();
    for (const f of frames()) codes.add((await f.textContent("#me")).split("|")[1]);
    assert.strictEqual(codes.size, 1, "alle im selben Raum");
    assert.match([...codes][0], /^T[A-Z0-9]{6}$/);
    assert.strictEqual(await real.textContent("#n"), "1", "echte Lobby bleibt getrennt");
    ok("Drei Tester im selben Test-Raum, getrennt von der echten Lobby");

    await page.waitForFunction(() => /boom from tester 2/.test(document.querySelectorAll(".pl .errs")[1].textContent), null, { timeout: 10000 });
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll(".pl .errs")[0].textContent), "");
    assert.match(await page.textContent("#status"), /1 error/);
    ok("Fehler erscheint unter dem richtigen Spieler");

    // Bestenliste: Testlauf speichert nichts
    const lbData = await frames()[0].evaluate(() => document.body.dataset.lb);
    assert.match(lbData, /"test":true/);
    const boards = await (await fetch(`${BASE}/api/games/${id}/leaderboards`, { headers: { cookie: owner.cookie, "x-requested-with": "app" } })).json();
    const entries = (boards.leaderboards || []).reduce((n, b) => n + (b.count || (b.entries || []).length || 0), 0);
    const realLb = await real.evaluate(() => document.body.dataset.lb);
    assert.ok(!/"test":true/.test(realLb), "echte Lobby speichert");
    assert.ok(entries <= 1, "nur der echte Eintrag: " + JSON.stringify(boards));
    ok("Bestenlisten-Einträge aus Testläufen werden nicht gespeichert");

    // Spieler hinzufügen: Tester 4 im selben Raum
    await page.click("#add");
    await page.waitForFunction(() => document.querySelectorAll(".pl iframe").length === 4);
    for (let i = 0; i < 50 && frames().length < 4; i++) await page.waitForTimeout(100);
    for (const f of frames()) await f.waitForFunction(() => document.getElementById("n").textContent === "4", null, { timeout: 15000 });
    ok("„Add a player“ kommt in denselben Test-Raum");

    // 4. Fehlerprotokoll: API (Ersteller), test_game, Edit-Seite
    let list = [];
    for (let i = 0; i < 30 && !list.length; i++) {
      list = (await (await fetch(`${BASE}/api/games/${id}/errors`, { headers: { cookie: owner.cookie, "x-requested-with": "app" } })).json()).errors;
      if (!list.length) await new Promise((res) => setTimeout(res, 100));
    }
    assert.strictEqual(list.length, 1, JSON.stringify(list));
    assert.strictEqual(list[0].message, "Uncaught Error: boom from tester 2");
    assert.strictEqual(list[0].source, "index.html");
    assert.strictEqual(list[0].test, list[0].count);
    assert.strictEqual((await fetch(`${BASE}/api/games/${id}/errors`, { headers: { cookie: other.cookie, "x-requested-with": "app" } })).status, 404);
    r = await client.callTool({ name: "test_game", arguments: { game_id: id } });
    assert.match(textOf(r), /boom from tester 2 \(index\.html:\d+:\d+\) 1x, 1x in test runs/);
    ok("Fehlerprotokoll: nur für den Ersteller, auch in test_game");

    // Gefälschte Meldungen werden begrenzt und gekürzt; unbekanntes Spiel ignoriert
    const res = await fetch(`${BASE}/g/${id}/_err`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ message: "x".repeat(1000), source: `${BASE}/g/${id}/js/a.js?k=1`, line: 3 }) });
    assert.strictEqual(res.status, 204);
    assert.strictEqual((await fetch(`${BASE}/g/nope1234/_err`, { method: "POST", body: "{}" })).status, 204);
    list = (await (await fetch(`${BASE}/api/games/${id}/errors`, { headers: { cookie: owner.cookie, "x-requested-with": "app" } })).json()).errors;
    const long = list.find((e) => e.source === "js/a.js");
    assert.ok(long && long.message.length === 300 && long.live === 1, JSON.stringify(list));
    ok("Fehlermeldungen werden gekürzt, Pfad ohne Adresse und Query");

    const edit = await browser.newPage();
    await edit.context().addCookies([{ name: owner.cookie.split("=")[0], value: owner.cookie.split("=").slice(1).join("="), url: BASE }]);
    await edit.goto(`${BASE}/games/${id}/edit#errors`);
    await edit.waitForSelector("#errors .err-item");
    assert.strictEqual(await edit.locator("#errors .err-item").count(), 2);
    assert.match(await edit.getAttribute("#testRun", "href"), new RegExp(`/test/${id}\\?players=3`));
    await edit.click("#errors button:has-text('Clear list')");
    await edit.waitForSelector("#noErrors");
    ok("Edit-Seite zeigt Fehler und „Test with 3 players“, Liste lässt sich leeren");
    // 5. Guide mit den Grenzen des Kontos, Typen-Datei, Funktionsliste per <meta>, Hinweise beim Hochladen
    const freeGuide = textOf(await client.callTool({ name: "get_game_guide", arguments: {} }));
    assert.match(freeGuide, /limits of the signed-in user's account/);
    assert.match(freeGuide, /2 to 8 players per lobby/);
    assert.match(freeGuide, /multiplayer\.d\.ts/);
    assert.ok(!/\{\{/.test(freeGuide), "keine Platzhalter übrig");
    const adm = { cookie: owner.cookie, "content-type": "application/json", "x-requested-with": "app" };
    const otherId = (await (await fetch(BASE + "/api/admin/users", { headers: adm })).json()).users.find((u) => u.email === "other@example.com").id;
    assert.strictEqual((await fetch(`${BASE}/api/admin/users/${otherId}`, { method: "POST", headers: adm, body: JSON.stringify({ action: "plan", plan: "pro" }) })).status, 200);
    const proKey = (await (await fetch(BASE + "/api/key", { method: "POST", headers: { cookie: other.cookie, "x-requested-with": "app" } })).json()).apiKey;
    const pc = new Client({ name: "test-pro", version: "1.0.0" });
    await pc.connect(new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { requestInit: { headers: { authorization: "Bearer " + proKey } } }));
    const proGuide = textOf(await pc.callTool({ name: "get_game_guide", arguments: {} }));
    assert.match(proGuide, /2 to 32 players per lobby/);
    assert.ok(!/more on Pro/.test(proGuide), "Pro-Konto: kein Upgrade-Hinweis");
    if (process.env.BETA_MODE === "0") assert.ok(/more on Pro/.test(freeGuide) && !/more on Pro/.test(proGuide), "ohne Beta: Upgrade-Hinweis nur für Free");
    else assert.ok(!/\bPro\b/.test(freeGuide) && !/\bPro\b/.test(proGuide), "Beta: Pro wird im Guide nie erwähnt");
    const proTools = (await pc.listTools()).tools;
    assert.match(proTools.find((t) => t.name === "publish_game").description, /Limits of this account: multiplayer games 100 MB|Limits of this account/);
    await pc.close();
    // /guide.md ohne Konto bleibt allgemein
    const pubGuide = await (await fetch(BASE + "/guide.md")).text();
    assert.ok(!/signed-in user's account/.test(pubGuide));
    const dts = await fetch(BASE + "/multiplayer.d.ts");
    assert.strictEqual(dts.status, 200);
    assert.match(dts.headers.get("content-type"), /text\/plain/);
    assert.match(await dts.text(), /players\(\): Peer\[\];/);
    const declared = await client.callTool({ name: "publish_game", arguments: { html: `<!doctype html><html><head><title>Declared</title><meta name="multiplayer-uses" content="leaderboard, votes"></head><body><script>Multiplayer["jo" + "in"]().then((room) => room.sendd && 0);</script></body></html>` } });
    const dt = textOf(declared);
    assert.match(dt, /Features found in the code: leaderboard, submit/);
    assert.match(dt, /Code check: .*room\.sendd/s);
    assert.match(dt, /calls Multiplayer indirectly/);
    ok("Guide mit Konto-Grenzen (Free 8, Pro 32), multiplayer.d.ts, <meta multiplayer-uses>, Code-Hinweise beim Hochladen");

    assert.deepStrictEqual(errs.filter((m) => !/boom from tester 2/.test(m)), []);
  } finally {
    await browser.close();
    srv.kill();
  }
  console.log("Alle Testlauf-Tests bestanden.");
})().catch((e) => { console.error(e); process.exit(1); });
