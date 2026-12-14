// Private Spiele (Pro): nur mit geheimem Link spielbar. Schlüssel im Pfad (/g/<adresse>/~<schlüssel>/), auch für
// Dateien, Relay und Bestenliste. Neuer Link macht den alten sofort ungültig. Nicht auf Discover, Profil oder Spielseite.
// Start: node test/privat.js
"use strict";
// Spiel-Token für die Bestenliste holen (wie das SDK beim Laden des Spiels) und in den Eintrag legen
const withRun = async (lbUrl, body) => ({ ...body, run: (await (await fetch(lbUrl.replace(/\/_lb\/[^/?]+(\?.*)?$/, "/_lbrun"), { method: "POST" })).json().catch(() => ({}))).run });
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const WebSocket = require("ws");
const { createStore } = require("../lib/store");
const { createGames } = require("../lib/games");
const { limitsFor } = require("../lib/limits");

const ok = (m) => console.log("✓", m);
const html = (t) => `<!doctype html><html><head><title>${t}</title></head><body><h1>${t}</h1><img src="img/a.png"><script>Multiplayer.join(); window.lb = () => Multiplayer.leaderboard("main");</script></body></html>`;

async function startServer(dataDir, env = {}) {
  // Zufälliger Port kann belegt sein: dann mit neuem Port noch einmal versuchen
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}`, port };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}
const get = (url, headers = {}) => fetch(url, { redirect: "manual", headers });
// Relay: öffnet eine Verbindung und liefert den Schließ-Code oder "open" (Begrüßung bekommen)
function relay(port, query) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws?${query}`);
    const t = setTimeout(() => { ws.terminate(); resolve("timeout"); }, 3000);
    ws.on("message", () => { clearTimeout(t); ws.close(); resolve("open"); });
    ws.on("close", (code) => { clearTimeout(t); resolve(code); });
    ws.on("error", () => {});
  });
}

