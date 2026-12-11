// Plattform-Grenzen aus lib/limits.js: Pläne, Upload-/Speichergrenzen pro Account, Relay-Raumgröße.
// Start: node test/limits.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const WebSocket = require("ws");
const { PLANS, SERVER, limitsFor, planOf, maxOverPlans } = require("../lib/limits");
const { createStore } = require("../lib/store");
const { createGames } = require("../lib/games");
const { attachRelay } = require("../lib/relay");

const ok = (m) => console.log("✓", m);
const MB = 1024 * 1024;

(async () => {
  // ---------- lib/limits.js selbst ----------
  assert.deepEqual(Object.keys(PLANS).sort(), ["free", "pro"]);
  for (const group of Object.keys(PLANS.free)) {
    assert.deepEqual(Object.keys(PLANS.pro[group]).sort(), Object.keys(PLANS.free[group]).sort(), `pro.${group} hat dieselben Schlüssel wie free`);
    for (const [k, v] of Object.entries(PLANS.free[group])) {
      assert.ok(typeof v === "boolean" || (Number.isFinite(v) && v > 0), `free.${group}.${k} ist eine positive Zahl oder ein Schalter`);
      assert.ok(PLANS.pro[group][k] >= v, `pro.${group}.${k} ist nicht kleiner als free`);
    }
  }
  assert.equal(planOf(undefined), "free"); assert.equal(planOf("gold"), "free"); assert.equal(planOf("__proto__"), "free");
  assert.equal(limitsFor("pro").plan, "pro");
  assert.equal(limitsFor().relay.maxPerIp, SERVER.maxPerIp);
  assert.ok(Object.isFrozen(PLANS.free.relay) && Object.isFrozen(SERVER));
  assert.throws(() => { "use strict"; limitsFor().hosting.maxFiles = 1e9; });
  assert.equal(maxOverPlans("hosting", "maxGameBytes"), PLANS.pro.hosting.maxGameBytes);
  ok("limits.js: zwei Pläne mit gleichen Schlüsseln, Pro nie kleiner, unbekannter Plan = Free, nicht veränderbar");

  // ---------- Upload-Grenzen pro Account ----------
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "limits-"));
  const store = createStore(dir);
  const games = createGames({ store, limitsFor, allow: () => true });
  const html = (n) => `<!doctype html><html><head><title>T</title></head><body>${"x".repeat(n)}</body></html>`;
  const free = { id: "u_free", plan: "free" }, pro = { id: "u_pro", plan: "pro" };

  // Spiel aus index.html + n Dateien à 4,5 MB (unter der Dateigrenze von Free)
  const chunky = (n) => ({ files: [{ path: "index.html", data: Buffer.from(html(10)) },
    ...Array.from({ length: n }, (_, i) => ({ path: `snd/${i}.mp3`, data: Buffer.alloc(4.5 * MB, i) }))] });
  // Speicher pro Account: Free 50 MB in Summe, auch wenn jedes Spiel unter 20 MB liegt (3 × 18 MB = 54 MB)
  const g1 = games.publish(free, chunky(4));
  games.publish(free, chunky(4));
  assert.throws(() => games.publish(free, chunky(4)), (e) => e.status === 413 && /storage/i.test(e.message));
  // Ersetzen zählt das alte Spiel nicht doppelt
  games.update(free, g1.id, { ...chunky(4), replaceAll: true });
  ok("Free: Speicher pro Account begrenzt, Aktualisieren zählt das alte Spiel nicht doppelt");

  // Grenzen hängen vom Plan ab: eine 8-MB-Datei geht nur mit Pro
  const huge = html(8 * MB);
  assert.throws(() => games.publish({ id: "u_free2", plan: "free" }, huge), (e) => e.status === 413);
  games.publish(pro, huge);
  ok("Pro darf größere Spiele hochladen als Free");

  // Anzahl Spiele pro Account
  const many = { id: "u_many", plan: "free" };
  for (let i = 0; i < PLANS.free.hosting.maxGamesPerUser; i++) games.publish(many, html(10));
  assert.throws(() => games.publish(many, html(10)), (e) => e.status === 403);
  ok(`Free: höchstens ${PLANS.free.hosting.maxGamesPerUser} Spiele pro Account`);
  store.flush && store.flush();

  // ---------- Relay: Raumgröße kommt aus limits.js ----------
  const server = http.createServer();
  attachRelay(server, { limits: { ...limitsFor().relay, maxPerIp: 1000, connectsPerMin: 1000 } });
  await new Promise(r => server.listen(0, r));
  const url = `ws://localhost:${server.address().port}/ws?game=g1&room=r1`;
  const open = () => new Promise((res) => {
    const ws = new WebSocket(url);
    ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.t === "welcome") res({ ws, ok: true }); });
    ws.on("close", (code) => res({ ws, ok: false, code }));
  });
  const max = PLANS.free.relay.maxPlayersPerRoom, socks = [];
  for (let i = 0; i < max; i++) { const r = await open(); assert.ok(r.ok, `Spieler ${i + 1} kommt rein`); socks.push(r.ws); }
  const extra = await open();
  assert.equal(extra.ok, false); assert.equal(extra.code, 4001);
  ok(`Relay: Free-Raum voll bei ${max} Spielern (Close-Code 4001)`);
  for (const s of socks) s.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("\nAlle Prüfungen bestanden.");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
