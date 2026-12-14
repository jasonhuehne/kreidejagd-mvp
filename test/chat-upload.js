// Ende-zu-Ende-Test für den Upload aus dem Chat:
// 1. Ein MCP-Client (so wie Claude, ChatGPT oder Claude Code) meldet sich mit dem API-Schlüssel an,
//    holt die Bauanleitung, veröffentlicht ein Spiel, listet und aktualisiert es.
// 2. Das nach der Anleitung gebaute Beispielspiel "Rechenduell" läuft mit drei Spielern,
//    auch wenn der Host mitten im Spiel geht.
// 3. Die Einfüge-Seite /new (Weg ohne Connector) inklusive Login-Umweg.
// Start: node test/chat-upload.js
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
const QUIZ = fs.readFileSync(path.join(__dirname, "fixtures", "rechenduell.html"), "utf8");
const ARTIFACT = fs.readFileSync(path.join(__dirname, "fixtures", "example-game-artifact.html"), "utf8");
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;
const ok = (m) => console.log("✓", m);
const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });

// Account per Login-Link anlegen, Cookie und API-Schlüssel holen (ohne Browser)
// Login-Link einlösen wie die Bestätigungsseite (/auth/verify zeigt nur einen Knopf, erst der POST meldet an)
const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: u.searchParams.get("token"), next: u.searchParams.get("next") }) }); };
async function signUp(email) {
  const { devLink } = await (await fetch(BASE + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
  const r = await redeem(devLink);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const { apiKey } = await (await fetch(BASE + "/api/key", { method: "POST", headers: { cookie, "x-requested-with": "app" } })).json();
  return { cookie, apiKey };
}

async function mcpClient(apiKey) {
  const client = new Client({ name: "test-chat", version: "1.0.0" });
  const headers = apiKey ? { authorization: "Bearer " + apiKey } : {};
  await client.connect(new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { requestInit: { headers } }));
  return client;
}
const textOf = (r) => r.content.map(c => c.text).join("\n");

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-upload-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    // ---------- 1. MCP ----------
    await assert.rejects(mcpClient(null), /401|Not signed in/);
    await assert.rejects(mcpClient("sk_falsch"), /401|Not signed in/);
    ok("MCP ohne oder mit falschem Schlüssel abgelehnt");

    const jason = await signUp("jason@example.com");
    const client = await mcpClient(jason.apiKey);
    assert.match(client.getInstructions() || "", /get_game_guide/);
    const tools = (await client.listTools()).tools.map(t => t.name).sort();
    assert.deepEqual(tools, ["get_game_guide", "list_my_games", "publish_game", "read_game_file", "test_game", "update_game"]);
    ok("MCP verbunden, Werkzeuge: " + tools.join(", "));

    const guide = textOf(await client.callTool({ name: "get_game_guide", arguments: {} }));
    assert.match(guide, /room\.presence/);
    assert.match(guide, new RegExp(BASE.replace(/[/.]/g, "\\$&") + "/login"));
    assert.ok(!guide.includes("{{"), "Platzhalter in der Anleitung");
    ok(`Bauanleitung abgerufen (${guide.length} Zeichen)`);

    // KIs packen HTML gern in einen Codeblock: das muss trotzdem gehen
    const pub = await client.callTool({ name: "publish_game", arguments: { html: "```html\n" + QUIZ + "\n```", visibility: "unlisted" } });
    assert.ok(!pub.isError, textOf(pub));
    const game = pub.structuredContent;
    assert.equal(game.title, "Rechenduell");
    assert.equal(game.visibility, "unlisted");
    assert.match(textOf(pub), new RegExp(game.url.replace(/[/.]/g, "\\$&")));
    const served = await (await fetch(game.url)).text();
    assert.ok(served.startsWith("<!DOCTYPE html>") || served.includes("<title>Rechenduell</title>"));
    assert.ok(!served.includes("```"), "Codeblock-Zeichen wurden nicht entfernt");
    ok("publish_game: " + game.url);

    const art = await client.callTool({ name: "publish_game", arguments: { html: ARTIFACT, title: "Example Game aus dem Chat", description: "Catch stars with friends.", tags: ["Party", "#stars"] } });
    assert.equal(art.structuredContent.visibility, "unlisted", "neue Spiele standardmäßig nur per Link (Jasons KI-Test 2026-12-14)");
    assert.deepEqual(art.structuredContent.tags, ["party", "stars"], "Tags von der KI");
    const tagged = await client.callTool({ name: "update_game", arguments: { game_id: art.structuredContent.id, tags: ["arcade"] } });
    assert.deepEqual(tagged.structuredContent.tags, ["arcade"]);
    assert.ok((await client.callTool({ name: "publish_game", arguments: { html: ARTIFACT, tags: ["x!"] } })).isError, "ungültige Tags abgelehnt");
    const list = await client.callTool({ name: "list_my_games", arguments: {} });
    assert.equal(list.structuredContent.games.length, 2);
    ok("list_my_games: 2 Spiele");

    // Game settings per Satz im Chat: nur genannte Werte ändern sich, ohne neuen Upload
    const set1 = await client.callTool({ name: "update_game", arguments: { game_id: art.structuredContent.id, settings: { players: { min: 2, max: 6 }, chat: "off" } } });
    assert.ok(!set1.isError, textOf(set1));
    assert.match(textOf(set1), /2-6 players/);
    const set2 = await client.callTool({ name: "update_game", arguments: { game_id: art.structuredContent.id, settings: { kidSafe: true } } });
    assert.match(textOf(set2), /2-6 players.*chat: off \(kid-safe\)/);
    const viewed = await (await fetch(BASE + "/api/games/" + art.structuredContent.id, { headers: { cookie: jason.cookie, "x-requested-with": "app" } })).json();
    assert.deepEqual(viewed.settings.saved.sort(), ["chat", "kidSafe", "players"]);
    const reset = await client.callTool({ name: "update_game", arguments: { game_id: art.structuredContent.id, settings: null } });
    assert.ok(!reset.isError, textOf(reset));
    assert.deepEqual((await (await fetch(BASE + "/api/games/" + art.structuredContent.id, { headers: { cookie: jason.cookie, "x-requested-with": "app" } })).json()).settings.saved, []);
    assert.ok((await client.callTool({ name: "update_game", arguments: { game_id: art.structuredContent.id, settings: { join: "teleport" } } })).isError, "ungültiger Wert abgelehnt");
    ok("update_game: Game settings per Satz, null setzt zurück");
    // Fest eingebaute Teams: die KI erfährt, dass die Einstellung so nicht greift und wie sie den Code anpasst
    const two = await client.callTool({ name: "publish_game", arguments: { html: "<!doctype html><title>Two teams</title><script>Multiplayer.lobby({}).then((r) => r.makeTeams(['red', 'blue']));</script>", visibility: "unlisted" } });
    const more = await client.callTool({ name: "update_game", arguments: { game_id: two.structuredContent.id, settings: { teamCount: 4 } } });
    assert.match(textOf(more), /4 teams.*NOT IN EFFECT YET: the code always makes 2 teams.*room\.teamNames\(\)/s);
    ok("update_game: fest eingebaute Teams -> Hinweis NOT IN EFFECT mit Weg zum Anpassen");

    const upd = await client.callTool({ name: "update_game", arguments: { game_id: game.id, html: QUIZ.replace("<h1>Rechenduell</h1>", "<h1>Rechenduell 2</h1>"), visibility: "public" } });
    assert.ok(!upd.isError, textOf(upd));
    assert.equal(upd.structuredContent.url, game.url);
    assert.ok((await (await fetch(game.url)).text()).includes("Rechenduell 2"));
    const bad = await client.callTool({ name: "publish_game", arguments: { html: "hallo welt" } });
    assert.ok(bad.isError && /HTML/.test(textOf(bad)));
    ok("update_game: neue Version unter gleichem Link, kaputtes HTML abgelehnt");

    // Suchen und Ersetzen statt ganzer Datei (Jasons KI-Test 2026-12-14), Datei lesen
    const vBefore = (await client.callTool({ name: "list_my_games", arguments: {} })).structuredContent.games.find((g) => g.id === game.id);
    let ed = await client.callTool({ name: "update_game", arguments: { game_id: game.id, edits: [{ find: "<h1>Rechenduell 2</h1>", replace: "<h1>Rechenduell 3</h1>" }] } });
    assert.ok(!ed.isError, textOf(ed));
    assert.ok((await (await fetch(game.url)).text()).includes("Rechenduell 3"));
    ed = await client.callTool({ name: "update_game", arguments: { game_id: game.id, edits: [{ find: "Rechenduell 3", replace: "X" }, { find: "gibt es nicht", replace: "Y" }] } });
    assert.ok(ed.isError && /Edit 2: .*was not found in index\.html.*Nothing was changed/s.test(textOf(ed)), textOf(ed));
    assert.ok((await (await fetch(game.url)).text()).includes("Rechenduell 3"), "alles oder nichts");
    ed = await client.callTool({ name: "update_game", arguments: { game_id: game.id, edits: [{ find: "</div>", replace: "</div>" }] } });
    assert.ok(ed.isError && /appears \d+ times/.test(textOf(ed)), textOf(ed));
    ed = await client.callTool({ name: "update_game", arguments: { game_id: game.id, edits: [{ find: "<h1>Rechenduell   3</h1>".replace("   ", " \n "), replace: "" }] } });
    assert.ok(ed.isError && /spaces and line breaks are ignored/.test(textOf(ed)), textOf(ed));
    let rd = await client.callTool({ name: "read_game_file", arguments: { game_id: game.id } });
    assert.ok(textOf(rd).includes("<h1>Rechenduell 3</h1>"));
    rd = await client.callTool({ name: "read_game_file", arguments: { game_id: game.id, from_line: 1, to_line: 2 } });
    assert.match(textOf(rd), /^1\t.*\n2\t.*\n\(lines 1-2 of \d+/);
    assert.ok((await client.callTool({ name: "read_game_file", arguments: { game_id: game.id, path: "nope.js" } })).isError);
    // Auch über die REST-API (Claude Code mit Schlüssel): { edits } ändert nur diese Stelle
    const restPut = await fetch(`${BASE}/api/games/${game.id}`, { method: "PUT", headers: { authorization: "Bearer " + jason.apiKey, "content-type": "application/json" }, body: JSON.stringify({ edits: [{ find: "Rechenduell 3", replace: "Rechenduell 4" }] }) });
    assert.equal(restPut.status, 200, await restPut.clone().text());
    assert.ok((await (await fetch(game.url)).text()).includes("Rechenduell 4"));
    assert.ok(vBefore);
    ok("update_game edits: Suchen und Ersetzen, alles oder nichts, eindeutig; read_game_file; REST mit { edits }");

    // Fremde Spiele sind tabu
    const eve = await mcpClient((await signUp("eve@example.com")).apiKey);
    const steal = await eve.callTool({ name: "update_game", arguments: { game_id: game.id, title: "gehackt" } });
    assert.ok(steal.isError && /not found/.test(textOf(steal)));
    ok("Fremder Account kann das Spiel nicht ändern");
    // Cookie allein reicht für /mcp nicht (Schutz gegen fremde Webseiten)
    const viaCookie = await fetch(BASE + "/mcp", { method: "POST", headers: { cookie: jason.cookie, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    assert.equal(viaCookie.status, 401);
    ok("/mcp nimmt kein Login-Cookie an");
    // Moderation gilt auch für den Connector: Notschalter pausiert Uploads, gesperrte Accounts kommen nicht rein
    const adm = { cookie: jason.cookie, "content-type": "application/json", "x-requested-with": "app" };
    await fetch(BASE + "/api/admin/killswitch", { method: "POST", headers: adm, body: JSON.stringify({ on: true, message: "Test" }) });
    const paused = await client.callTool({ name: "publish_game", arguments: { html: QUIZ } });
    assert.ok(paused.isError && /paused/.test(textOf(paused)), textOf(paused));
    await fetch(BASE + "/api/admin/killswitch", { method: "POST", headers: adm, body: JSON.stringify({ on: false }) });
    const users = (await (await fetch(BASE + "/api/admin/users", { headers: adm })).json()).users;
    const eveId = users.find(u => u.email === "eve@example.com").id;
    await fetch(BASE + "/api/admin/users/" + eveId, { method: "POST", headers: adm, body: JSON.stringify({ action: "block", note: "Test" }) });
    await assert.rejects(eve.callTool({ name: "list_my_games", arguments: {} }), /403|blocked/);
    ok("Notschalter pausiert publish_game, gesperrter Account wird abgewiesen");
    await client.close(); await eve.close().catch(() => {});

    // ---------- 2. Beispielspiel nach Anleitung: drei Spieler, Host geht ----------
    const guests = await browser.newContext({ viewport: { width: 700, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const pages = [];
    for (let i = 0; i < 3; i++) {
      const p = await guests.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      pages.push(p);
    }
    await pages[0].goto(game.url);
    await pages[0].waitForFunction(() => { const b = document.getElementById("__hostbar"); const k = b && b.shadowRoot.querySelector("button"); return k && !k.hidden; }) // beigetreten (ohne ?room: Standard-Lobby);
    const invite = pages[0].url();
    await pages[1].goto(invite);
    await pages[2].goto(invite);
    for (const p of pages) await p.waitForFunction(() => document.getElementById("status").textContent.startsWith("3 Spieler"), null, { timeout: 5000 });
    ok("Drei Spieler im Rechenduell");

    const hostIdx = await Promise.all(pages.map(p => p.evaluate(() => isHost()))).then(h => h.indexOf(true));
    assert.ok(hostIdx >= 0, "kein Host");
    const answerRight = async (p) => {
      const before = await p.evaluate(() => state().round);
      await p.evaluate(() => { const g = state(); [...document.querySelectorAll("#opts button")].find(b => b.textContent === String(g.right)).click(); });
      await p.waitForFunction((r) => { const g = state(); return g.round > r || g.phase === "over"; }, before, { timeout: 5000 });
    };
    const guest = pages[(hostIdx + 1) % 3];
    const myScore = (p) => p.evaluate(() => state().scores[me.id] || 0);
    await answerRight(guest); await answerRight(guest);
    assert.equal(await myScore(guest), 2);
    ok("Gast holt 2 Punkte, Host wertet aus");

    // Erst wenn ALLE den Stand kennen, darf der Host gehen: Presence wird gedrosselt, sonst übernimmt der
    // neue Host evtl. einen Stand von vor dem letzten Punkt (Rennen im Test, nicht im Spiel)
    const guestId = await guest.evaluate(() => me.id);
    for (const p of pages) await p.waitForFunction((id) => (state().scores[id] || 0) === 2, guestId, { timeout: 5000 });
    await pages[hostIdx].close(); // Host geht
    const rest = pages.filter((_, i) => i !== hostIdx);
    for (const p of rest) await p.waitForFunction(() => document.getElementById("status").textContent.startsWith("2 Spieler"), null, { timeout: 5000 });
    assert.equal(await myScore(guest), 2, "Punkte nach Host-Wechsel verloren");
    for (let i = 0; i < 3; i++) await answerRight(guest);
    for (const p of rest) await p.waitForFunction(() => /gewinnt/.test(document.getElementById("winner").textContent), null, { timeout: 5000 });
    await shot(guest, "chat-upload-rechenduell.png");
    ok("Host geht mitten im Spiel, neuer Host macht weiter, Sieg bei 5");

    // ---------- 3. Einfüge-Seite ohne Connector ----------
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE + "/new");
    await page.fill("#html", "```html\n" + QUIZ + "\n```");
    await page.waitForSelector("#login:not([hidden])");
    await page.click("#login a");
    await page.waitForURL(/\/login\?next=\/new/);
    await page.fill("#email", "neu@example.com");
    await page.click("#send");
    await page.click("#devLink");
    await page.click("#signin");
    await page.waitForURL(/\/new$/);
    assert.ok((await page.inputValue("#html")).includes("Rechenduell"), "eingefügter Code nach Login weg");
    await shot(page, "chat-upload-neu.png");
    await page.click("#go");
    await page.waitForSelector("#done:not([hidden])");
    const pasted = await page.getAttribute("#link", "href");
    assert.match(pasted, /\/g\/[a-z0-9]+\/$/);
    await shot(page, "chat-upload-neu-fertig.png");
    ok("Einfüge-Seite: Login-Umweg behält den Code, Link " + pasted);

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e.message, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await new Promise((r) => { srv.once("exit", r); srv.kill(); }); // erst warten, sonst schreibt der Server noch in den Ordner
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
})();
