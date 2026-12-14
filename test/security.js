// Härtung für den Betrieb und Reconnect: Login-Bestätigung, BASE_URL-Pflicht, Admin nur per ADMIN_EMAILS,
// echte Client-IP hinter Proxy, Schutz-Header, Login-CSRF, kaputte URLs, Relay-Limits/Origin, Wiederverbinden.
// Start: node test/security.js
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const assert = require("assert");
const WebSocket = require("ws");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = { "content-type": "application/json", "x-requested-with": "app" };
const procs = [];

// Server starten; liefert { base, out() } mit der bisherigen Ausgabe (dort steht online der Login-Link)
function start(env, { waitFor = "running" } = {}) {
  const port = require("./port")();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "security-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  procs.push(srv);
  let out = "";
  srv.stdout.on("data", (d) => { out += d; });
  srv.stderr.on("data", (d) => { out += d; });
  const ready = new Promise((res, rej) => {
    srv.stdout.on("data", () => out.includes(waitFor) && res());
    srv.on("exit", (code) => rej(Object.assign(new Error("exit " + code), { code, out })));
  });
  return { base: `http://localhost:${port}`, port, out: () => out, ready, srv };
}

// Rohe HTTP-Anfrage mit frei wählbarem Host-Header (fetch erlaubt das nicht)
function raw(port, { method = "GET", path: p = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
      let data = ""; res.on("data", (c) => { data += c; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const redeem = (base, token) => fetch(base + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token }) });
const tokenOf = (link) => new URL(link).searchParams.get("token");

// WebSocket öffnen und Nachrichten mitschneiden
function wsOpen(url, headers = {}) {
  const ws = new WebSocket(url, { headers });
  ws.msgs = [];
  ws.closed = new Promise((res) => ws.on("close", (code) => res(code)));
  ws.on("message", (d) => ws.msgs.push(JSON.parse(d)));
  ws.on("error", () => {});
  ws.next = async (t, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const i = ws.msgs.findIndex((m) => m.t === t); if (i >= 0) return ws.msgs.splice(i, 1)[0]; await sleep(20); }
    return null;
  };
  return ws;
}

