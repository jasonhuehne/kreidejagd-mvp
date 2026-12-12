// Plattform-Grenzen aus lib/limits.js: Pläne, Upload-/Speichergrenzen pro Account, Relay-Raumgröße.
// Start: node test/limits.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const WebSocket = require("ws");
const { PLANS, SERVER, limitsFor, planOf, maxOverPlans, gameLimits } = require("../lib/limits");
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
    // eine Ebene tiefer (hosting.singleplayer) mitprüfen
    const flat = (o, pre = "") => Object.entries(o).flatMap(([k, v]) => v && typeof v === "object" ? flat(v, pre + k + ".") : [[pre + k, v]]);
    const proFlat = new Map(flat(PLANS.pro[group]));
    for (const [k, v] of flat(PLANS.free[group])) {
      assert.ok(typeof v === "boolean" || (Number.isFinite(v) && v > 0), `free.${group}.${k} ist eine positive Zahl oder ein Schalter`);
      assert.ok(proFlat.get(k) >= v, `pro.${group}.${k} ist nicht kleiner als free`);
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
  // Speicher pro Account: Free in Summe begrenzt, auch wenn jedes Spiel einzeln unter seiner Grenze liegt
  // (Singleplayer-Spiele à 9 × 4,5 MB = 40,5 MB, bis das Account-Budget überschritten wäre)
  const perGame = 9 * 4.5 * MB, fit = Math.floor(PLANS.free.hosting.maxAccountBytes / perGame);
  assert.ok(fit + 1 <= PLANS.free.hosting.maxGamesPerUser && perGame <= PLANS.free.hosting.singleplayer.maxGameBytes);
  const g1 = games.publish(free, chunky(9));
  for (let i = 1; i < fit; i++) games.publish(free, chunky(9));
  assert.throws(() => games.publish(free, chunky(9)), (e) => e.status === 413 && /storage/i.test(e.message));
  // Ersetzen zählt das alte Spiel nicht doppelt
  games.update(free, g1.id, { ...chunky(9), replaceAll: true });
  ok("Free: Speicher pro Account begrenzt, Aktualisieren zählt das alte Spiel nicht doppelt");

  // Grenzen hängen vom Plan ab: eine 8-MB-Datei in einem Multiplayer-Spiel geht nur mit Pro
  const MP_JOIN = "<script>Multiplayer.join()</script>";
  const huge = html(8 * MB).replace("</body>", MP_JOIN + "</body>");
  assert.throws(() => games.publish({ id: "u_free2", plan: "free" }, huge), (e) => e.status === 413);
  games.publish(pro, huge);
  ok("Pro darf größere Spiele hochladen als Free");

  // ---------- Spieltyp: Singleplayer darf größer sein als Multiplayer ----------
  const H = PLANS.free.hosting;
  for (const h of Object.values(PLANS).map(p => p.hosting)) assert.ok(gameLimits(h, "singleplayer").maxGameBytes > gameLimits(h, "multiplayer").maxGameBytes);
  // 32 MB aus 4 × 8 MB: über der Multiplayer-, unter der Singleplayer-Grenze (Free)
  const bigGame = (index) => ({ files: [{ path: "index.html", data: Buffer.from(index) },
    ...Array.from({ length: 4 }, (_, i) => ({ path: `img/${i}.png`, data: Buffer.alloc(8 * MB, i) }))] });
  assert.ok(4 * 8 * MB > H.maxGameBytes && 4 * 8 * MB < H.singleplayer.maxGameBytes);
  const solo = { id: "u_solo", plan: "free" };
  const sp = games.publish(solo, bigGame(html(10)));
  assert.equal(sp.type, "singleplayer");
  // Bestenliste allein bleibt Singleplayer
  const lb = games.publish({ id: "u_lb", plan: "free" }, bigGame(html(10).replace("</body>", "<script>Multiplayer.leaderboard('best').submit(5)</script></body>")));
  assert.equal(lb.type, "singleplayer");
  // Dasselbe Spiel mit Multiplayer ist zu groß, und die Meldung nennt beide Grenzen
  for (const code of [MP_JOIN, "<script>Multiplayer.lobby({})</script>", "<script>const r = await window.claude.use('room')</script>", "<script>room.setState({a:1})</script>"]) {
    assert.throws(() => games.publish({ id: "u_mp", plan: "free" }, bigGame(html(10).replace("</body>", code + "</body>"))),
      (e) => e.status === 413 && /multiplayer/i.test(e.message) && /singleplayer games up to 50 MB/.test(e.message), code);
  }
  // Aus Singleplayer wird per Update Multiplayer: neue (kleinere) Grenze greift
  assert.throws(() => games.update(solo, sp.id, { html: html(10).replace("</body>", MP_JOIN + "</body>") }), (e) => e.status === 413);
  // Klein genug: Multiplayer-Spiel wird als solches gespeichert
  const mp = games.publish({ id: "u_mp2", plan: "free" }, html(10).replace("</body>", MP_JOIN + "</body>"));
  assert.equal(mp.type, "multiplayer"); assert.equal(store.gameById(mp.id).type, "multiplayer");
  ok(`Spieltyp: Singleplayer bis ${H.singleplayer.maxGameBytes / MB} MB, Multiplayer bis ${H.maxGameBytes / MB} MB; Bestenliste allein = Singleplayer; Update prüft neu`);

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
  // Zu schnell gesendet: Nachrichten werden verworfen, der Absender erfährt es (höchstens alle 2 s)
  const errors = [];
  socks[0].on("message", (raw) => { const m = JSON.parse(raw); if (m.t === "error") errors.push(m); });
  for (let i = 0; i < PLANS.free.relay.burst + 20; i++) socks[0].send(JSON.stringify({ t: "msg", type: "x", d: i }));
  await new Promise(r => setTimeout(r, 300));
  assert.equal(errors.length, 1); assert.equal(errors[0].code, "too_fast"); assert.ok(errors[0].max > 0);
  ok("Relay: verworfene Nachrichten melden too_fast an den Absender (gedrosselt)");
  for (const s of socks) s.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("\nAlle Prüfungen bestanden.");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
