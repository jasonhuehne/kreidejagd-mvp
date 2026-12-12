// Sicherheit und Datenschutz im Konto: Schutz gegen Missbrauch der Meldefunktion, Geräte (Sitzungen)
// verwalten, Daten exportieren, Account löschen, Mailversand in Produktion Pflicht.
// Start: node test/konto.js
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const assert = require("assert");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const H = { "x-requested-with": "app", "content-type": "application/json" };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ---------- 1. Meldefunktion: Missbrauchsschutz (ohne Server, direkt am Modul) ----------
function reportAbuse() {
  const { createStore } = require("../lib/store");
  const { createModeration } = require("../lib/moderation");
  const store = createStore(tmp("konto-mod-"), { onError: (e) => { throw e; } });
  const mod = createModeration({ store, log: () => {} });
  const old = Date.now() - 3 * 86400000;
  const owner = store.createUser({ id: "u_owner", email: "owner@x.example", createdAt: old });
  const veteran = (i) => store.createUser({ id: "u_v" + i, email: `v${i}@x.example`, createdAt: old });
  const fresh = (i) => store.createUser({ id: "u_f" + i, email: `f${i}@x.example`, createdAt: Date.now() });
  const game = (id) => { store.putGame({ id, title: id, ownerId: owner.id, visibility: "public", status: "active", createdAt: Date.now() }, new Map([["index.html", Buffer.from("<p>hi</p>")]])); return store.gameById(id); };
  const rep = (g, key) => mod.report({ game: store.gameById(g.id), reason: "other", text: "", reporterKey: key });
  const status = (g) => store.gameById(g.id).status;

  const s = mod.settings();
  assert.equal(s.autoHideAt, 5); assert.equal(s.minSignedIn, 1); assert.equal(s.reporterMinAgeHours, 24); assert.equal(s.ignoreAfterDismissed, 3); assert.equal(s.protectDaysAfterReview, 7);

  // a) Nur anonyme Meldungen (wechselnde IPs): nie automatisch offline, aber Admin bekommt Bescheid
  const a = game("ganon");
  let r;
  for (let i = 0; i < 14; i++) r = rep(a, "ip:10.0.0." + i);
  assert.equal(r.weight, 7); assert.equal(status(a), "active");
  assert.ok(store.notifications().some(n => n.gameId === a.id && /stays online/.test(n.text)), "Hinweis statt offline");
  ok("14 anonyme Meldungen (7 Punkte): Spiel bleibt online, Admin bekommt Hinweis");

  // b) Frische Wegwerf-Accounts zählen nur ½ und nicht als vertrauenswürdig; der Ersteller zählt gar nicht
  const b = game("gfresh");
  for (let i = 0; i < 9; i++) r = rep(b, "u:" + fresh(i).id);
  r = rep(b, "u:" + owner.id);
  assert.equal(r.weight, 4.5); assert.equal(status(b), "active");
  assert.equal(store.allReports().find(x => x.gameId === b.id && x.reporterUser === owner.id).weightWhy, "owner");
  ok("Neue Accounts zählen ½, eigene Meldung des Erstellers 0: Spiel bleibt online");

  // c) Ältere Accounts zählen 1 und reichen zusammen mit anderen für „offline“
  r = rep(b, "u:" + veteran(1).id);
  assert.equal(r.weight, 5.5); assert.equal(r.hidden, true); assert.equal(status(b), "review");
  ok("Mit einem vertrauenswürdigen Melder und 5 Punkten: automatisch offline");

  // d) Nach Freigabe durch den Admin: 7 Tage Schutz, nur Hinweis
  const c = game("gprot");
  store.updateGame(c.id, { reviewedAt: Date.now() });
  for (let i = 10; i < 16; i++) r = rep(c, "u:" + veteran(i).id);
  assert.equal(r.weight, 6); assert.equal(r.hidden, false); assert.equal(status(c), "active");
  store.updateGame(c.id, { reviewedAt: Date.now() - 8 * 86400000 });
  r = rep(c, "u:" + veteran(16).id);
  assert.equal(r.hidden, true);
  ok("Nach Freigabe 7 Tage nur Hinweis, danach wieder automatisch offline");

  // e) Melder, deren Meldungen 3× abgewiesen wurden, zählen nicht mehr
  const troll = veteran(99);
  for (const id of ["gt1", "gt2", "gt3"]) { const g = game(id); const x = rep(g, "u:" + troll.id).report; store.updateReport(x.id, { status: "dismissed" }); }
  const d = game("gt4");
  r = rep(d, "u:" + troll.id);
  assert.equal(r.weight, 0);
  assert.equal(store.reportById(r.report.id).weightWhy, "dismissed");
  ok("Melder mit 3 abgewiesenen Meldungen zählt nicht mehr");

  // f) Alles einstellbar: ohne Pflicht-Melder und ohne Mindestalter wieder wie früher
  store.updateSettings({ minSignedIn: 0, reporterMinAgeHours: 0, autoHideAt: 3 });
  const e = game("gloose");
  for (let i = 0; i < 6; i++) r = rep(e, "ip:10.1.0." + i);
  assert.equal(r.hidden, true);
  ok("Grenzen im Admin änderbar (0 = Regel aus)");
  store.close();
}