(async () => {
  let browser;
  try {
    // ---------- 1. Produktion ohne BASE_URL startet nicht ----------
    const bad = start({ NODE_ENV: "production" });
    const err = await bad.ready.then(() => null, (e) => e);
    assert.ok(err && err.code === 1, "Server darf ohne BASE_URL nicht starten");
    assert.match(err.out, /BASE_URL/);
    ok("Produktion ohne BASE_URL: Server startet nicht und sagt warum");

    // ---------- 2. Produktion: Login-Link, Admin, Proxy-IP, offener Test-Raum ----------
    const prodPort = require("./port")();
    const prod = start({ NODE_ENV: "production", PORT: String(prodPort), BASE_URL: `http://localhost:${prodPort}`, ADMIN_EMAILS: "boss@example.com", TRUST_PROXY: "1", ALLOW_NO_MAIL: "1" });
    await prod.ready;
    const P = `http://localhost:${prodPort}`;
    const linkFor = async (email) => {
      const before = prod.out().length;
      const r = await raw(prodPort, { method: "POST", path: "/auth/login", headers: { host: "evil.example", "content-type": "application/json", "x-forwarded-for": "10.0.0." + Math.floor(Math.random() * 200) }, body: JSON.stringify({ email }) });
      assert.equal(r.status, 200);
      assert.equal(JSON.parse(r.body).devLink, undefined, "online kein Login-Link in der Antwort");
      for (let i = 0; i < 50 && !/auth\/verify\?token=\S+/.test(prod.out().slice(before)); i++) await sleep(20);
      return prod.out().slice(before).match(/(\S+\/auth\/verify\?token=\S+)/)[1];
    };
    const first = await linkFor("first@example.com");
    assert.ok(first.startsWith(P + "/auth/verify"), "Link muss auf BASE_URL zeigen, nicht auf den Host-Header: " + first);
    ok("Host-Header einer Anfrage landet nicht im Login-Link (BASE_URL gewinnt)");

    const r1 = await redeem(P, tokenOf(first));
    const c1 = r1.headers.get("set-cookie").split(";")[0];
    assert.match(r1.headers.get("set-cookie"), /Secure/);
    const me1 = await (await fetch(P + "/api/me", { headers: { cookie: c1 } })).json();
    assert.equal(me1.isAdmin, false, "erster Account darf online nicht automatisch Admin werden");
    assert.equal((await fetch(P + "/api/admin/overview", { headers: { cookie: c1 } })).status, 403);
    const boss = await redeem(P, tokenOf(await linkFor("boss@example.com")));
    const me2 = await (await fetch(P + "/api/me", { headers: { cookie: boss.headers.get("set-cookie").split(";")[0] } })).json();
    assert.equal(me2.isAdmin, true);
    ok("Online: erster Account kein Admin, Admin nur über ADMIN_EMAILS");

    // Jede Anfrage an eine eigene Adresse: dieselbe Adresse ist zusätzlich pro Stunde begrenzt (loginMailsPerHour, Mail-Bomben)
    let mailNo = 0;
    const loginFrom = (ip) => raw(prodPort, { method: "POST", path: "/auth/login", headers: { "content-type": "application/json", "x-forwarded-for": `1.2.3.4, ${ip}` }, body: JSON.stringify({ email: `x${++mailNo}@example.com` }) });
    for (let i = 0; i < 10; i++) assert.equal((await loginFrom("203.0.113.7")).status, 200);
    assert.equal((await loginFrom("203.0.113.7")).status, 429, "11. Versuch derselben IP");
    assert.equal((await loginFrom("203.0.113.8")).status, 200, "andere IP hinter demselben Proxy ist nicht mitgesperrt");
    ok("TRUST_PROXY=1: Ratenlimit pro echter Client-IP, gefälschte Einträge links werden ignoriert");

    const lokal = wsOpen(`ws://localhost:${prodPort}/ws?room=abc`);
    assert.equal(await lokal.closed, 4004);
    ok("Online gibt es den offenen Test-Raum ohne Spiel nicht");

    // ---------- 3. Lokal: Bestätigungsseite, CSRF, Header, kaputte URLs ----------
    const dev = start({ WS_PER_IP: "6", RELAY_GRACE_MS: "1500" });
    await dev.ready;
    const B = dev.base;
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email: "jason@example.com" }) })).json();
    for (let i = 0; i < 3; i++) { // Mail-Scanner öffnet den Link vorab, mehrmals
      const g = await fetch(devLink, { redirect: "manual" });
      assert.equal(g.status, 200);
      assert.equal(g.headers.get("set-cookie"), null);
      assert.match(await g.text(), /id="signin"/);
    }
    assert.equal((await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tokenOf(devLink) }) })).status, 403, "ohne eigenen Header (fremde Seite)");
    const v = await redeem(B, tokenOf(devLink));
    assert.equal(v.status, 200);
    const cookie = v.headers.get("set-cookie").split(";")[0];
    assert.equal((await redeem(B, tokenOf(devLink))).status, 410, "Link nur einmal einlösbar");
    ok("Login-Link: Öffnen allein meldet nicht an (Mail-Scanner), erst der Klick; Login-CSRF abgewiesen");

    assert.equal((await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ email: "spam@example.com" }) })).status, 415);
    assert.equal((await fetch(B + "/auth/logout", { method: "POST", headers: { cookie } })).status, 403);
    assert.equal((await fetch(B + "/api/me", { headers: { cookie } })).status, 200, "Abmelden von fremder Seite darf nicht greifen");
    ok("Login-Mails nur per JSON (kein Formular fremder Seiten), Abmelden nur mit eigenem Header");

    for (const p of ["/", "/dashboard", "/login", "/admin", "/api/discover"]) {
      const r = await fetch(B + p);
      assert.equal(r.headers.get("x-frame-options"), "DENY", p);
      assert.match(r.headers.get("content-security-policy") || "", /frame-ancestors 'none'/, p);
    }
    assert.equal((await fetch(B + "/%E0%A4%A")).status, 400);
    assert.equal((await fetch(B + "/g/%E0%A4%A/")).status, 400);
    ok("Plattform-Seiten nicht einbettbar (Clickjacking), kaputte URLs geben 400 statt 500");

    // ---------- 4. Relay: Origin, Limits, Reconnect ----------
    const W = `ws://localhost:${dev.port}/ws`;
    const evil = wsOpen(`${W}?room=o1`, { origin: "https://evil.example" });
    assert.equal(await evil.closed, 4003);
    const sandboxed = wsOpen(`${W}?room=o1`, { origin: "null" });
    assert.ok(await sandboxed.next("welcome"));
    const own = wsOpen(`${W}?room=o1`, { origin: B });
    assert.ok(await own.next("welcome"));
    sandboxed.close(); own.close();
    await sleep(100);
    ok("Relay: fremde Webseiten abgewiesen, Sandbox-Spiele (Origin null) und eigene Domain erlaubt");

    const many = [];
    for (let i = 0; i < 7; i++) many.push(wsOpen(`${W}?room=lim${i}`));
    const codes = await Promise.race([Promise.all(many.map(async (w) => (await w.next("welcome", 1500)) ? "ok" : await w.closed)), sleep(4000).then(() => "timeout")]);
    assert.deepEqual(codes.filter((c) => c === "ok").length, 6);
    assert.ok(codes.includes(4029));
    many.forEach((w) => w.close());
    await sleep(200);
    ok("Relay: höchstens WS_PER_IP gleichzeitige Verbindungen pro IP");

    // Reconnect im Protokoll: Abbruch ohne bye -> Platz bleibt, gleiche ID mit Schlüssel
    // B erst nach A verbinden: sonst liegt A's normales "join" schon in B's Puffer und täuscht unten einen neuen Spieler vor
    const a = wsOpen(`${W}?room=re`);
    const wa = await a.next("welcome");
    const b = wsOpen(`${W}?room=re`);
    await b.next("welcome");
    a.send(JSON.stringify({ t: "presence", d: { score: 7 } }));
    await b.next("presence");
    a.terminate();
    await sleep(500);
    assert.equal(await b.next("leave", 300), null, "B darf während der Gnadenfrist kein leave sehen");
    const a2 = wsOpen(`${W}?room=re&peer=${wa.id}&key=${wa.key}`);
    const wa2 = await a2.next("welcome");
    assert.equal(wa2.resumed, true); assert.equal(wa2.id, wa.id);
    assert.equal(await b.next("join", 300), null, "B sieht keinen neuen Spieler");
    const wrong = wsOpen(`${W}?room=re&peer=${wa.id}&key=falsch`);
    const ww = await wrong.next("welcome");
    assert.equal(ww.resumed, false); assert.notEqual(ww.id, wa.id);
    wrong.send(JSON.stringify({ t: "bye" })); wrong.close();
    await b.next("leave");
    // Bewusst gehen: sofort weg
    a2.send(JSON.stringify({ t: "bye" })); a2.close();
    const left = await b.next("leave", 500);
    assert.equal(left && left.peer, wa.id);
    // Abbruch ohne Rückkehr: leave nach der Gnadenfrist (hier 1,5 s)
    const c = wsOpen(`${W}?room=re`); const wc = await c.next("welcome"); await b.next("join");
    c.terminate();
    assert.equal(await b.next("leave", 800), null);
    assert.equal((await b.next("leave", 2000) || {}).peer, wc.id);
    b.close();
    ok("Relay-Reconnect: Platz und ID bleiben, falscher Schlüssel = neuer Spieler, bye = sofort weg, sonst nach Frist");

    // SDK im Browser: Verbindung reißt ab, SDK verbindet selbst neu, gleiche ID, Mitspieler merkt nichts
    browser = await chromium.launch();
    const errors = [];
    const open = async () => {
      const page = await browser.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() => {
        const Orig = window.WebSocket; window.__socks = [];
        window.WebSocket = class extends Orig { constructor(...a) { super(...a); window.__socks.push(this); } };
      });
      await page.goto(B + "/health");
      await page.addScriptTag({ url: "/multiplayer.js" });
      await page.evaluate(async () => {
        window.__events = [];
        window.room = await Multiplayer.join({ room: "sdk1" });
        room.onPeers((l) => __events.push("peers:" + l.length), (why) => __events.push("close:" + why));
        room.onStatus((s) => __events.push("status:" + s));
        room.on("hi", (d) => __events.push("hi:" + d));
      });
      return page;
    };
    const pa = await open(), pb = await open();
    await pa.waitForFunction(() => room.peers().length === 1);
    const idBefore = await pa.evaluate(() => room.me.id);
    await pa.evaluate(() => { room.presence({ score: 3 }); __socks.at(-1).close(); room.send("hi", "aus-der-pause"); });
    await pa.waitForFunction(() => __events.includes("status:reconnecting") && room.status === "connected", null, { timeout: 8000 });
    assert.equal(await pa.evaluate(() => room.me.id), idBefore);
    await pb.waitForFunction(() => __events.includes("hi:aus-der-pause"), null, { timeout: 3000 });
    assert.equal(await pb.evaluate(() => room.peers().length), 1);
    assert.ok(!(await pb.evaluate(() => __events.includes("peers:0"))), "B darf A nie verlieren");
    ok("SDK: Abbruch -> „reconnecting“ -> wieder verbunden, gleiche ID, Nachricht aus der Pause kommt an");
    await pa.evaluate(() => room.leave());
    await pb.waitForFunction(() => room.peers().length === 0, null, { timeout: 1000 });
    assert.ok(await pa.evaluate(() => __events.includes("close:left")));
    ok("SDK: leave() meldet sofort ab");
    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");

    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    for (const p of procs) p.kill();
  }
})();
