// Kennzahlen für Beta/Investoren (lib/metrics.js, Admin > Overview "Beta metrics").
// Start: node test/metrics.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");
const { createMetrics } = require("../lib/metrics");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };
const DAY = 86400000;
const GAME = "<!doctype html><title>Duel</title><body><script>Multiplayer.join().then(r => Multiplayer.lobby(r));</script></body>";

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
    // ---------- Einheit: aktive Tage, Multiplayer beim ersten Versuch, Prompt bis Link, Wiederkehr ----------
    {
      const s = createStore(fs.mkdtempSync(path.join(os.tmpdir(), "metrics-u-")));
      let t = Date.UTC(2026, 11, 1, 10);
      const m = createMetrics({ store: s, now: () => t });
      s.createUser({ id: "u_a", email: "a@example.com", role: "user", plan: "free", createdAt: t });
      s.createUser({ id: "u_b", email: "b@example.com", role: "user", plan: "pro", createdAt: t, referredBy: "g1" });
      s.createUser({ id: "u_t", email: "t@test.invalid", role: "user", plan: "free", createdAt: t, test: true });
      m.seen(s.userById("u_a")); m.seen(s.userById("u_a"));
      assert.deepEqual(s.userById("u_a").activeDays, ["2026-12-01"], "einmal pro Tag");
      m.guide(s.userById("u_a"));
      t += 12 * 60000;
      s.putGame({ id: "g1", ownerId: "u_a", title: "A", visibility: "public", type: "multiplayer", via: "mcp", versions: 1, views: 3, createdAt: t, updatedAt: t }, new Map([["index.html", Buffer.from("x")]]));
      m.published(s.userById("u_a"), s.gameById("g1"));
      assert.equal(s.gameById("g1").buildMs, 12 * 60000, "Prompt bis Link");
      assert.equal(s.userById("u_a").guideAt, null, "Startpunkt verbraucht");
      s.putGame({ id: "g2", ownerId: "u_b", title: "B", visibility: "public", type: "multiplayer", via: "dashboard", versions: 3, views: 0, createdAt: t, updatedAt: t }, new Map([["index.html", Buffer.from("x")]]));
      m.joined("g1", 1); m.joined("g1", 2); m.joined("g1", 3);
      m.joined("g2", 2);
      assert.equal(s.gameById("g1").firstMultiVersion, 1); assert.equal(s.gameById("g1").joinsTotal, 3);
      assert.equal(s.gameById("g2").firstMultiVersion, 3);
      t += 8 * DAY; m.seen(s.userById("u_a"));
      const x = m.summary();
      assert.equal(x.accounts.total, 2, "Test-Accounts zählen nicht");
      assert.equal(x.accounts.creators, 2);
      assert.deepEqual(x.games.via, { mcp: 1, dashboard: 1, api: 0, unknown: 0 });
      assert.equal(x.multiplayer.running, 2); assert.equal(x.multiplayer.firstTry, 1); assert.equal(x.multiplayer.pctFirstTry, 50);
      assert.equal(x.promptToLink.medianMs, 12 * 60000);
      assert.equal(x.referral.accounts, 1);
      assert.deepEqual(x.retention.d7, { of: 2, back: 1, pct: 50 });
      assert.equal(x.pro.accounts, 1); assert.equal(x.pro.pctOfCreators, 50);
      assert.equal(x.games.joins, 4); assert.equal(x.games.plays, 3);
      ok("Einheit: aktive Tage, erster Versuch, Prompt bis Link, Wiederkehr, Pro-Anteil");
    }

    // ---------- Server: Herkunft beim Anmelden, Quelle beim Hochladen, Admin-Karte ----------
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "metrics-"));
    const s = createStore(dataDir);
    s.createUser({ id: "u_adm", email: "admin@example.com", role: "admin", plan: "free", createdAt: Date.now() - 2 * DAY });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const login = async (email, ref) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email, ref }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const adm = await login("admin@example.com");
    const r = await fetch(B + "/api/games", { method: "POST", headers: { ...adm, "content-type": "text/html" }, body: GAME });
    assert.equal(r.status, 201);
    const g = await r.json();
    await login("neu@example.com", g.id);
    await login("auch-neu@example.com", "gibt-es-nicht");
    await fetch(B + `/api/make/${g.id}`);
    const m = await (await fetch(B + "/api/admin/metrics", { headers: adm })).json();
    assert.equal(m.accounts.total, 3);
    assert.equal(m.referral.accounts, 1, "nur echte Spiele zählen als Herkunft");
    assert.equal(m.referral.makeViews, 1);
    assert.equal(m.games.via.dashboard, 1);
    assert.equal(m.accounts.active7, 1, "Admin war aktiv");
    assert.equal((await fetch(B + "/api/admin/metrics", { headers: (await login("neu@example.com")) })).status, 403, "nur Admins");
    ok("Server: ref beim Anmelden, via dashboard, /make zählt, nur Admins");

    // Game settings: welche Werte sich ändern, welche Funktionen an/aus gehen, woher, Spiele mit eigenen Werten
    const patch = (body) => fetch(B + "/api/games/" + g.id, { method: "PATCH", headers: { ...adm, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await patch({ settings: { chat: "off" } })).status, 200);
    assert.equal((await patch({ settings: { chat: "off", players: { min: 2, max: 4 }, afterStart: "open" } })).status, 200);
    assert.equal((await patch({ settings: { chat: "off", players: { min: 2, max: 4 }, afterStart: "open" } })).status, 200, "ohne Änderung zählt nichts");
    let st = (await (await fetch(B + "/api/admin/metrics", { headers: adm })).json()).settings;
    assert.equal(st.saves, 2); assert.deepEqual(st.source, { dashboard: 2 });
    assert.deepEqual(st.switches, { chat: { on: 0, off: 1 }, lateJoin: { on: 1, off: 0 } });
    assert.deepEqual(st.keys.find((k) => k.key === "chat"), { key: "chat", changes: 1, games: 1 });
    assert.equal(st.gamesWithSettings, 1); assert.equal(st.ofMultiplayer, 1);
    await patch({ settings: null });
    st = (await (await fetch(B + "/api/admin/metrics", { headers: adm })).json()).settings;
    assert.equal(st.resets, 1); assert.equal(st.gamesWithSettings, 0);
    assert.deepEqual(st.switches.chat, { on: 1, off: 1 });
    await patch({ settings: { kidSafe: true } });
    ok("Game settings: Änderungen je Einstellung, Funktionen an/aus, Zurücksetzen, Spiele mit eigenen Werten");

    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const ctx = await browser.newContext();
    const [name, value] = adm.cookie.split("=");
    await ctx.addCookies([{ name, value, url: B }]);
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(B + "/admin");
    await page.waitForSelector("#metrics .metric");
    assert.ok(/accounts that came from a game/.test(await page.textContent("#metrics")));
    await page.waitForSelector("#gsKeys td");
    assert.match(await page.textContent("#gsKeys"), /Kid-safe chat\s*1\s*1/);
    assert.match(await page.textContent("#gsMetrics"), /Chat 1 on \/ 1 off/);
    // Herkunft über die Spiel-Leiste: ?ref landet in sessionStorage und geht beim Anmelden mit
    const anon = await (await browser.newContext()).newPage();
    await anon.goto(B + `/?ref=${g.id}`);
    assert.equal(await anon.evaluate(() => sessionStorage.getItem("ref")), g.id);
    assert.deepEqual(errors, []);
    ok("Admin: Karte Beta metrics; ?ref wird für den Tab gemerkt");

    console.log("\nAlle Kennzahlen-Tests bestanden.");
  } catch (e) {
    console.error("✗", e && e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
