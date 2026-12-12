// Pro-Vorteile: Boost my game (Discover, fair, gekennzeichnet), Statistik pro Spiel, PRO-Abzeichen.
// Start: node test/pro-vorteile.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const WebSocket = require("ws");
const { createStore } = require("../lib/store");
const { createGames } = require("../lib/games");
const { createPerks } = require("../lib/perks");
const { limitsFor, BOOST } = require("../lib/limits");

const ok = (m) => console.log("✓", m);
const html = (t) => `<!doctype html><html><head><title>${t}</title></head><body><h1>${t}</h1><script>Multiplayer.join("a")</script></body></html>`;
const H = 3600 * 1000;

async function startServer(dataDir) {
  const port = require("./port")();
  const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
  return { srv, B: `http://localhost:${port}`, port };
}

(async () => {
  let srv;
  try {
    // ---------- Logik mit eigener Uhr ----------
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perks-"));
    const store = createStore(dir);
    let t = Date.UTC(2026, 11, 11, 12);
    const perks = createPerks({ store, limitsFor, now: () => t });
    const games = createGames({ store, limitsFor, allow: () => true, isAdmin: () => false });
    const users = ["free", "p1", "p2", "p3", "p4"].map(id => store.createUser({ id, email: id + "@x.com", plan: id === "free" ? "free" : "pro", createdAt: t }) || store.userById(id));
    const [free, p1, p2, p3, p4] = users;
    const fg = games.publish(free, html("F"), { visibility: "public" });
    const pg = [p1, p2, p3, p4].map((u, i) => games.publish(u, html("P" + i), { visibility: "public" }));

    assert.equal(perks.boost(free, store.gameById(fg.id)).error[0], 403, "Free darf nicht boosten");
    const r1 = perks.boost(p1, store.gameById(pg[0].id));
    assert.ok(r1.boost.active && r1.boost.until === t + BOOST.durationMs);
    assert.equal(perks.boost(store.userById("p1"), store.gameById(pg[0].id)).error[0], 409, "läuft schon");
    games.update(p2, pg[1].id, { visibility: "unlisted" });
    assert.equal(perks.boost(p2, store.gameById(pg[1].id)).error[0], 409, "nur öffentliche Spiele");
    games.update(p2, pg[1].id, { visibility: "public" });
    ok("Boost: nur Pro, nur öffentlich, nicht doppelt");

    let order = perks.discoverOrder(store.publicGames());
    assert.equal(order.games[0].id, pg[0].id, "geboostetes Spiel steht oben");
    assert.deepEqual([...order.boosted], [pg[0].id]);
    // Vier Boosts bei drei Plätzen: Reihenfolge wechselt stündlich, jeder kommt dran
    for (const [u, g] of [[p2, pg[1]], [p3, pg[2]], [p4, pg[3]]]) assert.ok(perks.boost(store.userById(u.id), store.gameById(g.id)).boost);
    const seenTop = new Set();
    for (let h = 0; h < 20; h++) { t += H / 2 + h; order = perks.discoverOrder(store.publicGames()); assert.equal(order.boosted.size, BOOST.topSlots); order.games.slice(0, 3).forEach(g => seenTop.add(g.id)); }
    assert.equal(seenTop.size, 4, "faire Rotation: alle vier Boosts kommen nach oben");
    // Downgrade: Boost zählt nicht mehr
    store.updateUser("p1", { plan: "free" });
    assert.ok(!perks.discoverOrder(store.publicGames()).boosted.has(pg[0].id));
    store.updateUser("p1", { plan: "pro" });
    t += BOOST.durationMs;
    assert.equal(perks.discoverOrder(store.publicGames()).boosted.size, 0, "nach 24 h vorbei");
    // keine Wartezeit: nach Ablauf sofort wieder, laufender Boost lässt sich umlegen statt doppelt starten
    assert.equal(BOOST.cooldownMs, 0);
    assert.ok(perks.boost(store.userById("p2"), store.gameById(pg[1].id)).boost, "nach 24 h sofort wieder");
    const p2b = games.publish(store.userById("p2"), html("P2b"), { visibility: "public" });
    assert.equal(perks.boost(store.userById("p2"), store.gameById(p2b.id)).code, "boost_running", "nur ein Boost gleichzeitig");
    const mv = perks.boost(store.userById("p2"), store.gameById(p2b.id), { move: true });
    assert.equal(mv.moved.from, pg[1].id); assert.ok(!store.gameById(pg[1].id).boostedUntil);
    ok("Discover: Boosts oben, max. 3, stündliche Rotation, 24 h, ein Boost gleichzeitig, umlegbar, nur solange Pro");

    // Statistik
    perks.recordPlay(fg.id); perks.recordPlay(fg.id); perks.recordJoin(fg.id, 1); perks.recordJoin(fg.id, 2); perks.recordLeave(fg.id, 6 * 60000); perks.recordLeave(fg.id, 2 * 60000);
    let st = perks.statsFor(fg.id);
    assert.equal(st.days.length, 30);
    assert.deepEqual([st.totals.plays7, st.totals.peak30, st.totals.avgMinutes], [2, 2, 4]);
    t += 31 * 24 * H;
    st = perks.statsFor(fg.id);
    assert.equal(st.totals.plays30, 0, "älter als 30 Tage fällt raus");
    assert.equal(Object.keys(store.statsOf(fg.id)).length, 0, "alte Tage werden gelöscht");
    assert.ok(perks.isPro(p1) && !perks.isPro(free));
    ok("Statistik: Aufrufe, Spitzenwert, Spielzeit pro Tag, 30 Tage");

    // ---------- Über den Server ----------
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "perks-srv-"));
    const s2 = createStore(dataDir);
    s2.createUser({ id: "u_p", email: "pro@example.com", role: "user", plan: "pro", handle: "procreator", createdAt: Date.now() });
    s2.createUser({ id: "u_f", email: "free@example.com", role: "user", plan: "free", handle: "freecreator", createdAt: Date.now() });
    const g2 = createGames({ store: s2, limitsFor, allow: () => true, isAdmin: () => false });
    const pgame = g2.publish({ id: "u_p", plan: "pro" }, html("ProGame"), { visibility: "public" });
    const fgame = g2.publish({ id: "u_f", plan: "free" }, html("FreeGame"), { visibility: "public" });
    s2.flush();
    await new Promise(r => setTimeout(r, 100));
    let B, port; ({ srv, B, port } = await startServer(dataDir));
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const fh = await login("free@example.com"), ph = await login("pro@example.com");

    let r = await fetch(`${B}/api/games/${fgame.id}/boost`, { method: "POST", headers: fh });
    assert.equal(r.status, 403);
    r = await fetch(`${B}/api/games/${fgame.id}/stats`, { headers: fh });
    assert.equal(r.status, 403, "Statistik nur Pro");
    r = await fetch(`${B}/api/games/${fgame.id}/boost`, { method: "POST", headers: ph });
    assert.equal(r.status, 404, "fremdes Spiel");
    let me = await (await fetch(B + "/api/me", { headers: fh })).json();
    assert.equal(me.limits.perks.boost, false);
    assert.equal(me.limits.plans.pro.boost, true, "Planvergleich kennt die Vorteile");

    // Aufruf + Mitspieler zählen in die Statistik
    await fetch(`${B}/g/${pgame.id}/`);
    const ws = new WebSocket(`ws://localhost:${port}/ws?game=${pgame.id}&room=ABCDE`, { headers: { origin: B } });
    await new Promise((res, rej) => { ws.on("message", res); ws.on("error", rej); });
    ws.close(); await new Promise(r => setTimeout(r, 200));
    const stats = await (await fetch(`${B}/api/games/${pgame.id}/stats`, { headers: ph })).json();
    assert.equal(stats.totals.plays7, 1); assert.equal(stats.totals.peak30, 1);

    r = await fetch(`${B}/api/games/${pgame.id}/boost`, { method: "POST", headers: ph });
    assert.equal(r.status, 200);
    r = await fetch(`${B}/api/games/${pgame.id}/boost`, { method: "POST", headers: ph });
    assert.equal(r.status, 409);
    me = await (await fetch(B + "/api/me", { headers: ph })).json();
    assert.equal(me.limits.boostActive.id, pgame.id, "Dashboard kennt den laufenden Boost"); assert.equal(me.limits.boostNextAt, null, "keine Wartezeit");
    const disc = (await (await fetch(B + "/api/discover")).json()).games;
    assert.equal(disc[0].id, pgame.id); assert.equal(disc[0].boosted, true); assert.equal(disc[0].pro, true);
    const fd = disc.find(g => g.id === fgame.id); assert.ok(!fd.boosted && !fd.pro);
    const prof = await (await fetch(B + "/api/page/user/procreator")).json();
    assert.equal(prof.pro, true);
    assert.equal((await (await fetch(B + "/api/page/user/freecreator")).json()).pro, false);
    // Einzelne Dateien (Dashboard "Files"): hinzufügen, ersetzen, löschen, ohne die Version neu hochzuladen
    const putJ = (body) => fetch(`${B}/api/games/${pgame.id}?merge=1`, { method: "PUT", headers: { ...ph, "content-type": "application/json" }, body: JSON.stringify(body) });
    r = await putJ({ files: [{ path: "img/a.txt", content: Buffer.from("hallo").toString("base64"), encoding: "base64" }] });
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(await (await fetch(`${B}/g/${pgame.id}/img/a.txt`)).text(), "hallo");
    r = await putJ({ files: [], removeFiles: ["img/a.txt"] });
    assert.equal(r.status, 200);
    let files = (await (await fetch(`${B}/api/games/${pgame.id}`, { headers: ph })).json()).files.map(f => f.path);
    assert.deepEqual(files, ["index.html"], "Datei gelöscht, Rest bleibt");
    ok("Dateien einzeln hinzufügen und löschen (merge)");
    ok("Server: Boost/Statistik nur für eigene Pro-Spiele, Discover gekennzeichnet, PRO-Abzeichen an Spiel und Profil");
  } finally { if (srv) srv.kill(); }
})().catch((e) => { console.error(e); process.exit(1); });
