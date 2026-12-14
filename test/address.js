// Wunsch-Adresse (Pro): Namensregeln, Plan-Grenze, Eindeutigkeit, Umbenennen (alte Namen reserviert, aber ohne Weiterleitung),
// Admin-Zurücksetzen, Auslieferung unter /g/<adresse>/ und im Subdomain-Modus <adresse>.<spiele-domain>.
// Start: node test/address.js
"use strict";
// Spiel-Token für die Bestenliste holen (wie das SDK beim Laden des Spiels) und in den Eintrag legen
const withRun = async (lbUrl, body) => ({ ...body, run: (await (await fetch(lbUrl.replace(/\/_lb\/[^/?]+(\?.*)?$/, "/_lbrun"), { method: "POST" })).json().catch(() => ({}))).run });
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");
const { createGames } = require("../lib/games");
const { limitsFor, SERVER } = require("../lib/limits");
const { checkAddress } = require("../lib/address");

const ok = (m) => console.log("✓", m);
const html = (t) => `<!doctype html><html><head><title>${t}</title></head><body><h1>${t}</h1><script>window.lb = () => Multiplayer.leaderboard("main");</script></body></html>`;

async function startServer(dataDir, env = {}) {
  const port = require("./port")();
  const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
  return { srv, B: `http://localhost:${port}`, port };
}
const get = (url, headers = {}) => fetch(url, { redirect: "manual", headers });