(async () => {
  let srv;
  try {
    // ---------- Logik ----------
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "priv-"));
    const store = createStore(dir);
    const games = createGames({ store, limitsFor, allow: () => true, isAdmin: () => false });
    const free = { id: "u_free", plan: "free" }, pro = { id: "u_pro", plan: "pro" };
    assert.throws(() => games.publish(free, html("F"), { visibility: "private" }), (e) => e.status === 403 && /Pro/.test(e.message));
    const fg = games.publish(free, html("F"), { visibility: "unlisted" });
    assert.throws(() => games.update(free, fg.id, { visibility: "private" }), (e) => e.status === 403);
    assert.throws(() => games.update(free, fg.id, { visibility: "secret" }), (e) => e.status === 400);
    const pg = games.publish(pro, html("P"), { visibility: "private" });
    assert.match(pg.accessKey, /^[a-z0-9]{20}$/);
    const k1 = pg.accessKey;
    games.update(pro, pg.id, { visibility: "public" });
    games.update(pro, pg.id, { visibility: "private" });
    const k2 = store.gameById(pg.id).accessKey;
    assert.notEqual(k2, k1, "wieder privat = neuer Schlüssel, alter Link lebt nicht wieder auf");
    const k3 = games.resetAccessKey(pro, pg.id).accessKey;
    assert.notEqual(k3, k2);
    assert.throws(() => games.resetAccessKey(pro, fg.id), (e) => e.status === 404, "fremdes Spiel");
    // Nach Wechsel zu Free bleibt privat privat (nichts wird ungefragt öffentlich), neu privat stellen geht nicht
    const down = { id: "u_pro", plan: "free" };
    games.update(down, pg.id, { title: "P2" });
    assert.equal(store.gameById(pg.id).visibility, "private");
    const other = games.publish(down, html("O"));
    assert.throws(() => games.update(down, other.id, { visibility: "private" }), (e) => e.status === 403);
    ok("Logik: privat nur mit Pro, Schlüssel bei jedem Privat-Stellen und auf Wunsch neu, nach Downgrade bleibt privat");

    // ---------- Server ----------
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "priv-srv-"));
    const s2 = createStore(dataDir);
    s2.createUser({ id: "u_p", email: "pro@example.com", role: "user", plan: "pro", createdAt: Date.now() });
    s2.createUser({ id: "u_f", email: "free@example.com", role: "user", plan: "free", createdAt: Date.now() });
    s2.flush();
    await new Promise(r => setTimeout(r, 100));
    let B, port;
    ({ srv, B, port } = await startServer(dataDir));

    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const ph = await login("pro@example.com"), fh = await login("free@example.com");
    assert.equal((await (await fetch(B + "/api/me", { headers: fh })).json()).limits.privateGames, false);
    assert.equal((await (await fetch(B + "/api/me", { headers: ph })).json()).limits.privateGames, true);
    let r = await fetch(`${B}/api/games?visibility=private`, { method: "POST", headers: { ...fh, "content-type": "text/html" }, body: html("Free") });
    assert.equal(r.status, 403, "Free darf nicht privat hochladen");

    const files = [{ path: "index.html", content: html("Secret") }, { path: "img/a.png", content: Buffer.from("png").toString("base64"), encoding: "base64" }];
    r = await fetch(`${B}/api/games?visibility=private`, { method: "POST", headers: { ...ph, "content-type": "application/json" }, body: JSON.stringify({ files }) });
    assert.equal(r.status, 201);
    let v = await r.json();
    assert.equal(v.visibility, "private");
    const m = v.url.match(/\/g\/([a-z0-9]+)\/~([a-z0-9]{20})\/$/);
    assert.ok(m, "Link enthält den Schlüssel: " + v.url);
    const id = v.id, key = m[2];
    assert.ok(v.idUrl.includes(`/~${key}/`));

    // Ohne / mit falschem Schlüssel: Hinweisseite, keine Dateien
    r = await get(`${B}/g/${id}/`, { accept: "text/html" });
    assert.equal(r.status, 404); assert.match(await r.text(), /This game is private/);
    r = await get(`${B}/g/${id}/~${"a".repeat(20)}/`, { accept: "text/html" });
    assert.equal(r.status, 404);
    r = await get(`${B}/g/${id}/img/a.png`); assert.equal(r.status, 404);
    r = await get(`${B}/g/${id}/index.html`); assert.equal(r.status, 404); assert.match(await r.text(), /private/);
    // Mit Schlüssel: Spiel, relative Dateien, Schlüssel fürs SDK
    r = await get(v.url);
    assert.equal(r.status, 200);
    const page = await r.text();
    assert.match(page, new RegExp(`MULTIPLAYER_KEY="${key}"`));
    r = await get(`${B}/g/${id}/~${key}/img/a.png`); assert.equal(r.status, 200);
    r = await get(`${B}/g/${id}/~${key}`); assert.equal(r.status, 301); assert.equal(r.headers.get("location"), `/g/${id}/~${key}/`);
    ok("Server: ohne Schlüssel Hinweisseite und keine Dateien, mit Schlüssel Spiel samt relativen Dateien");

    // Relay und Bestenliste brauchen den Schlüssel
    const noKey = await relay(port, `room=MAIN&game=${id}`);
    assert.notEqual(noKey, "open", "Relay ohne Schlüssel abgewiesen");
    assert.equal(await relay(port, `room=MAIN&game=${id}&key=${key}`), "open", "Relay mit Schlüssel");
    r = await fetch(`${B}/g/${id}/_lb/main`); assert.equal(r.status, 404, "Bestenliste ohne Schlüssel");
    r = await fetch(`${B}/g/${id}/~${key}/_lb/main`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(await withRun(`${B}/g/${id}/~${key}/_lb/main`, { name: "A", score: 3 })) });
    assert.equal(r.status, 200, "Bestenliste mit Schlüssel");
    r = await fetch(`${B}/g/${id}/~${key}/_lb/main`); assert.equal((await r.json()).entries.length, 1);
    ok("Relay und Bestenliste nur mit Schlüssel");

    // Nicht auf Discover, Spielseite für andere unsichtbar
    const disc = await (await fetch(B + "/api/discover")).json();
    assert.ok(!disc.games.some(g => g.id === id), "nicht auf Discover");
    r = await fetch(`${B}/api/page/game/${id}`); assert.equal(r.status, 404, "Spielseite für Fremde nicht da");

    // Neuer geheimer Link: alter sofort ungültig
    r = await fetch(`${B}/api/games/${id}/access-key`, { method: "POST", headers: fh }); assert.equal(r.status, 404, "nur der Ersteller");
    r = await fetch(`${B}/api/games/${id}/access-key`, { method: "POST", headers: ph }); assert.equal(r.status, 200);
    v = await r.json();
    const key2 = v.url.match(/~([a-z0-9]{20})\/$/)[1];
    assert.notEqual(key2, key);
    r = await get(`${B}/g/${id}/~${key}/`, { accept: "text/html" }); assert.equal(r.status, 404, "alter Link tot");
    assert.notEqual(await relay(port, `room=MAIN&game=${id}&key=${key}`), "open", "alter Schlüssel im Relay tot");
    r = await get(v.url); assert.equal(r.status, 200, "neuer Link geht");
    // Öffentlich machen: normaler Link ohne Schlüssel
    r = await fetch(`${B}/api/games/${id}`, { method: "PATCH", headers: { ...ph, "content-type": "application/json" }, body: JSON.stringify({ visibility: "public" }) });
    v = await r.json();
    assert.equal(v.url, `${B}/g/${id}/`);
    r = await get(v.url); assert.equal(r.status, 200);
    assert.doesNotMatch(await r.text(), /MULTIPLAYER_KEY/);
    r = await fetch(`${B}/api/games/${id}/access-key`, { method: "POST", headers: ph }); assert.equal(r.status, 400, "öffentliche Spiele haben keinen geheimen Link");
    ok("Neuer geheimer Link macht den alten sofort ungültig (auch im Relay); öffentlich = normaler Link");
    console.log("\nAlle Private-Tests bestanden.");
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    if (srv) srv.kill();
  }
})();
