// Admin-Aufräumroutine (lib/cleanup.js, Admin > Overview > Clean up): findet und entfernt alte Links und Datenmüll,
// ohne laufende Spiele, Konten oder Sicherungen anzufassen.
// Start: node test/aufraeumen.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");
const { createGames } = require("../lib/games");
const { createCleanup } = require("../lib/cleanup");
const { limitsFor } = require("../lib/limits");

const ok = (m) => console.log("✓", m);
const html = (t) => `<!doctype html><title>${t}</title><p>${t}</p>`;
const old = (p) => { const t = new Date(Date.now() - 3600 * 1000); fs.utimesSync(p, t, t); };

(async () => {
  let srv;
  try {
    // ---------- Modul ----------
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clean-"));
    const store = createStore(dir);
    const games = createGames({ store, limitsFor, allow: () => true, isAdmin: () => false });
    store.createUser({ id: "u_p", email: "p@example.com", plan: "pro", createdAt: Date.now() });
    const pro = { id: "u_p", plan: "pro" };
    const keep = games.publish(pro, html("Keep"), { address: "keep-me" });
    games.update(pro, keep.id, { address: "keep-now" });           // keep-me bleibt reserviert
    const v1 = store.gameById(keep.id).version;
    games.update(pro, keep.id, { html: html("Keep 2") });            // alte Version bleibt bei "Neustart" liegen
    const gone = games.publish(pro, html("Gone"));
    const priv = games.publish(pro, html("Priv"), { visibility: "private" });
    games.update(pro, priv.id, { visibility: "public" });             // Schlüssel ist jetzt überflüssig
    // Reste: verwaister Spielordner, Titelbilder, Bestenliste/Likes/Statistik eines gelöschten Spiels, abgelaufener Login
    fs.mkdirSync(path.join(dir, "games", "ghost1", "v1"), { recursive: true }); fs.writeFileSync(path.join(dir, "games", "ghost1", "v1", "index.html"), "x".repeat(2000));
    fs.mkdirSync(path.join(dir, "covers", "ghost1"), { recursive: true }); fs.writeFileSync(path.join(dir, "covers", "ghost1", "a.png"), "png");
    fs.mkdirSync(path.join(dir, "covers", keep.id), { recursive: true }); fs.writeFileSync(path.join(dir, "covers", keep.id, "old.png"), "png");
    old(path.join(dir, "games", keep.id, v1)); old(path.join(dir, "covers", keep.id, "old.png"));
    store.updateGame(gone.id, {}); const goneId = gone.id;
    // Gelöschtes Spiel mit Resten (wie bei älteren Ständen oder Abbruch mitten im Löschen)
    const raw = store.gameById(goneId);
    store.deleteGame(goneId);
    store.setLike(goneId, "u_p", true);
    store.putLogin("h1", { email: "x@example.com", exp: Date.now() - 1000 });
    store.putLogin("h2", { email: "y@example.com", exp: Date.now() + 60000 });
    fs.mkdirSync(path.join(dir, "pre-restore-2026"), { recursive: true }); old(path.join(dir, "pre-restore-2026"));
    const t = Date.now() + 8 * 24 * 3600 * 1000; // für pre-restore: 8 Tage später
    let c = createCleanup({ store, dataDir: dir });
    let f = c.check();
    assert.equal(f.expired.count, 1);
    assert.equal(f.oldVersions.count, 1);
    assert.equal(f.orphanGames.count, 1); assert.ok(f.orphanGames.bytes >= 2000);
    assert.equal(f.orphanCovers.count, 2);
    assert.ok(f.orphanRows.count >= 1, "Likes des gelöschten Spiels");
    assert.equal(f.staleKeys.count, 1);
    assert.equal(f.oldAddresses.count, 1); assert.deepEqual(f.oldAddresses.names, ["keep-me"]);
    assert.equal(f.oldRestores.count, 0, "pre-restore jünger als 7 Tage");
    assert.ok(raw);
    ok("Prüfen: findet abgelaufene Links, alte Versionen, verwaiste Ordner/Titelbilder/Daten, überflüssige Schlüssel, alte Adressen");

    let r = c.run();
    assert.equal(r.done.expired, 1); assert.equal(r.done.oldVersions, 1); assert.equal(r.done.orphanGames, 1); assert.equal(r.done.orphanCovers, 2); assert.equal(r.done.staleKeys, 1);
    assert.equal(r.done.oldAddresses, 0, "Adressen nur auf Wunsch");
    assert.ok(r.bytes > 2000);
    assert.ok(!fs.existsSync(path.join(dir, "games", "ghost1")));
    assert.ok(!fs.existsSync(path.join(dir, "games", keep.id, v1)));
    assert.ok(fs.existsSync(path.join(dir, "games", keep.id, store.gameById(keep.id).version)), "aktuelle Version bleibt");
    assert.equal(store.readGameFile(keep.id, "index.html").toString(), html("Keep 2"));
    assert.equal(store.gameById(priv.id).accessKey, undefined);
    assert.ok(store.gameById(keep.id).oldAddresses.includes("keep-me"));
    f = c.check();
    for (const k of ["expired", "oldVersions", "orphanGames", "orphanCovers", "orphanRows", "staleKeys"]) assert.equal(f[k].count, 0, k);
    ok("Aufräumen: entfernt alles Gefundene, aktuelle Spiele und gültige Logins bleiben");

    c = createCleanup({ store, dataDir: dir, now: () => t });
    r = c.run({ releaseOldAddresses: true, oldRestores: true });
    assert.equal(r.done.oldAddresses, 1); assert.equal(r.done.oldRestores, 1);
    assert.deepEqual(store.gameById(keep.id).oldAddresses, []);
    assert.equal(store.addressTaken("keep-me"), false, "Name wieder frei");
    assert.ok(!fs.existsSync(path.join(dir, "pre-restore-2026")));
    ok("Auf Wunsch: alte Adressen freigeben, pre-restore-Ordner älter als 7 Tage löschen");
    store.flush();

    // ---------- Admin-API ----------
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "clean-srv-"));
    const s2 = createStore(dataDir);
    s2.createUser({ id: "u_admin", email: "admin@example.com", role: "admin", plan: "free", createdAt: Date.now() });
    s2.createUser({ id: "u_f", email: "free@example.com", role: "user", plan: "free", createdAt: Date.now() });
    s2.flush();
    fs.mkdirSync(path.join(dataDir, "games", "ghost2", "v1"), { recursive: true }); fs.writeFileSync(path.join(dataDir, "games", "ghost2", "v1", "index.html"), "x");
    await new Promise(r => setTimeout(r, 100));
    let port;
    for (let i = 0; ; i++) { // zufälliger Port kann belegt sein: dann mit neuem Port noch einmal
      port = require("./port")();
      srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
      const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
      if (up) break;
      if (i >= 3) throw new Error("Server startet nicht");
    }
    const B = `http://localhost:${port}`, J = { "x-requested-with": "app", "content-type": "application/json" };
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { ...J, cookie: v.headers.get("set-cookie").split(";")[0] };
    };
    const ah = await login("admin@example.com"), fh = await login("free@example.com");
    let x = await fetch(B + "/api/admin/cleanup", { headers: fh }); assert.equal(x.status, 403, "nur Admins");
    x = await (await fetch(B + "/api/admin/cleanup", { headers: ah })).json();
    assert.equal(x.found.orphanGames.count, 1);
    assert.equal(x.found.orphanGames.items, undefined, "keine Pfade nach außen");
    x = await (await fetch(B + "/api/admin/cleanup", { method: "POST", headers: ah, body: "{}" })).json();
    assert.equal(x.done.orphanGames, 1); assert.equal(x.found.orphanGames.count, 0);
    const audit = await (await fetch(B + "/api/admin/audit?q=cleanup", { headers: ah })).json();
    assert.ok(JSON.stringify(audit).includes("orphanGames 1"), "steht im Audit-Log");
    ok("Admin-API: nur Admins, prüfen ohne Pfade, aufräumen mit Audit-Eintrag");
    console.log("\nAlle Aufräum-Tests bestanden.");
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    if (srv) srv.kill();
  }
})();