(async () => {
  const servers = [];
  try {
    // ---------- Namensregeln ----------
    assert.equal(checkAddress(" Star-Hunt "), "star-hunt");
    for (const bad of ["ab", "a".repeat(31), "-star", "star-", "st--ar", "stär", "star_hunt", "star.hunt", "12345", "www", "admin", "api", "my-lobbly", "my-hostjam", "official-x"]) {
      assert.throws(() => checkAddress(bad), (e) => e.status === 400, bad);
    }
    assert.throws(() => checkAddress("bad-word-game", { blockedWords: ["badword"] }), /isn't allowed/);
    assert.equal(checkAddress("pop-quiz"), "pop-quiz");
    ok("Regeln: 3–30 Zeichen, a-z/0-9/Bindestrich, reservierte Namen, Admin-Wortliste");

    // ---------- Logik ----------
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "addr-"));
    const store = createStore(dir);
    const games = createGames({ store, limitsFor, allow: () => true, isAdmin: () => false });
    const free = { id: "u_free", plan: "free" }, pro = { id: "u_pro", plan: "pro" }, pro2 = { id: "u_pro2", plan: "pro" };
    assert.throws(() => games.publish(free, html("F"), { address: "free-game" }), (e) => e.status === 403 && /Pro/.test(e.message));
    const fg = games.publish(free, html("F"));
    assert.equal(fg.address, undefined, "Free behält die zufällige ID");
    assert.throws(() => games.update(free, fg.id, { address: "free-game" }), (e) => e.status === 403);

    const pg = games.publish(pro, html("P"), { address: "Star-Hunt" });
    assert.equal(pg.address, "star-hunt");
    assert.throws(() => games.publish(pro2, html("Q"), { address: "star-hunt" }), (e) => e.status === 409, "vergeben");
    assert.throws(() => games.publish(pro2, html("Q"), { address: fg.id }), (e) => e.status === 409, "ID eines anderen Spiels");
    games.update(pro, pg.id, { address: "star-hunt-2" });
    assert.deepEqual(store.gameById(pg.id).oldAddresses, ["star-hunt"]);
    assert.throws(() => games.publish(pro2, html("Q"), { address: "star-hunt" }), (e) => e.status === 409, "alte Adresse bleibt reserviert");
    assert.equal(store.gameByAddress("star-hunt").moved, true);
    assert.equal(store.gameByAddress("star-hunt-2").moved, false);
    assert.equal(store.gameByAddress(pg.id).game.id, pg.id, "ID funktioniert weiter");
    games.update(pro, pg.id, { address: "star-hunt" }); // eigene alte Adresse zurückholen
    assert.equal(store.gameById(pg.id).address, "star-hunt");
    assert.deepEqual(store.gameById(pg.id).oldAddresses, ["star-hunt-2"]);
    // Nur die letzten N alten Adressen bleiben
    games.update(pro, pg.id, { address: "a-one" }); games.update(pro, pg.id, { address: "a-two" });
    assert.equal(store.gameById(pg.id).oldAddresses.length, SERVER.keepOldAddresses);
    games.update(pro, pg.id, { address: "a-three" });
    assert.throws(() => games.update(pro, pg.id, { address: "a-four" }), (e) => e.status === 429, "Umbenennungen pro Tag begrenzt");
    ok(`Logik: Pro-Grenze, eindeutig (auch gegen IDs und alte Namen), Umbenennen hält ${SERVER.keepOldAddresses} alte Namen, ${SERVER.addressChangesPerDay}×/Tag`);

    // Nach Wechsel zu Free: Adresse bleibt, ändern nein, entfernen ja
    const down = { id: "u_pro", plan: "free" };
    store.gameById(pg.id).addressChanges = [];
    assert.throws(() => games.update(down, pg.id, { address: "other-name" }), (e) => e.status === 403);
    games.update(down, pg.id, { address: null });
    assert.equal(store.gameById(pg.id).address, null);
    assert.ok(store.gameById(pg.id).oldAddresses.includes("a-three"), "entfernte Adresse leitet weiter");
    games.resetAddress(pg.id, { release: true });
    assert.equal(store.gameByAddress("a-three"), null, "Admin gibt Namen frei");
    ok("Nach Downgrade: Adresse bleibt, ändern nur mit Pro, entfernen geht; Admin kann Namen freigeben");

    // ---------- Server (pfadbasiert, wie auf der Demo) ----------
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "addr-srv-"));
    const s2 = createStore(dataDir);
    s2.createUser({ id: "u_admin", email: "admin@example.com", role: "admin", plan: "free", createdAt: Date.now() });
    s2.createUser({ id: "u_p", email: "pro@example.com", role: "user", plan: "pro", createdAt: Date.now() });
    s2.createUser({ id: "u_f", email: "free@example.com", role: "user", plan: "free", createdAt: Date.now() });
    const g2 = createGames({ store: s2, limitsFor, allow: () => true, isAdmin: () => false });
    const game = g2.publish({ id: "u_p", plan: "pro" }, html("Hunt"), { address: "hunt" });
    g2.update({ id: "u_p", plan: "pro" }, game.id, { address: "big-hunt" });
    s2.flush();
    await new Promise(r => setTimeout(r, 100));

    let { srv, B } = await startServer(dataDir); servers.push(srv);
    let r = await get(`${B}/g/big-hunt/`);
    assert.equal(r.status, 200); assert.match(await r.text(), new RegExp(`MULTIPLAYER_GAME="${game.id}"`), "Relay/Bestenliste laufen weiter über die ID");
    r = await get(`${B}/g/hunt/?room=ABCDE`);
    assert.equal(r.status, 404, "alter Name führt nicht mehr zum Spiel (nur der aktuelle Link gilt)");
    r = await get(`${B}/g/${game.id}/`);
    assert.equal(r.status, 200, "ID-Link funktioniert weiter");
    r = await get(`${B}/g/big-hunt`);
    assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/g/big-hunt/");
    r = await get(`${B}/g/nope-nope/`);
    assert.equal(r.status, 404);
    r = await fetch(`${B}/g/big-hunt/_lb/main`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(await withRun(`${B}/g/big-hunt/_lb/main`, { name: "A", score: 1 })) });
    assert.equal(r.status, 200, "Bestenliste auch über die Adresse");

    // Über die API (mit Login): Free darf nicht, Pro darf, Fehlermeldungen kommen an
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const fh = await login("free@example.com"), ph = await login("pro@example.com"), ah = await login("admin@example.com");
    const me = await (await fetch(B + "/api/me", { headers: fh })).json();
    assert.equal(me.limits.customAddress, false);
    r = await fetch(`${B}/api/games?address=my-free`, { method: "POST", headers: { ...fh, "content-type": "text/html" }, body: html("Free") });
    assert.equal(r.status, 403);
    const put = (h, id, address) => fetch(`${B}/api/games/${id}/address`, { method: "PUT", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify({ address }) });
    r = await put(ph, game.id, "www"); assert.equal(r.status, 400); assert.match((await r.json()).error, /reserved/);
    r = await put(ph, game.id, "hunt-party"); assert.equal(r.status, 200);
    const view = await r.json();
    assert.equal(view.url, `${B}/g/hunt-party/`); assert.deepEqual(view.oldAddresses, ["big-hunt", "hunt"]);
    r = await put(fh, game.id, "steal-it"); assert.equal(r.status, 404, "fremdes Spiel");
    // Admin setzt zurück: Link wird wieder die ID, alter Name leitet weiter
    r = await fetch(`${B}/api/admin/games/${game.id}`, { method: "POST", headers: { ...ah, "content-type": "application/json" }, body: JSON.stringify({ action: "reset-address", note: "test" }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).url, `${B}/g/${game.id}/`);
    r = await get(`${B}/g/hunt-party/`); assert.equal(r.status, 404, "alte Adresse nach Reset tot");
    r = await get(`${B}/g/${game.id}/`); assert.equal(r.status, 200, "ID-Link geht immer");
    // Admin macht einen Account zu Pro
    r = await fetch(`${B}/api/admin/users/u_f`, { method: "POST", headers: { ...ah, "content-type": "application/json" }, body: JSON.stringify({ action: "plan", plan: "pro" }) });
    assert.equal(r.status, 200);
    assert.equal((await (await fetch(B + "/api/me", { headers: fh })).json()).limits.customAddress, true);
    ok("Server: /g/<adresse>/, alte Namen 404 (bleiben reserviert), ID bleibt gültig, API mit Plan-Grenze, Admin-Reset und Plan setzen");
    await new Promise(r => { srv.on("exit", r); srv.kill(); }); // erst speichern lassen, dann neu starten

    // ---------- Subdomain-Modus ----------
    ({ srv, B } = await startServer(dataDir, { GAMES_ORIGIN: "http://games.test", GAME_SUBDOMAINS: "1" })); servers.push(srv);
    const H = (host) => ({ host });
    // fetch() setzt den Host-Header selbst, darum http.request
    const raw = (p, host) => new Promise((res, rej) => {
      const q = require("http").request(B + p, { headers: H(host) }, (x) => { x.resume(); res({ status: x.statusCode, headers: { get: (k) => x.headers[k] } }); });
      q.on("error", rej); q.end();
    });
    r = await raw("/", game.id + ".games.test");
    assert.equal(r.status, 200, "Spiel über <id>.games.test");
    r = await raw("/", "hunt-party.games.test");
    assert.equal(r.status, 404, "alte Subdomain führt nicht mehr zum Spiel");
    r = await raw(`/g/${game.id}/x?room=AAAAA`, "games.test");
    assert.equal(r.status, 301); assert.equal(r.headers.get("location"), `http://${game.id}.games.test/x?room=AAAAA`, "Pfad-Link auf dem Spiele-Host wechselt zur Subdomain");
    r = await raw("/multiplayer.js", game.id + ".games.test");
    assert.equal(r.status, 200, "SDK auf der Subdomain");
    r = await raw("/dashboard", game.id + ".games.test");
    assert.equal(r.status, 404, "kein Dashboard auf Spiel-Subdomains");
    r = await raw("/", "bad_name.games.test");
    assert.equal(r.status, 404);
    ok("Subdomain-Modus: <adresse>.<spiele-domain>, Weiterleitungen, SDK erreichbar, keine App-Seiten");
    console.log("Alle Adress-Tests bestanden.");
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    for (const s of servers) s.kill();
  }
})();