// ---------- 2. Server: Geräte, Export, Löschen ----------
function start(env = {}) {
  const port = require("./port")();
  const dataDir = tmp("konto-test-");
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  srv.stdout.on("data", (d) => { out += d; }); srv.stderr.on("data", (d) => { out += d; });
  const ready = new Promise((res, rej) => {
    srv.stdout.on("data", () => out.includes("running") && res());
    srv.on("exit", (code) => rej(Object.assign(new Error("exit " + code), { code, out: () => out })));
  });
  return { base: `http://localhost:${port}`, srv, ready, out: () => out, dataDir };
}

async function server() {
  const s = start();
  await s.ready;
  const B = s.base;
  const login = async (email, ua) => {
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: { ...H, "user-agent": ua }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    return v.headers.get("set-cookie").split(";")[0];
  };
  const call = (cookie, p, method = "GET", body) => fetch(B + p, { method, headers: { ...H, cookie }, body: body ? JSON.stringify(body) : undefined });
  try {
    const admin = await login("boss@example.com", "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0");
    const pc = await login("mia@example.com", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36");
    const phone = await login("mia@example.com", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1");
    const tablet = await login("mia@example.com", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36");

    // Geräte-Liste
    let list = (await (await call(pc, "/api/me/sessions")).json()).sessions;
    assert.equal(list.length, 3);
    assert.deepEqual(list.map(x => x.device).sort(), ["Chrome on Android", "Chrome on Windows", "Safari on iOS"]);
    assert.ok(list[0].current && list[0].device === "Chrome on Windows", "eigenes Gerät steht oben");
    assert.ok(list.every(x => /^[a-f0-9]{16}$/.test(x.id) && x.createdAt && x.seenAt));
    ok("Geräte-Liste: 3 Sitzungen mit Browser/System, aktuelles Gerät markiert");

    // Ein Gerät abmelden
    const tab = list.find(x => x.device === "Chrome on Android");
    assert.equal((await call(pc, `/api/me/sessions/${tab.id}`, "DELETE")).status, 200);
    assert.equal((await call(tablet, "/api/me")).status, 401);
    assert.equal((await call(pc, `/api/me/sessions/${tab.id}`, "DELETE")).status, 404);
    // Fremde Sitzung lässt sich nicht abmelden
    const adminSes = (await (await call(admin, "/api/me/sessions")).json()).sessions[0];
    assert.equal((await call(pc, `/api/me/sessions/${adminSes.id}`, "DELETE")).status, 404);
    assert.equal((await call(admin, "/api/me")).status, 200);
    ok("Einzelnes Gerät abgemeldet, fremde Sitzungen bleiben unberührt");

    // Alle anderen abmelden
    const r = await (await call(pc, "/api/me/sessions/sign-out-others", "POST")).json();
    assert.equal(r.ended, 1); assert.equal(r.sessions.length, 1);
    assert.equal((await call(phone, "/api/me")).status, 401);
    assert.equal((await call(pc, "/api/me")).status, 200);
    ok("„Sign out all other devices“: Handy abgemeldet, dieses Gerät bleibt");

    // Nicht per API-Schlüssel und nicht ohne eigenen Header
    const key = (await (await call(pc, "/api/key", "POST")).json()).apiKey;
    for (const p of ["/api/me/sessions", "/api/me/export"]) assert.equal((await fetch(B + p, { headers: { authorization: "Bearer " + key } })).status, 403, p);
    assert.equal((await fetch(B + "/api/me/delete", { method: "POST", headers: { cookie: pc, "content-type": "application/json" }, body: JSON.stringify({ confirm: "mia@example.com" }) })).status, 403, "CSRF-Schutz");
    ok("Geräte, Export und Löschen nur im Browser (nicht per API-Schlüssel, nicht von fremden Seiten)");

    // Spiel hochladen, kommentieren
    const up = await (await fetch(B + "/api/games?title=Mia%20Game", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: "<!doctype html><title>Mia Game</title><p>Hallo Mia</p>" })).json();
    assert.ok(up.id);
    assert.equal((await fetch(B + `/g/${up.id}/`)).status, 200);

    // Export
    const ex = await call(pc, "/api/me/export");
    assert.equal(ex.status, 200);
    assert.match(ex.headers.get("content-disposition"), /attachment; filename="hostjam-export-\d{4}-\d\d-\d\d\.tar\.gz"/);
    const tar = zlib.gunzipSync(Buffer.from(await ex.arrayBuffer()));
    const names = []; let off = 0, accountJson = null, gameFile = null;
    while (off + 512 <= tar.length) {
      const h = tar.subarray(off, off + 512);
      if (h.every(b => b === 0)) break;
      const name = h.subarray(0, 100).toString().replace(/\0.*$/s, "");
      const size = parseInt(h.subarray(124, 136).toString().replace(/\0.*$/s, "").trim(), 8);
      const body = tar.subarray(off + 512, off + 512 + size);
      names.push(name);
      if (name.endsWith("account.json")) accountJson = JSON.parse(body.toString());
      if (name === `hostjam-export/games/${up.id}/index.html`) gameFile = body.toString();
      off += 512 + Math.ceil(size / 512) * 512;
    }
    assert.ok(names.includes("hostjam-export/README.txt"), names.join(","));
    assert.equal(accountJson.account.email, "mia@example.com");
    assert.equal(accountJson.games.length, 1); assert.equal(accountJson.games[0].title, "Mia Game");
    assert.equal(accountJson.sessions.length, 1);
    assert.ok(accountJson.activity.some(a => a.action === "login"));
    assert.match(gameFile, /Hallo Mia/);
    ok("Datenexport: tar.gz mit account.json (Konto, Spiele, Geräte, Aktivität) und den Spieldateien");

    // Löschen: falsche Bestätigung, Admin aus ADMIN_EMAILS nicht, dann richtig
    assert.equal((await call(pc, "/api/me/delete", "POST", { confirm: "falsch@example.com" })).status, 400);
    const del = await call(pc, "/api/me/delete", "POST", { confirm: " MIA@example.com " });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).games, 1);
    assert.match(String(del.headers.get("set-cookie")), /sid=;/);
    assert.equal((await call(pc, "/api/me")).status, 401);
    assert.equal((await fetch(B + `/g/${up.id}/`)).status, 404);
    assert.equal((await fetch(B + "/api/games", { headers: { authorization: "Bearer " + key } })).status, 401, "API-Schlüssel ungültig");
    const audit = await (await call(admin, "/api/admin/audit?limit=500")).json();
    const text = JSON.stringify(audit);
    assert.ok(!text.includes("mia@example.com"), "E-Mail aus dem Protokoll entfernt");
    assert.ok(text.includes("account-delete"));
    const users = (await (await call(admin, "/api/admin/users")).json()).users;
    assert.ok(!users.some(u => u.email === "mia@example.com"));
    // Neu anmelden geht wieder, als frischer Account
    const again = await login("mia@example.com", "Firefox/130.0");
    const me = await (await call(again, "/api/me")).json();
    assert.equal(me.email, "mia@example.com");
    ok("Account löschen: Bestätigung per E-Mail, Spiele/Sitzungen/Schlüssel weg, E-Mail aus dem Protokoll, Neuanmeldung = neuer Account");
  } finally { s.srv.kill(); }
}

// ---------- 3. Mailversand in Produktion Pflicht ----------
async function mailRequired() {
  const s = start({ NODE_ENV: "production", BASE_URL: "https://lobbly.example", RESEND_API_KEY: "" });
  const err = await s.ready.then(() => null, (e) => e);
  assert.ok(err && err.code === 1, "ohne RESEND_API_KEY startet Produktion nicht");
  assert.match(err.out(), /RESEND_API_KEY/);
  const t = start({ NODE_ENV: "production", BASE_URL: "https://lobbly.example", RESEND_API_KEY: "", ALLOW_NO_MAIL: "1" });
  await t.ready;
  assert.match(t.out(), /ALLOW_NO_MAIL/);
  t.srv.kill();
  ok("Produktion ohne Mailversand startet nicht (Ausnahme nur mit ALLOW_NO_MAIL=1)");
}

(async () => {
  reportAbuse();
  await server();
  await mailRequired();
  console.log("\nKonto-Tests bestanden.");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
