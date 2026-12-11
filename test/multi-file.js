// Spiele aus mehreren Dateien: ZIP, Ordner, Dateiliste per API und Connector, Auslieferung mit
// relativen Pfaden in der Sandbox, Limits und Pfad-Tricks, Prüfung über alle Dateien, alte Ein-Datei-Spiele.
// Start: node test/multi-file.js   (SHOTS=1 speichert Screenshots)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const assert = require("assert");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");

const PORT = 8000 + Math.floor(Math.random() * 900);
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;
const ok = (m) => console.log("✓", m);

// ---------- kleines ZIP zum Testen (Deflate, wie Packprogramme) ----------
function makeZip(files, { fakeSize } = {}) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name, "utf8");
    const crc = zlib.crc32(data);
    const usize = fakeSize && fakeSize[name] || data.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, comp); centrals.push(ch, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

// 1×1-PNG (grün)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwAFgwJ/l5i3XQAAAABJRU5ErkJggg==", "base64");

// Ein Testspiel aus mehreren Dateien: HTML, Modul-JS, CSS, JSON (per fetch), Bild, Unterordner
const GAME = {
  "index.html": `<!doctype html><html><head><meta charset="utf-8"><title>Sternenregen</title>
<link rel="stylesheet" href="css/style.css"></head><body>
<h1 id="t">lädt…</h1><img id="star" src="img/star.png" width="40" height="40">
<script type="module" src="js/game.js"></script></body></html>`,
  "css/style.css": "body{background:rgb(10, 20, 30);color:#fff;font-family:sans-serif}",
  "js/game.js": `import { greet } from "./util.js";
const level = await (await fetch("data/level.json")).json();
document.getElementById("t").textContent = greet(level.name);
window.GAME_READY = { level: level.name, sdk: typeof window.Multiplayer };`,
  "js/util.js": "export const greet = (n) => 'Level: ' + n;",
  "data/level.json": JSON.stringify({ name: "Mondkrater" }),
  "img/star.png": PNG,
};

// Login-Link einlösen wie die Bestätigungsseite (/auth/verify zeigt nur einen Knopf, erst der POST meldet an)
const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: u.searchParams.get("token"), next: u.searchParams.get("next") }) }); };
async function signUp(email) {
  const { devLink } = await (await fetch(BASE + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
  const r = await redeem(devLink);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const { apiKey } = await (await fetch(BASE + "/api/key", { method: "POST", headers: { cookie, "x-requested-with": "app" } })).json();
  return { cookie, apiKey };
}
const upload = (key, body, type, method = "POST", p = "/api/games") =>
  fetch(BASE + p, { method, headers: { authorization: "Bearer " + key, "content-type": type }, body });
const asJson = (files) => JSON.stringify({ files: Object.entries(files).map(([p, c]) => Buffer.isBuffer(c)
  ? { path: p, content: c.toString("base64"), encoding: "base64" } : { path: p, content: c }) });

(async () => {
  // Alter Datenstand: ein Ein-Datei-Spiel im früheren Format (games/<id>.html)
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-file-test-"));
  fs.mkdirSync(path.join(dataDir, "games"));
  fs.writeFileSync(path.join(dataDir, "games", "altspiel1.html"), "<!doctype html><title>Altes Spiel</title><p id=x>alt</p>");
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify({ users: {}, games: { altspiel1: { id: "altspiel1", ownerId: "u_x", title: "Altes Spiel", visibility: "public", bytes: 50, views: 0, createdAt: 1, updatedAt: 1, status: "active" } } }));

  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1", ADMIN_EMAILS: "admin@example.com" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    // ---------- alte Spiele laufen weiter ----------
    const old = await fetch(BASE + "/g/altspiel1/");
    assert.equal(old.status, 200);
    assert.match(await old.text(), /<p id=x>alt<\/p>/);
    assert.ok(!fs.existsSync(path.join(dataDir, "games", "altspiel1.html")));
    const redir = await fetch(BASE + "/g/altspiel1?room=abc", { redirect: "manual" });
    assert.equal(redir.status, 301);
    assert.equal(redir.headers.get("location"), "/g/altspiel1/?room=abc");
    ok("Altes Ein-Datei-Spiel übernommen, Link ohne / leitet mit Raum-Parameter um");

    const jason = await signUp("jason@example.com");

    // ---------- ZIP mit Ordner drumherum und macOS-Müll ----------
    const zipFiles = { "__MACOSX/._index.html": "x", "sternenregen/.DS_Store": "x" };
    for (const [p, c] of Object.entries(GAME)) zipFiles["sternenregen/" + p] = c;
    let r = await upload(jason.apiKey, makeZip(zipFiles), "application/zip");
    const zipGame = await r.json();
    assert.equal(r.status, 201, JSON.stringify(zipGame));
    assert.equal(zipGame.fileCount, 6);
    assert.equal(zipGame.title, "Sternenregen");
    assert.ok(zipGame.url.endsWith(`/g/${zipGame.id}/`));
    const detail = await (await fetch(`${BASE}/api/games/${zipGame.id}`, { headers: { authorization: "Bearer " + jason.apiKey } })).json();
    assert.deepEqual(detail.files.map(f => f.path), ["index.html", "css/style.css", "data/level.json", "img/star.png", "js/game.js", "js/util.js"]);
    ok(`ZIP hochgeladen: ${zipGame.fileCount} Dateien, Ordner drumherum und Müll entfernt`);

    // ---------- Auslieferung: Typen, Sandbox, CORS ----------
    const png = await fetch(zipGame.url + "img/star.png");
    assert.equal(png.headers.get("content-type"), "image/png");
    assert.ok(Buffer.from(await png.arrayBuffer()).equals(PNG));
    assert.match(png.headers.get("content-security-policy"), /^sandbox/);
    assert.equal(png.headers.get("access-control-allow-origin"), "*");
    assert.equal(png.headers.get("x-content-type-options"), "nosniff");
    const again = await fetch(zipGame.url + "img/star.png", { headers: { "if-none-match": png.headers.get("etag") } });
    assert.equal(again.status, 304);
    assert.equal((await fetch(zipGame.url + "js/game.js")).headers.get("content-type"), "text/javascript; charset=utf-8");
    for (const bad of ["../../db.json", "%2e%2e/%2e%2e/db.json", "..%2f..%2fdb.json", "nope.png", "IMG/star.png"]) {
      assert.equal((await fetch(zipGame.url + bad)).status, 404, bad);
    }
    ok("Dateien mit richtigem Typ, Sandbox, CORS und Cache; Pfad-Tricks geben 404");

    // ---------- Im Browser: relative Pfade, Modul-Skripte, fetch() in der Sandbox ----------
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(zipGame.url);
    await page.waitForFunction(() => window.GAME_READY, null, { timeout: 8000 });
    assert.deepEqual(await page.evaluate(() => window.GAME_READY), { level: "Mondkrater", sdk: "object" });
    assert.equal(await page.textContent("#t"), "Level: Mondkrater");
    assert.equal(await page.evaluate(() => document.getElementById("star").naturalWidth), 1);
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(10, 20, 30)");
    ok("Im Browser: CSS, Bild, Modul-Import und fetch(level.json) funktionieren, SDK ist da");
    await page.close();

    // ---------- Neue Version per ZIP ersetzt alles, nur HTML ersetzt nur index.html ----------
    r = await upload(jason.apiKey, makeZip({ "index.html": "<!doctype html><title>Nur noch eine</title><p>v2</p>" }), "application/zip", "PUT", `/api/games/${zipGame.id}`);
    assert.equal((await r.json()).fileCount, 1);
    assert.equal((await fetch(zipGame.url + "img/star.png")).status, 404);
    r = await upload(jason.apiKey, asJson(GAME), "application/json", "PUT", `/api/games/${zipGame.id}`);
    assert.equal((await r.json()).fileCount, 6);
    r = await upload(jason.apiKey, "<!doctype html><title>Neue Startseite</title><img src='img/star.png'>", "text/html", "PUT", `/api/games/${zipGame.id}`);
    const htmlOnly = await r.json();
    assert.equal(htmlOnly.fileCount, 6);
    assert.equal((await fetch(zipGame.url + "img/star.png")).status, 200);
    assert.match(await (await fetch(zipGame.url)).text(), /Neue Startseite/);
    ok("Neue Version: ZIP/Dateiliste ersetzt alles, eine HTML-Datei nur index.html; Link bleibt gleich");

    // ---------- Limits und Ablehnungen ----------
    const reject = async (body, type, status, re, label) => {
      const x = await upload(jason.apiKey, body, type);
      const d = await x.json();
      assert.equal(x.status, status, `${label}: ${x.status} ${d.error}`);
      assert.match(d.error, re, label);
    };
    await reject(asJson({ "index.html": "<!doctype html><p>x", "../boese.js": "x" }), "application/json", 400, /\.\./, "Pfad mit ..");
    await reject(asJson({ "index.html": "<!doctype html><p>x", "/etc/passwd.txt": "x" }), "application/json", 400, /relative/, "absoluter Pfad");
    await reject(asJson({ "index.html": "<!doctype html><p>x", "shell.php": "<?php" }), "application/json", 415, /isn't allowed/, "falscher Dateityp");
    await reject(asJson({ "a.html": "<!doctype html><p>a", "b.html": "<!doctype html><p>b" }), "application/json", 400, /index\.html/, "keine index.html");
    // Grenzen je Spieltyp: Multiplayer 5 MB pro Datei / 300 Dateien, Singleplayer mehr (lib/limits.js)
    const MP = "<!doctype html><p>x<script>Multiplayer.join()</script>";
    await reject(asJson({ "index.html": MP, "big.png": Buffer.alloc(5 * 1024 * 1024 + 1) }), "application/json", 413, /too large.*multiplayer/, "Datei zu groß (Multiplayer)");
    await reject(asJson({ "index.html": "<!doctype html><p>x", "big.png": Buffer.alloc(10 * 1024 * 1024 + 1) }), "application/json", 413, /too large/, "Datei zu groß (Singleplayer)");
    await reject(asJson({ "index.html": "<!doctype html><p>x", "Img.png": PNG, "img.png": PNG }), "application/json", 400, /twice/, "doppelt");
    await reject(makeZip({ "index.html": "<!doctype html><p>x", "bombe.png": Buffer.alloc(1000) }, { fakeSize: { "bombe.png": 900 } }), "application/zip", 400, /ZIP/, "ZIP mit falscher Größe");
    await reject(makeZip({ "index.html": "<!doctype html><p>x", "bombe.bin": Buffer.alloc(30 * 1024 * 1024) }), "application/zip", 413, /too large/, "ZIP-Bombe");
    await reject(Buffer.from("PK\x03\x04kaputt"), "application/zip", 400, /ZIP/, "kaputtes ZIP");
    const many = { "index.html": MP };
    for (let i = 0; i < 301; i++) many[`f/${i}.txt`] = "x";
    await reject(asJson(many), "application/json", 413, /Too many files/, "zu viele Dateien");
    ok("Abgelehnt: .., absolute Pfade, .php, fehlende index.html, >5 MB, Doppelte, kaputte ZIPs, ZIP-Bombe, >300 Dateien");

    // ---------- Transparenz und Einstufung: Typ mit Begründung, Laufzeit-Sperre, nur eigener Host ----------
    r = await upload(jason.apiKey, "<!doctype html><title>Solo</title><p>solo", "text/html");
    const solo = await r.json();
    assert.equal(solo.type, "singleplayer"); assert.match(solo.typeReason, /No room/); assert.equal(solo.limits.maxGameBytes, 50 * 1024 * 1024);
    r = await upload(jason.apiKey, MP, "text/html");
    const multi = await r.json();
    assert.equal(multi.type, "multiplayer"); assert.match(multi.typeReason, /Multiplayer\.join/); assert.equal(multi.limits.maxPlayersPerRoom, 8);
    // Singleplayer-Spiel bekommt keinen Raum (auch nicht mit nachgeladenem Code), Multiplayer schon
    const wsClose = (game) => new Promise((res) => {
      const ws = new (require("ws"))(`ws://localhost:${PORT}/ws?game=${game}&room=ABCDE`, { headers: { origin: "null" } });
      ws.on("message", (m) => { if (JSON.parse(m).t === "welcome") { ws.close(); res("welcome"); } });
      ws.on("close", (code) => res(code));
    });
    assert.equal(await wsClose(solo.id), 4014);
    assert.equal(await wsClose(multi.id), "welcome");
    // Spiele dürfen nur mit dem eigenen Host reden
    const csp = (await fetch(`${BASE}/g/${solo.id}/`)).headers.get("content-security-policy");
    assert.match(csp, /^sandbox /); assert.match(csp, new RegExp(`connect-src 'self' https://localhost:${PORT} http://localhost:${PORT} wss://localhost:${PORT} ws://localhost:${PORT} blob: data:`));
    // Alle Grenzen öffentlich
    const allLimits = await (await fetch(BASE + "/api/limits")).json();
    assert.equal(allLimits.plans.free.hosting.singleplayer.maxGameBytes, 50 * 1024 * 1024); assert.equal(allLimits.plans.pro.relay.maxPlayersPerRoom, 32);
    assert.equal((await fetch(BASE + "/limits")).status, 200);
    ok("Transparenz: Typ mit Begründung und Grenzen in der Antwort, Singleplayer ohne Raum (4014), nur eigener Host (CSP), /limits öffentlich");

    // ---------- Hinweis bei Pfaden mit / am Anfang ----------
    r = await upload(jason.apiKey, asJson({ "index.html": '<!doctype html><title>Abs</title><img src="/img/a.png"><script src="/multiplayer.js"></script>', "img/a.png": PNG }), "application/json");
    const abs = await r.json();
    assert.equal(r.status, 201);
    assert.equal(abs.warnings.length, 1);
    assert.match(abs.warnings[0], /\/img\/a\.png/);
    assert.doesNotMatch(abs.warnings[0], /multiplayer/);
    ok("Pfade mit / am Anfang: Upload klappt, mit Hinweis");

    // ---------- Prüfung über alle Textdateien ----------
    r = await upload(jason.apiKey, asJson({ "index.html": "<!doctype html><title>Harmlos</title><script src='js/login.js'></script>",
      "js/login.js": "document.body.innerHTML = '<form><input type=\"password\" name=\"pw\"></form>';", "img/x.png": PNG }), "application/json");
    const phish = await r.json();
    assert.equal(phish.status, "review");
    assert.equal((await fetch(phish.url)).status, 503);
    assert.equal((await fetch(phish.url + "js/login.js")).status, 404);
    ok("Passwortfeld nur in einer JS-Datei: Spiel wartet auf Prüfung, auch seine Dateien sind offline");

    // ---------- Connector: files, Teil-Update, Löschen, replace_all ----------
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { requestInit: { headers: { authorization: "Bearer " + jason.apiKey } } }));
    const pub = await client.callTool({ name: "publish_game", arguments: { title: "Aus dem Chat", files: [
      { path: "index.html", content: "<!doctype html><title>Chat</title><script src='game.js'></script><img src='star.png'>" },
      { path: "game.js", content: "window.V = 1;" },
      { path: "star.png", content: PNG.toString("base64"), encoding: "base64" },
    ] } });
    assert.ok(!pub.isError, JSON.stringify(pub.content));
    const chat = pub.structuredContent;
    assert.equal(chat.files, 3);
    assert.match(pub.content[0].text, /3 files/);
    assert.ok(Buffer.from(await (await fetch(chat.url + "star.png")).arrayBuffer()).equals(PNG));
    let up = await client.callTool({ name: "update_game", arguments: { game_id: chat.id, files: [{ path: "game.js", content: "window.V = 2;" }] } });
    assert.ok(!up.isError, JSON.stringify(up.content));
    assert.equal(up.structuredContent.files, 3);
    assert.equal(await (await fetch(chat.url + "game.js")).text(), "window.V = 2;");
    up = await client.callTool({ name: "update_game", arguments: { game_id: chat.id, remove_files: ["star.png"], files: [{ path: "sounds/win.txt", content: "ding" }] } });
    assert.equal(up.structuredContent.files, 3);
    assert.equal((await fetch(chat.url + "star.png")).status, 404);
    up = await client.callTool({ name: "update_game", arguments: { game_id: chat.id, remove_files: ["gibtsnicht.js"] } });
    assert.ok(up.isError);
    up = await client.callTool({ name: "update_game", arguments: { game_id: chat.id, replace_all: true, html: "<!doctype html><title>Neu</title>" } });
    assert.equal(up.structuredContent.files, 1);
    const both = await client.callTool({ name: "publish_game", arguments: {} });
    assert.ok(both.isError);
    const badB64 = await client.callTool({ name: "publish_game", arguments: { files: [{ path: "index.html", content: "<!doctype html><p>x" }, { path: "a.png", content: "**kein base64**", encoding: "base64" }] } });
    assert.ok(badB64.isError && /base64/.test(badB64.content[0].text));
    const tools = (await client.listTools()).tools;
    assert.ok(tools.find(t => t.name === "publish_game").inputSchema.properties.files);
    const guide = (await client.callTool({ name: "get_game_guide", arguments: {} })).content[0].text;
    assert.match(guide, /index\.html/);
    assert.match(guide, /relative/i);
    await client.close();
    ok("Connector: publish mit files (Text + Base64), Teil-Update, remove_files, replace_all, Fehlermeldungen");

    // ---------- Admin sieht Dateien und ihren Quelltext ----------
    const admin = await signUp("admin@example.com");
    const ag = (await (await fetch(BASE + "/api/admin/games", { headers: { cookie: admin.cookie } })).json()).games.find(g => g.id === phish.id);
    assert.deepEqual(ag.files.map(f => f.path), ["index.html", "img/x.png", "js/login.js"]);
    assert.ok(ag.scan.findings.some(f => f.file === "js/login.js" && /js\/login\.js/.test(f.label)));
    assert.equal(ag.scan.unchecked, 1);
    const src = await fetch(`${BASE}/api/admin/games/${phish.id}/source?file=js/login.js`, { headers: { cookie: admin.cookie } });
    assert.equal(src.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.match(await src.text(), /password/);
    ok("Admin: Dateiliste, Fund nennt die Datei, Quelltext einzelner Dateien");

    // ---------- Dashboard: Ordner hochladen ----------
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "spielordner-"));
    const gameDir = path.join(folder, "mein-spiel");
    for (const [p, c] of Object.entries(GAME)) { fs.mkdirSync(path.dirname(path.join(gameDir, p)), { recursive: true }); fs.writeFileSync(path.join(gameDir, p), c); }
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    await ctx.addCookies([{ name: jason.cookie.split("=")[0], value: jason.cookie.split("=").slice(1).join("="), url: BASE }]);
    const dash = await ctx.newPage();
    dash.on("pageerror", (e) => errors.push(e.message));
    await dash.goto(BASE + "/dashboard");
    await dash.click("#manual summary");
    await dash.setInputFiles("#folder", gameDir);
    await dash.waitForSelector("#uploaded a");
    assert.match(await dash.textContent("#uploaded"), /6 files/);
    const folderUrl = await dash.getAttribute("#uploaded a", "href");
    const card = dash.locator(`.game[data-id="${folderUrl.split("/").filter(Boolean).pop()}"]`);
    await card.waitFor();
    assert.match(await card.locator(".files").textContent(), /6 files/);
    if (SHOTS) await dash.screenshot({ path: path.join(SHOTS, "mehrere-dateien-dashboard.png") });
    // ZIP über die Dateiauswahl
    const zipPath = path.join(folder, "spiel.zip");
    fs.writeFileSync(zipPath, makeZip(GAME));
    await dash.setInputFiles("#file", zipPath);
    await dash.waitForFunction((u) => { const a = document.querySelector("#uploaded a"); return a && a.href !== u; }, folderUrl);
    assert.match(await dash.textContent("#uploaded"), /6 files/);
    const play = await ctx.newPage();
    await play.goto(folderUrl);
    await play.waitForFunction(() => window.GAME_READY, null, { timeout: 8000 });
    if (SHOTS) await play.screenshot({ path: path.join(SHOTS, "mehrere-dateien-spiel.png") });
    ok("Dashboard: Ordner und ZIP hochgeladen, Karte zeigt Dateien, Spiel läuft");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.message, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();
