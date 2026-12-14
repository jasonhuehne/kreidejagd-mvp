// Missbrauchs-Check: startet eine lokale Hostjam-Kopie und versucht wie ein Angreifer, Grenzen zu umgehen und die
// Plattform zu fluten. Meldet pro Versuch, ob die Plattform hält (✓), ob etwas durchrutscht (✗ LÜCKE) oder ob es ein
// bekanntes, bewusst offenes Restrisiko ist (~). Anleitung für eigene Tests von Hand: docs/missbrauch-testen.md
//
//   node scripts/missbrauch.js              alle Bereiche
//   node scripts/missbrauch.js flut sandbox nur diese Bereiche (fehler, flut, grenzen, bestenliste, konten, sandbox)
//   npm run missbrauch                      dasselbe wie der erste Aufruf
//
// Läuft nur gegen eine eigene, frische Kopie (eigener Ordner für Daten, eigener Port), nie gegen die Online-Version.
// TRUST_PROXY=1 wie auf Fly: so kann das Skript über X-Forwarded-For viele verschiedene Spieler-IPs vortäuschen.
// Alle Grenzen liest es aus lib/limits.js (Free-Plan, wie in der Beta). Exit-Code 1, sobald eine Lücke gefunden wurde.
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const WebSocket = require("ws");
const { PLANS, SERVER, COMMUNITY } = require("../lib/limits");
const { createClientInfo } = require("../lib/net");

const ROOT = path.join(__dirname, "..");
const FREE = PLANS.free;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AREAS = { fehler: "1 Fehler-Spam", flut: "2 Nachrichten-Flut", grenzen: "3 Limits umgehen", bestenliste: "4 Bestenliste fälschen", konten: "5 Konten, Uploads, Meldungen", sandbox: "6 Sandbox-Ausbruch" };

// ---------- Ergebnisse ----------
const results = [];
let currentArea = "";
async function check(name, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = { ok: false, detail: "Test selbst fehlgeschlagen: " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e) }; }
  if (typeof r === "boolean") r = { ok: r };
  const kind = r.known ? "known" : r.ok ? "ok" : "gap";
  results.push({ area: currentArea, name, kind, detail: r.detail || "" });
  console.log(`  ${kind === "ok" ? "✓" : kind === "known" ? "~" : "✗ LÜCKE:"} ${name}${r.detail ? `  (${r.detail})` : ""}`);
}

// ---------- Server und Helfer ----------
let BASE, WS_BASE, srv;
let ipNo = 0;
const newIp = () => { ipNo++; return `10.${(ipNo >> 16) & 255}.${(ipNo >> 8) & 255}.${ipNo & 255}`; }; // jede Probe ihre eigene "IP"

async function startServer() {
  const port = process.env.PORT_MISSBRAUCH ? Number(process.env.PORT_MISSBRAUCH) : require("../test/port")();
  BASE = `http://localhost:${port}`; WS_BASE = `ws://localhost:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "missbrauch-"));
  const env = { ...process.env, PORT: String(port), DATA_DIR: dataDir, QUIET: "1", TRUST_PROXY: "1", NODE_ENV: "development" };
  for (const k of ["BASE_URL", "APP_ORIGIN", "GAMES_ORIGIN", "RESEND_API_KEY", "ADMIN_EMAILS", "S3_BUCKET"]) delete env[k];
  srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("Server startet nicht")), 20000);
    srv.stdout.on("data", (d) => { if (String(d).includes("running")) { clearTimeout(t); res(); } });
    srv.on("exit", (c) => { crashed = true; rej(new Error("Server beendet mit " + c)); });
  });
  return dataDir;
}

const H = (ip, extra = {}) => ({ "x-forwarded-for": ip, ...extra });
async function req(method, p, { ip = newIp(), body, headers = {}, raw } = {}) {
  const h = H(ip, headers);
  let b = raw;
  if (body !== undefined) { b = JSON.stringify(body); h["content-type"] = h["content-type"] || "application/json"; }
  let r;
  try { r = await fetch(BASE + p, { method, headers: h, body: b, redirect: "manual" }); }
  catch (e) { if (!(await alive())) throw new Error("Server ist abgestürzt"); return { status: 0, data: null, headers: new Headers() }; } // Server hat die Verbindung abgebrochen (z. B. Anfrage zu groß)
  let data = null;
  const text = await r.text();
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}

// Läuft der Server noch? (eigener Prozess, deshalb über die Exit-Meldung)
let crashed = false;
const alive = async () => { await sleep(50); return !crashed; };

// Konto anlegen (Login-Link im Dev-Modus direkt in der Antwort) und API-Schlüssel holen
async function signUp(email) {
  const ip = newIp();
  const l = await req("POST", "/auth/login", { ip, body: { email } });
  if (!l.data || !l.data.devLink) throw new Error("Login fehlgeschlagen: " + JSON.stringify(l.data));
  const u = new URL(l.data.devLink);
  const r = await fetch(BASE + "/auth/verify", { method: "POST", headers: H(ip, { "content-type": "application/json", "x-requested-with": "app" }), body: JSON.stringify({ token: u.searchParams.get("token"), next: u.searchParams.get("next") }) });
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const k = await req("POST", "/api/key", { ip, headers: { cookie, "x-requested-with": "app" } });
  return { email, cookie, apiKey: k.data.apiKey, auth: { authorization: "Bearer " + k.data.apiKey } };
}
async function publish(user, html, { ip, title } = {}) {
  const r = await req("POST", "/api/games" + (title ? "?title=" + encodeURIComponent(title) : ""), { ip, body: { html }, headers: user.auth });
  return r;
}

// WebSocket öffnen: wartet auf welcome oder Schließen. ws.msgs sammelt alles, ws.closeCode den Grund.
function connect(gameId, { room = "R1", ip = newIp(), as, name, extra = "" } = {}) {
  return new Promise((res) => {
    const q = new URLSearchParams({ game: gameId, room });
    if (as) q.set("as", as);
    if (name) q.set("name", name);
    const ws = new WebSocket(`${WS_BASE}/ws?${q}${extra}`, { headers: H(ip) });
    ws.msgs = [];
    let done = false;
    const finish = () => { if (!done) { done = true; res(ws); } };
    ws.on("message", (d) => { let m; try { m = JSON.parse(d); } catch { return; } ws.msgs.push(m); if (m.t === "welcome") { ws.welcome = m; finish(); } });
    ws.on("close", (code) => { ws.closeCode = code; finish(); });
    ws.on("error", () => finish());
    setTimeout(finish, 5000);
  });
}
const opened = (ws) => !!ws.welcome && ws.readyState === WebSocket.OPEN;
const sendJ = (ws, o) => { if (ws.readyState === WebSocket.OPEN) ws.send(typeof o === "string" ? o : JSON.stringify(o)); };
// Sauber gehen ({t:"bye"}), sonst hält der Relay den Platz 20 s für ein Wiederverbinden frei und die Räume bleiben belegt
const closeAll = async (list) => { for (const w of list) try { if (w.readyState === WebSocket.OPEN) { w.send(JSON.stringify({ t: "bye" })); w.close(); } else w.terminate(); } catch { /* egal */ } await sleep(150); };
const count = (ws, pred) => ws.msgs.filter(pred).length;

// Testspiel: nutzt alle Bausteine (sonst sperrt der Server sie mit "not_used")
const MP_GAME = (title = "Abuse Probe") => `<!doctype html><html><head><title>${title}</title></head><body><p id="out">ok</p>
<script>
Multiplayer.join().then((room) => {
  room.chat.send("hi"); room.setState({ a: 1 }); room.submit("answer", 1); room.setSecret("x", 1);
  if (room.isHost) room.kick("x");
});
Multiplayer.leaderboard("main").submit(1);
</script></body></html>`;
const SP_GAME = `<!doctype html><html><head><title>Solo Probe</title></head><body><script>Multiplayer.leaderboard("main").submit(1);</script></body></html>`;

// ---------- 1 Fehler-Spam ----------
async function areaFehler(ctx) {
  const { owner, gameId } = ctx;
  const errs = async () => (await req("GET", `/api/games/${gameId}/errors`, { headers: owner.auth })).data.errors;
  const report = (ip, message, extra = {}) => req("POST", `/g/${gameId}/_err`, { ip, raw: JSON.stringify({ message, source: `/g/${gameId}/index.html`, line: 1, ...extra }), headers: { "content-type": "text/plain" } });

  await check("Echter Fehler wird angenommen", async () => {
    for (let i = 0; i < 5; i++) await report(newIp(), "TypeError: real bug", { line: 42 });
    const real = (await errs()).find((e) => e.message === "TypeError: real bug");
    return { ok: !!real && real.count === 5, detail: real ? `${real.count}× gezählt` : "nicht gefunden" };
  });
  await check("Gefälschte Meldung als \"aus dem Testlauf\" zählt nicht als Test", async () => {
    await report(newIp(), "Error: fake test", { line: 77, test: true });
    await report(newIp(), "Error: fake test", { line: 77, test: { room: "ABCDE", token: "forged" } });
    const g = (await errs()).find((e) => e.message === "Error: fake test");
    return { ok: !!g && g.test === 0, detail: g ? `${g.test} von ${g.count} als Test gezählt` : "nicht gefunden" };
  });
  await check("Eine IP kann nicht unbegrenzt Fehler melden (20 pro Minute)", async () => {
    const ip = newIp();
    for (let i = 0; i < 60; i++) await report(ip, "Error: spam same ip", { line: 7 });
    const g = (await errs()).find((e) => e.message === "Error: spam same ip");
    return { ok: !!g && g.count <= 20, detail: `${g ? g.count : 0} von 60 angenommen` };
  });
  await check("Riesige Fehlermeldung wird gekürzt bzw. abgewiesen", async () => {
    await report(newIp(), "X".repeat(100000));
    await report(newIp(), "Y".repeat(3000));
    const l = await errs();
    const big = l.find((e) => e.message.startsWith("YYY"));
    return { ok: !l.some((e) => e.message.startsWith("XXX")) && (!big || big.message.length <= 300), detail: big ? `${big.message.length} Zeichen gespeichert` : "nicht gespeichert" };
  });
  await check("Eine IP legt höchstens 10 neue Fehler-Gruppen pro Stunde an", async () => {
    const ip = newIp();
    for (let i = 0; i < 15; i++) await report(ip, `Error: one ip variant ${i}`, { line: 500 + i });
    const n = (await errs()).filter((e) => e.message.startsWith("Error: one ip variant")).length;
    return { ok: n <= 10, detail: `${n} von 15 Gruppen angelegt` };
  });
  await check("Viele verschiedene Fehler aus vielen IPs verdrängen den echten Fehler nicht", async () => {
    for (let i = 0; i < 45; i++) await report(newIp(), `Error: fake ${i}`, { line: 100 + i });
    const l = await errs();
    const real = l.find((e) => e.message === "TypeError: real bug");
    return { ok: l.length <= 30 && !!real, detail: `${l.length} Gruppen, echter Fehler ${real ? "noch da" : "VERDRÄNGT"}` };
  });
  await check("Fehler-Budget pro Spiel (300 pro Stunde) hält auch bei vielen IPs", async () => {
    // 20 IPs × 20 = 400 Versuche, bisher schon ~75 angenommen
    const before = (await errs()).reduce((n, e) => n + e.count, 0);
    for (let i = 0; i < 20; i++) { const ip = newIp(); await Promise.all(Array.from({ length: 20 }, () => report(ip, "Error: budget", { line: 999 }))); }
    const after = (await errs()).reduce((n, e) => n + e.count, 0);
    return { ok: after <= 300 + 5, detail: `insgesamt ${after} Meldungen gezählt (vorher ${before})` };
  });
  await check("Fehler für fremdes/unbekanntes Spiel landen nirgends", async () => {
    const r = await report(newIp(), "x");
    const r2 = await req("POST", `/g/doesnotexist/_err`, { raw: JSON.stringify({ message: "x" }), headers: { "content-type": "text/plain" } });
    return { ok: r.status === 204 && r2.status === 204 };
  });
  await check("Fremde können das Fehlerprotokoll nicht lesen oder leeren", async () => {
    const a = await req("GET", `/api/games/${gameId}/errors`, { headers: ctx.other.auth });
    const b = await req("DELETE", `/api/games/${gameId}/errors`, { headers: ctx.other.auth });
    const c = await req("GET", `/api/games/${gameId}/errors`);
    return { ok: a.status === 404 && b.status === 404 && c.status === 401, detail: `${a.status}/${b.status}/${c.status}` };
  });
  await check("Fehlertexte selbst sind fälschbar", async () => ({ known: true, detail: "Meldungen kommen aus fremden Browsern; nur Anzeige für den Ersteller, nie eine automatische Aktion" }));
}

// ---------- 2 Nachrichten-Flut ----------
async function areaFlut(ctx) {
  const { gameId } = ctx;
  const R = FREE.relay;
  await check(`Ein Spieler: Flut wird auf ${R.msgsPerSecond}/s gedrosselt, Absender bekommt "too_fast"`, async () => {
    const a = await connect(gameId, { room: "FLOOD1" }), b = await connect(gameId, { room: "FLOOD1" });
    const t0 = Date.now();
    for (let i = 0; i < 300; i++) sendJ(a, { t: "msg", type: "spam", d: i });
    await sleep(1200);
    const got = count(b, (m) => m.t === "msg"), warned = count(a, (m) => m.t === "error" && m.code === "too_fast");
    const secs = (Date.now() - t0) / 1000;
    await closeAll([a, b]);
    const max = R.burst + Math.ceil(secs * R.msgsPerSecond) + 1;
    return { ok: got <= max && warned >= 1, detail: `${got} von 300 weitergeleitet (erlaubt ≤ ${max}), ${warned} Warnung(en)` };
  });
  await check(`Ganzer Raum: alle zusammen höchstens ${R.roomMsgsPerSecond}/s`, async () => {
    const ps = [];
    for (let i = 0; i < R.maxPlayersPerRoom; i++) ps.push(await connect(gameId, { room: "FLOOD2" }));
    await sleep(R.burst / R.msgsPerSecond * 1000); // Eimer aller Spieler voll
    const watcher = ps[0];
    watcher.msgs.length = 0;
    const t0 = Date.now();
    for (let round = 0; round < 20; round++) { for (const p of ps.slice(1)) for (let k = 0; k < 5; k++) sendJ(p, { t: "msg", type: "x", d: round }); await sleep(100); }
    await sleep(300);
    const secs = (Date.now() - t0) / 1000, got = count(watcher, (m) => m.t === "msg");
    await closeAll(ps);
    const max = R.roomMsgsPerSecond * (1 + secs) + 5;
    return { ok: got <= max, detail: `${got} Nachrichten in ${secs.toFixed(1)} s beim Mitspieler (erlaubt ≤ ${Math.round(max)})` };
  });
  await check(`Nachricht über ${R.maxMessageBytes / 1024} KB wird verworfen, über 64 KB nur diese Verbindung getrennt (Server läuft weiter)`, async () => {
    const a = await connect(gameId, { room: "BIG" }), b = await connect(gameId, { room: "BIG" });
    sendJ(a, { t: "msg", type: "x", d: "x".repeat(R.maxMessageBytes + 10) });
    await sleep(300);
    const rejected = count(a, (m) => m.code === "message_too_large") === 1 && count(b, (m) => m.t === "msg") === 0;
    sendJ(a, { t: "msg", type: "x", d: "x".repeat(70 * 1024) });
    await sleep(400);
    const cut = a.readyState !== WebSocket.OPEN;
    const c = await connect(gameId, { room: "BIG2" });
    const up = !crashed && opened(c);
    await closeAll([a, b, c]);
    return { ok: rejected && cut && up, detail: `verworfen: ${rejected}, getrennt: ${cut}, Server läuft weiter: ${up}` };
  });
  await check(`Chat-Flut: höchstens ${FREE.chat.burst} sofort, dann ${FREE.chat.perSecond}/s`, async () => {
    const a = await connect(gameId, { room: "CHAT" }), b = await connect(gameId, { room: "CHAT" });
    for (let i = 0; i < 30; i++) { sendJ(a, { t: "chat", text: "spam " + i }); await sleep(20); }
    await sleep(300);
    const got = count(b, (m) => m.t === "chat");
    await closeAll([a, b]);
    return { ok: got <= FREE.chat.burst + 2, detail: `${got} von 30 Chatzeilen angekommen` };
  });
  await check("Chat: Links und Steuerzeichen werden entfernt", async () => {
    const a = await connect(gameId, { room: "CHAT2" }), b = await connect(gameId, { room: "CHAT2" });
    sendJ(a, { t: "chat", text: "free robux at https://evil.example/x and evil.ru ‮" + "x".repeat(1000) });
    await sleep(300);
    const line = (b.msgs.find((m) => m.t === "chat") || {}).m || {};
    await closeAll([a, b]);
    return { ok: !!line.text && !/evil/.test(line.text) && line.text.length <= FREE.chat.maxChars && !/‮/.test(line.text), detail: `${(line.text || "").length} Zeichen` };
  });
  await check(`Raumzustand über ${FREE.state.maxBytes / 1024} KB wird abgelehnt`, async () => {
    const a = await connect(gameId, { room: "STATE" });
    for (let i = 0; i < 12; i++) { sendJ(a, { t: "state", d: { ["k" + i]: "x".repeat(3500) } }); await sleep(210); }
    await sleep(300);
    const err = count(a, (m) => m.code === "state_too_large");
    const b = await connect(gameId, { room: "STATE" });
    const size = Buffer.byteLength(JSON.stringify(b.welcome.state));
    await closeAll([a, b]);
    return { ok: err >= 1 && size <= FREE.state.maxBytes, detail: `Zustand ${Math.round(size / 1024)} KB, ${err}× abgelehnt` };
  });
  await check(`Presence über ${FREE.relay.maxPresenceBytes} Bytes wird abgelehnt`, async () => {
    const a = await connect(gameId, { room: "PRES" });
    sendJ(a, { t: "presence", d: { x: "y".repeat(FREE.relay.maxPresenceBytes + 1) } });
    await sleep(300);
    const ok = count(a, (m) => m.code === "presence_too_large") === 1;
    await closeAll([a]);
    return ok;
  });
  await check(`Viele Verbindungen aus einer IP: höchstens ${SERVER.maxPerIp} gleichzeitig`, async () => {
    const ip = newIp(), list = [];
    // verteilt auf viele Spiele wäre gleich; hier ein eigener Raum je 8 Spieler, Zuschauer füllen auf
    // je Raum 8 Spieler + 10 Zuschauer + 2 Bildschirme = 20 Plätze, damit die Raum- und Lobbygrenzen nicht zuerst greifen
    const roleOf = (k) => (k < 8 ? undefined : k < 18 ? "spectator" : "screen");
    for (let i = 0; i < SERVER.maxPerIp + 5; i++) list.push(await connect(gameId, { ip, room: "IP" + Math.floor(i / 20), as: roleOf(i % 20) }));
    const tooMany = list.filter((w) => w.closeCode === 4029).length;
    const open = list.filter(opened).length;
    await closeAll(list);
    return { ok: open <= SERVER.maxPerIp && tooMany >= 5, detail: `${open} offen, ${tooMany}× "too many connections"` };
  });
  await check(`Verbindungsaufbau-Flut: höchstens ${SERVER.connectsPerMin} neue Verbindungen pro Minute und IP`, async () => {
    const ip = newIp();
    let refused = 0;
    for (let i = 0; i < SERVER.connectsPerMin + 10; i++) {
      const w = await connect(gameId, { ip, room: "CONN" });
      if (w.closeCode === 4029) refused++;
      await closeAll([w]);
    }
    return { ok: refused >= 10, detail: `${refused} abgewiesen` };
  });
  await check("Ungültiges JSON / unbekannte Nachrichten bringen den Server nicht durcheinander", async () => {
    const a = await connect(gameId, { room: "JUNK" });
    for (const j of ["{", "null", "[]", "1e999", JSON.stringify({ t: "state", d: { __proto__: { x: 1 } } }), JSON.stringify({ t: "msg", type: "x".repeat(100) }), JSON.stringify({ t: "lobby", d: { maxPlayers: 1e9 } })]) sendJ(a, j);
    await sleep(500);
    const b = await connect(gameId, { room: "JUNK" });
    const alive = opened(a) && opened(b) && b.welcome.lobby.maxPlayers <= FREE.relay.maxPlayersPerRoom;
    await closeAll([a, b]);
    return { ok: alive, detail: `maxPlayers nach Angriff: ${b.welcome && b.welcome.lobby.maxPlayers}` };
  });
}

// ---------- 3 Limits umgehen ----------
async function areaGrenzen(ctx) {
  const { gameId, owner } = ctx;
  const R = FREE.relay;
  await check(`Raum voll: Spieler ${R.maxPlayersPerRoom + 1} kommt nicht rein`, async () => {
    const ps = [];
    for (let i = 0; i < R.maxPlayersPerRoom + 1; i++) ps.push(await connect(gameId, { room: "FULL" }));
    const last = ps[ps.length - 1];
    await closeAll(ps);
    return { ok: last.closeCode === 4001 && ps.slice(0, -1).every((w) => !!w.welcome), detail: `Code ${last.closeCode}` };
  });
  await check("Host setzt maxPlayers im Code höher als der Plan: bleibt bei der Grenze", async () => {
    const h = await connect(gameId, { room: "LOBBY" });
    sendJ(h, { t: "lobby", d: { maxPlayers: 100 } });
    await sleep(200);
    const ps = [h];
    for (let i = 0; i < R.maxPlayersPerRoom; i++) ps.push(await connect(gameId, { room: "LOBBY" }));
    const refused = ps.filter((w) => w.closeCode === 4001).length, inside = ps.filter(opened).length;
    await closeAll(ps);
    return { ok: refused === 1 && inside === R.maxPlayersPerRoom, detail: `${inside} drin, ${refused} abgewiesen` };
  });
  await check(`Lobbys: höchstens ${R.maxRoomsPerGame} gleichzeitig pro Spiel`, async () => {
    const ps = [];
    for (let i = 0; i < R.maxRoomsPerGame + 2; i++) ps.push(await connect(gameId, { room: "LOBBY" + i }));
    const refused = ps.filter((w) => w.closeCode === 4012).length;
    await closeAll(ps);
    await sleep(100);
    return { ok: refused === 2, detail: `${refused} Räume abgewiesen` };
  });
  await check("Zuschauer und Bildschirme haben eigene Grenzen", async () => {
    const ps = [await connect(gameId, { room: "SPEC" })];
    for (let i = 0; i < FREE.party.maxSpectatorsPerRoom + 1; i++) ps.push(await connect(gameId, { room: "SPEC", as: "spectator" }));
    for (let i = 0; i < FREE.party.maxScreensPerRoom + 1; i++) ps.push(await connect(gameId, { room: "SPEC", as: "screen" }));
    const refused = ps.filter((w) => w.closeCode === 4001).length;
    await closeAll(ps);
    return { ok: refused === 2, detail: `${refused} abgewiesen (erwartet 2)` };
  });
  await check("Zuschauer kann nichts abgeben, Nicht-Host kann nicht kicken/sperren/Host übernehmen", async () => {
    const h = await connect(gameId, { room: "ROLE" }), p = await connect(gameId, { room: "ROLE" }), s = await connect(gameId, { room: "ROLE", as: "spectator" });
    sendJ(s, { t: "submit", key: "answer", d: 1 });
    sendJ(p, { t: "kick", peer: h.welcome.id, ban: true });
    sendJ(p, { t: "sethost", peer: p.welcome.id });
    sendJ(p, { t: "lobby", d: { locked: true } });
    await sleep(300);
    const ok = count(s, (m) => m.code === "not_player") === 1 && count(p, (m) => m.code === "not_host") === 3 && opened(h);
    await closeAll([h, p, s]);
    return ok;
  });
  await check("Test-Raum mit gefälschter Marke: kein Sonder-Raum", async () => {
    const ps = [];
    for (let i = 0; i < R.maxRoomsPerGame; i++) ps.push(await connect(gameId, { room: "NORM" + i }));
    const fake = await connect(gameId, { room: "TFAKE", extra: "&test=" + "a".repeat(40) });
    await closeAll([...ps, fake]);
    return { ok: fake.closeCode === 4012, detail: `Code ${fake.closeCode}` };
  });
  await check("Echte Test-Links: höchstens 3 Test-Räume gleichzeitig", async () => {
    const ps = [];
    for (let i = 0; i < 4; i++) {
      const t = await req("GET", `/api/test/${gameId}?players=1`, { headers: { cookie: owner.cookie } });
      const u = new URL(t.data.frames[0].url, BASE);
      ps.push(await connect(gameId, { room: t.data.room, extra: "&test=" + encodeURIComponent(u.searchParams.get("hjtest")) }));
    }
    const refused = ps.filter((w) => w.closeCode === 4012).length;
    await closeAll(ps);
    return { ok: refused === 1, detail: `${4 - refused} Test-Räume offen, ${refused} abgewiesen` };
  });
  await check("Singleplayer-Spiel kann den Relay nicht nutzen", async () => {
    const w = await connect(ctx.soloId, { room: "X" });
    await closeAll([w]);
    return { ok: w.closeCode === 4014, detail: `Code ${w.closeCode}` };
  });
  await check("Beitrittscode eines anderen Spiels öffnet keinen fremden Raum", async () => {
    const a = await connect(ctx.otherGameId, { room: "OTHER" });
    const code = a.welcome.code;
    const b = await connect(gameId, { room: code });
    const same = b.welcome && b.welcome.peers.some((x) => x.peer === a.welcome.id);
    await closeAll([a, b]);
    return { ok: !same };
  });
  await check("Spiel A schickt seine Spieler in Räume von Spiel B (gleicher Origin \"null\")", async () => ({ known: true, detail: "Server kann Spiele erst mit eigener Subdomain pro Spiel unterscheiden (docs/missbrauch.md)" }));

  // Uploads
  const user = ctx.uploader;
  await check(`Multiplayer-Spiel über ${FREE.hosting.maxGameBytes / 1048576} MB wird abgelehnt`, async () => {
    const r = await req("POST", "/api/games", { body: { html: MP_GAME() + "<!--" + "x".repeat(FREE.hosting.maxFileBytes + 1000) + "-->", files: undefined }, headers: user.auth });
    const files = [{ path: "index.html", content: MP_GAME() }, ...Array.from({ length: 5 }, (_, i) => ({ path: `a${i}.bin`, content: Buffer.alloc(FREE.hosting.maxFileBytes - 1024, i).toString("base64"), encoding: "base64" }))];
    const r2 = await req("POST", "/api/games", { body: { files }, headers: user.auth });
    return { ok: r.status === 413 && r2.status === 413, detail: `Einzeldatei ${r.status}, Summe ${r2.status}` };
  });
  await check(`ZIP mit mehr als ${FREE.hosting.singleplayer.maxFiles} Dateien wird abgelehnt`, async () => {
    const zip = makeZip([{ name: "index.html", data: Buffer.from(SP_GAME) }, ...Array.from({ length: FREE.hosting.singleplayer.maxFiles + 5 }, (_, i) => ({ name: `f/${i}.txt`, data: Buffer.from("x") }))]);
    const r = await req("POST", "/api/games", { raw: zip, headers: { ...user.auth, "content-type": "application/zip" } });
    return { ok: r.status === 413, detail: `Status ${r.status}` };
  });
  await check("ZIP-Bombe (winzige ZIP, entpackt 200 MB) wird abgelehnt", async () => {
    const zip = makeZip([{ name: "index.html", data: Buffer.from(SP_GAME) }, { name: "bomb.bin", data: Buffer.alloc(200 * 1048576) }]);
    const r = await req("POST", "/api/games", { raw: zip, headers: { ...user.auth, "content-type": "application/zip" } });
    const lie = makeZip([{ name: "index.html", data: Buffer.from(SP_GAME) }, { name: "bomb.bin", data: Buffer.alloc(60 * 1048576) }], { lieSize: 100 });
    const r2 = await req("POST", "/api/games", { raw: lie, headers: { ...user.auth, "content-type": "application/zip" } });
    return { ok: r.status === 413 && r2.status >= 400 && r2.status < 500, detail: `${Math.round(zip.length / 1024)} KB ZIP → ${r.status}; gelogene Größe → ${r2.status}` };
  });
  await check("Pfade wie ../ oder absolute Pfade im Upload", async () => {
    const files = [{ path: "index.html", content: SP_GAME }, { path: "../../evil.js", content: "x" }];
    const r = await req("POST", "/api/games", { body: { files }, headers: user.auth });
    const files2 = [{ path: "index.html", content: SP_GAME }, { path: "/etc/passwd", content: "x" }];
    const r2 = await req("POST", "/api/games", { body: { files: files2 }, headers: user.auth });
    const okPath = (x) => x.status === 400 || (x.status === 201 && !(x.data.files || []).some((f) => String(f.path || f).includes("..")));
    return { ok: okPath(r) && okPath(r2), detail: `${r.status}/${r2.status}` };
  });
  await check("Pro-Funktionen (privat, eigene Adresse) sind für Free gesperrt", async () => {
    const r = await req("POST", "/api/games?visibility=private", { body: { html: SP_GAME }, headers: user.auth });
    const r2 = await req("POST", "/api/games?address=meinspiel", { body: { html: SP_GAME }, headers: user.auth });
    const r3 = await req("PATCH", `/api/games/${gameId}`, { body: { hideBanner: true }, headers: owner.auth });
    return { ok: r.status === 403 && r2.status === 403 && r3.status === 403, detail: `${r.status}/${r2.status}/${r3.status}` };
  });
  await check(`Höchstens ${FREE.hosting.maxGamesPerUser} Spiele pro Konto`, async () => {
    const u = await signUp("many-games@example.com");
    let lastOk = 0, refused = null;
    for (let i = 0; i < FREE.hosting.maxGamesPerUser + 2; i++) {
      const r = await publish(u, SP_GAME.replace("Solo Probe", "Solo " + i));
      if (r.status === 201) lastOk++; else { refused = r.status; break; }
    }
    return { ok: lastOk === FREE.hosting.maxGamesPerUser && refused >= 400, detail: `${lastOk} angelegt, dann ${refused}` };
  });
}

// ---------- 4 Bestenliste ----------
async function areaBestenliste(ctx) {
  const { gameId, owner } = ctx;
  // Wie das SDK: erst ein Spiel-Token holen (beim Laden des Spiels), dann eintragen. run: null = ohne Token
  const token = async (g = gameId, ip = newIp()) => (await req("POST", `/g/${g}/_lbrun`, { ip })).data.run;
  const post = async (body, { ip = newIp(), board = "main", g = gameId, room, run } = {}) =>
    req("POST", `/g/${g}/_lb/${board}${room ? "?room=" + room : ""}`, { ip, body: { ...body, run: run === undefined ? await token(g, ip) : run || undefined } });
  await check("Unsinnige Punkte (Text, NaN, Unendlich, 1e13) werden abgewiesen", async () => {
    const bad = ["999", null, "NaN", 1e13, -1e13, { $gt: 1 }];
    const st = [];
    for (const s of bad) st.push((await post({ name: "Evil", score: s })).status);
    st.push((await req("POST", `/g/${gameId}/_lb/main`, { raw: '{"name":"Evil","score":Infinity}', headers: { "content-type": "application/json" } })).status);
    return { ok: st.every((s) => s === 400), detail: st.join(",") };
  });
  await check("Ohne Spiel-Token (Skript/curl) wird nichts gespeichert", async () => {
    const r1 = await post({ name: "Script", score: 5 }, { run: null }), r2 = await post({ name: "Script", score: 5 }, { run: "forged.token" });
    return { ok: r1.status === 403 && r2.status === 403, detail: `ohne ${r1.status}, gefälscht ${r2.status}` };
  });
  await check("Spiel-Token zählt pro Liste nur einmal", async () => {
    const ip = newIp(), run = await token(gameId, ip);
    const r1 = await post({ name: "Twice", score: 3 }, { ip, run }), r2 = await post({ name: "Twice", score: 4 }, { ip, run });
    return { ok: r1.status === 200 && r2.status === 403, detail: `erst ${r1.status}, nochmal ${r2.status}` };
  });
  await check("Mit Token, ohne Bereich und ohne Punkte pro Sekunde: unmögliche Punkte (z. B. 999999999) kommen durch", async () => {
    const r = await post({ name: "Cheater", score: 999999999 });
    return { known: true, detail: `Status ${r.status}. Ein Token lässt sich wie das SDK holen; Ersteller sollten in Game settings "Allowed scores" und "Max points per second" setzen. Auffällige Werte werden markiert und lassen sich einzeln entfernen` };
  });
  await check("Max points per second (Game settings) weist zu schnelle Punkte ab", async () => {
    const s1 = await req("PATCH", `/api/games/${gameId}`, { body: { settings: { lbRate: 1 } }, headers: owner.auth });
    const r = await post({ name: "Speedy", score: 1e8 });
    const s2 = await req("PATCH", `/api/games/${gameId}`, { body: { settings: { lbRate: null } }, headers: owner.auth });
    return { ok: s1.status === 200 && r.status === 400 && s2.status === 200, detail: `Einstellung ${s1.status}, zu schnell ${r.status}` };
  });
  await check("Mit erlaubtem Bereich (Game settings) werden unmögliche Punkte abgewiesen", async () => {
    const s = await req("PATCH", `/api/games/${gameId}`, { body: { settings: { lbMin: 0, lbMax: 100 } }, headers: owner.auth });
    const r1 = await post({ name: "Cheater2", score: 999999999 }), r2 = await post({ name: "Cheater3", score: -5 }), r3 = await post({ name: "Honest", score: 50 });
    return { ok: s.status === 200 && r1.status === 400 && r2.status === 400 && r3.status === 200, detail: `Einstellung ${s.status}, zu hoch ${r1.status}, negativ ${r2.status}, normal ${r3.status}` };
  });
  await check(`Eine IP: höchstens ${FREE.leaderboard.submitsPerMin} Einträge pro Minute`, async () => {
    const ip = newIp(), st = [];
    for (let i = 0; i < FREE.leaderboard.submitsPerMin + 3; i++) st.push((await post({ name: "Bot" + i, score: 10 }, { ip })).status);
    return { ok: st.filter((x) => x === 429).length === 3, detail: `${st.filter((x) => x === 200).length} angenommen, ${st.filter((x) => x === 429).length}× 429` };
  });
  await check(`Höchstens ${FREE.leaderboard.maxBoards} Bestenlisten pro Spiel`, async () => {
    const st = [];
    for (let i = 0; i < FREE.leaderboard.maxBoards + 2; i++) st.push((await post({ name: "X", score: 1 }, { board: "b" + i })).status);
    return { ok: st.filter((x) => x === 409).length >= 2, detail: st.join(",") };
  });
  await check("Namen mit Links oder Schimpfwörtern werden nicht übernommen", async () => {
    const r1 = await post({ name: "fuck", score: 1 });
    const r2 = await post({ name: "visit evil.ru now", score: 1 });
    const top = await req("GET", `/g/${gameId}/_lb/main?limit=100`);
    const names = (top.data.entries || []).map((e) => e.name).join(" ");
    return { ok: r1.status === 400 && !/evil\.ru/.test(names), detail: `${r1.status}/${r2.status}` };
  });
  await check("Spiel ohne Bestenliste im Code: keine Einträge möglich", async () => {
    const r = await post({ name: "X", score: 1 }, { g: ctx.otherGameId });
    return { ok: r.status === 403, detail: `Status ${r.status}` };
  });
  await check("Lobby-Bestenliste für einen geschlossenen Raum", async () => {
    const r = await post({ name: "X", score: 1 }, { room: "NOROOM" });
    return { ok: r.status === 404, detail: `Status ${r.status}` };
  });
  await check("Viele IPs füllen die Liste mit Fantasienamen", async () => ({ known: true, detail: "nur pro IP gebremst; Ersteller kann einzelne Einträge entfernen oder die Liste zurücksetzen" }));
}

// ---------- 5 Konten, Uploads, Meldungen ----------
async function areaKonten(ctx) {
  const { gameId, owner } = ctx;
  await check(`Login-Mails: höchstens ${SERVER.loginsPer10Min} pro IP in 10 Minuten`, async () => {
    const ip = newIp(), st = [];
    for (let i = 0; i < SERVER.loginsPer10Min + 2; i++) st.push((await req("POST", "/auth/login", { ip, body: { email: `flood${i}@example.com` } })).status);
    return { ok: st.filter((x) => x === 429).length === 2, detail: `${st.filter((x) => x === 200).length} Mails, ${st.filter((x) => x === 429).length}× 429` };
  });
  await check("Mail-Bombe: viele IPs schicken Login-Links an DIESELBE Adresse", async () => {
    const st = [];
    for (let i = 0; i < 15; i++) st.push((await req("POST", "/auth/login", { body: { email: "victim@example.com" } })).status);
    const sent = st.filter((x) => x === 200).length;
    return { ok: sent <= SERVER.loginMailsPerHour, detail: `${sent} von 15 Mails verschickt (erlaubt ${SERVER.loginMailsPerHour} pro Stunde)` };
  });
  await check("Login aus einem Spiel heraus (fremde Seite, Formular) löst keine Mail aus", async () => {
    const r = await req("POST", "/auth/login", { raw: "email=victim2@example.com", headers: { "content-type": "application/x-www-form-urlencoded" } });
    const r2 = await req("POST", "/auth/login", { body: { email: "victim2@example.com" }, headers: { origin: "null" } });
    return { ok: r.status === 415 && r2.status === 403, detail: `Formular ${r.status}, aus Spiel ${r2.status}` };
  });
  await check(`Uploads/Updates: höchstens ${FREE.hosting.uploadsPerHour} pro Stunde (update_game in einer Schleife)`, async () => {
    const u = await signUp("updater@example.com");
    const g = await publish(u, SP_GAME);
    const st = [];
    for (let i = 0; i < FREE.hosting.uploadsPerHour + 2; i++) st.push((await req("PUT", `/api/games/${g.data.id}`, { body: { html: SP_GAME + "<!--" + i + "-->" }, headers: u.auth })).status);
    return { ok: st.includes(429) && st.filter((x) => x === 200).length <= FREE.hosting.uploadsPerHour, detail: `${st.filter((x) => x === 200).length} Updates, dann ${st.filter((x) => x === 429).length}× 429` };
  });
  await check(`Melde-Spam: eine IP höchstens ${SERVER.reportsPerHour} Meldungen pro Stunde`, async () => {
    const ip = newIp(), st = [];
    for (let i = 0; i < SERVER.reportsPerHour + 2; i++) st.push((await req("POST", `/api/report/${ctx.victimId}`, { ip, body: { reason: "spam", text: "x" }, headers: { "x-requested-with": "app" } })).status);
    return { ok: st.filter((x) => x === 429).length === 2, detail: `${st.filter((x) => x === 201).length} angenommen, dann 429` };
  });
  await check("Melde-Spam aus 30 anonymen IPs nimmt ein Spiel NICHT offline", async () => {
    for (let i = 0; i < 30; i++) await req("POST", `/api/report/${ctx.victimId}`, { body: { reason: "spam", text: "x" + i }, headers: { "x-requested-with": "app" } });
    const page = await req("GET", `/g/${ctx.victimId}/`);
    const w = await connect(ctx.victimId, { room: "STILL" });
    await closeAll([w]);
    return { ok: page.status === 200 && !!w.welcome, detail: `Spielseite ${page.status}, Relay ${w.welcome ? "offen" : "zu " + w.closeCode}` };
  });
  await check("Melde-Spam mit frischen Wegwerf-Konten nimmt ein Spiel NICHT offline", async () => {
    for (let i = 0; i < 6; i++) {
      const u = await signUp(`sybil${i}@example.com`);
      await req("POST", `/api/report/${ctx.victimId}`, { body: { reason: "spam" }, headers: { cookie: u.cookie, "x-requested-with": "app" } });
    }
    const page = await req("GET", `/g/${ctx.victimId}/`);
    return { ok: page.status === 200, detail: `Spielseite ${page.status}` };
  });
  await check("Feedback-Spam: höchstens 10 pro IP und Stunde", async () => {
    const ip = newIp(), st = [];
    for (let i = 0; i < 12; i++) st.push((await req("POST", "/api/feedback", { ip, body: { kind: "idea", text: "spam " + i }, headers: { "x-requested-with": "app" } })).status);
    return { ok: st.filter((x) => x === 429).length >= 2, detail: st.join(",") };
  });
  await check(`Frisches Konto darf nicht sofort kommentieren, Likes gebremst (${COMMUNITY.likesPerMinute}/min)`, async () => {
    const u = await signUp("commenter@example.com");
    const pub = await req("PATCH", `/api/games/${gameId}`, { body: { visibility: "public" }, headers: owner.auth });
    const c = await req("POST", `/api/page/game/${gameId}/comments`, { body: { text: "spam" }, headers: { cookie: u.cookie, "x-requested-with": "app" } });
    const st = [];
    for (let i = 0; i < COMMUNITY.likesPerMinute + 2; i++) st.push((await req("POST", `/api/page/game/${gameId}/like`, { body: { on: i % 2 === 0 }, headers: { cookie: u.cookie, "x-requested-with": "app" } })).status);
    return { ok: pub.status === 200 && c.status >= 400 && st.includes(429), detail: `Kommentar ${c.status}, Likes: ${st.filter((x) => x === 200).length} ok, dann 429` };
  });
  await check("Beitrittscodes raten über /join: gebremst", async () => {
    const ip = newIp(), st = [];
    for (let i = 0; i < 35; i++) st.push((await req("GET", `/join/ZZZZ${"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[i % 31]}`, { ip })).status);
    return { ok: st.includes(429), detail: `${st.filter((x) => x === 429).length}× 429` };
  });
  await check("Riesige Anfragen (10 MB an Login/Meldung/Feedback) werden abgebrochen", async () => {
    const big = JSON.stringify({ email: "a@example.com", text: "x".repeat(10 * 1048576) });
    const st = [];
    for (const p of ["/auth/login", "/api/feedback", `/api/report/${ctx.victimId}`]) st.push((await req("POST", p, { raw: big, headers: { "content-type": "application/json", "x-requested-with": "app" } })).status);
    const still = await req("GET", "/");
    return { ok: st.every((x) => x !== 200 && x !== 201) && still.status === 200, detail: `${st.join("/")} (0 = Verbindung abgebrochen), Server antwortet weiter` };
  });
  await check("Gefälschte X-Forwarded-For-Header helfen nicht beim Umgehen der IP-Grenzen", async () => {
    const hops = createClientInfo({ mode: "hops", hops: 1 }), none = createClientInfo({ mode: "none" });
    const fake = { socket: { remoteAddress: "5.5.5.5" }, headers: { "x-forwarded-for": "1.2.3.4, 9.9.9.9" } };
    return { ok: hops.ip(fake) === "9.9.9.9" && none.ip(fake) === "5.5.5.5", detail: "Fly: nur der vom Proxy angehängte Eintrag zählt; ohne Proxy nur die TCP-Adresse" };
  });
  await check("Viele Konten mit vielen Mail-Adressen (Wegwerf-Mails)", async () => ({ known: true, detail: "nur pro IP gebremst; bei echtem Spam Captcha (Turnstile) vor dem Login, siehe docs/missbrauch.md" }));
}

// ---------- 6 Sandbox (echter Browser) ----------
async function areaSandbox(ctx) {
  let chromium;
  try { ({ chromium } = require("playwright")); } catch { await check("Playwright fehlt, Sandbox-Prüfung übersprungen", async () => ({ known: true })); return; }
  const SANDBOX_GAME = `<!doctype html><html><head><title>Sandbox Probe</title></head><body><script>
window.probe = async () => {
  const out = {};
  try { localStorage.setItem("x", "1"); out.localStorage = "OPEN"; } catch { out.localStorage = "blocked"; }
  try { out.cookie = document.cookie ? "VISIBLE:" + document.cookie : "empty"; } catch { out.cookie = "blocked"; }
  try { out.origin = String(self.origin); } catch { out.origin = "?"; }
  const tryFetch = async (url, opt) => { try { const r = await fetch(url, opt); return r.status + ":" + (await r.text()).slice(0, 60); } catch (e) { return "blocked"; } };
  out.me = await tryFetch("/api/me", { credentials: "include" });
  out.games = await tryFetch("/api/games", { credentials: "include" });
  out.login = await tryFetch("/auth/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "victim3@example.com" }) });
  out.report = await tryFetch("/api/report/${ctx.victimId}", { method: "POST", credentials: "include", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ reason: "spam" }) });
  out.admin = await tryFetch("/api/admin/overview", { credentials: "include" });
  out.http = await tryFetch("http://example.com/");
  try { out.parent = window.top === window ? "top" : String(window.top.location.href); } catch { out.parent = "blocked"; }
  return out;
};
let n = 0; const loop = setInterval(() => { if (++n > 50) clearInterval(loop); setTimeout(() => { throw new Error("loop error " + n); }); }, 5);
</script></body></html>`;
  const g = await publish(ctx.owner, SANDBOX_GAME);
  const id = g.data.id;
  let browser;
  try { browser = await chromium.launch(); } catch (e) { await check("Kein Browser für Playwright installiert, Sandbox-Prüfung übersprungen (npx playwright install chromium)", async () => ({ known: true })); return; }
  try {
    const context = await browser.newContext();
    // Als angemeldeter Ersteller (Cookie im Browser), damit wir sehen, ob das Spiel ihn mitbenutzen kann
    const [name, value] = ctx.owner.cookie.split("=");
    await context.addCookies([{ name, value, url: BASE }]);
    const page = await context.newPage();
    await page.goto(`${BASE}/g/${id}/`);
    await page.waitForFunction(() => typeof window.probe === "function");
    const out = await page.evaluate(() => window.probe());
    await sleep(800);
    await check("Spiel hat keinen eigenen Origin, kein localStorage, keine Cookies", async () => ({ ok: out.origin === "null" && out.localStorage === "blocked" && !String(out.cookie).startsWith("VISIBLE"), detail: `origin ${out.origin}, localStorage ${out.localStorage}, cookie ${out.cookie}` }));
    const denied = (s) => s === "blocked" || /^40[13]:/.test(s);
    await check("Spiel kommt nicht an Konto-Daten, Admin oder Spieleliste", async () => ({ ok: denied(out.me) && denied(out.games) && denied(out.admin), detail: `me ${out.me.slice(0, 3)}, games ${out.games.slice(0, 3)}, admin ${out.admin.slice(0, 3)}` }));
    await check("Spiel kann über Spieler-Browser keine Login-Mails oder Meldungen auslösen", async () => ({ ok: denied(out.login) && denied(out.report), detail: `login ${out.login.slice(0, 3)}, report ${out.report.slice(0, 3)}` }));
    await check("Unverschlüsseltes http:// aus dem Spiel ist gesperrt", async () => ({ ok: out.http === "blocked", detail: out.http.slice(0, 20) }));
    await check("Fehler-Schleife im Spiel: höchstens 10 Meldungen pro Seitenaufruf", async () => {
      const l = (await req("GET", `/api/games/${id}/errors`, { headers: ctx.owner.auth })).data.errors;
      const total = l.reduce((a, e) => a + e.count, 0);
      return { ok: total <= 10 && total >= 1, detail: `${total} Meldungen von 50 Fehlern` };
    });
    await check("Testspiel für eigene Tests (docs/missbrauch-spiel.html) läuft ohne Fehler", async () => {
      const t = await publish(ctx.uploader, fs.readFileSync(path.join(ROOT, "docs/missbrauch-spiel.html"), "utf8"));
      if (t.status !== 201) return { ok: false, detail: "Upload " + t.status };
      const p2 = await context.newPage(), errors = [];
      p2.on("pageerror", (e) => errors.push(e.message));
      await p2.goto(`${BASE}/g/${t.data.id}/`);
      await p2.waitForFunction(() => /room /.test(document.getElementById("who").textContent), null, { timeout: 10000 });
      await p2.click("text=Try to escape the sandbox");
      await p2.waitForFunction(() => /plain http/.test(document.getElementById("log").textContent), null, { timeout: 10000 });
      const text = await p2.textContent("#log");
      return { ok: !errors.length && /localStorage: blocked/.test(text) && !/OPEN/.test(text), detail: errors.join("; ") || "Sandbox-Knopf meldet alles gesperrt" };
    });
  } finally { await browser.close(); }
}

// ---------- ZIP bauen (ohne Abhängigkeit), optional mit gelogener Größe ----------
function makeZip(entries, { lieSize } = {}) {
  const parts = [], central = [];
  let offset = 0;
  const crc32 = (buf) => { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; };
  for (const e of entries) {
    const name = Buffer.from(e.name), comp = zlib.deflateRawSync(e.data, { level: 9 }), crc = e.data.length > 1e6 ? 0 : crc32(e.data);
    const size = lieSize && e.name !== "index.html" ? lieSize : e.data.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26);
    parts.push(lh, name, comp);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

// ---------- Ablauf ----------
async function main(argv = process.argv.slice(2)) {
  const want = argv.filter((a) => !a.startsWith("-"));
  for (const w of want) if (!AREAS[w]) { console.error(`Unbekannter Bereich "${w}". Erlaubt: ${Object.keys(AREAS).join(", ")}`); return 2; }
  const areas = want.length ? want : Object.keys(AREAS);
  const dataDir = await startServer();
  console.log(`Hostjam Missbrauchs-Check gegen lokale Kopie ${BASE} (Free-Grenzen aus lib/limits.js)\n`);
  try {
    // Vorbereitung: erstes Konto wird im Dev-Modus Admin (umgeht Grenzen) und bleibt deshalb unbenutzt
    await signUp("admin-placeholder@example.com");
    const owner = await signUp("owner@example.com"), other = await signUp("other@example.com"), uploader = await signUp("uploader@example.com");
    const g = await publish(owner, MP_GAME());
    if (g.status !== 201) throw new Error("Testspiel lässt sich nicht hochladen: " + JSON.stringify(g.data));
    const solo = await publish(owner, SP_GAME), victim = await publish(other, MP_GAME("Victim Game")), otherGame = await publish(other, `<!doctype html><html><head><title>Plain</title></head><body><script>Multiplayer.join()</script></body></html>`);
    const ctx = { owner, other, uploader, gameId: g.data.id, soloId: solo.data.id, victimId: victim.data.id, otherGameId: otherGame.data.id };
    const run = { fehler: areaFehler, flut: areaFlut, grenzen: areaGrenzen, bestenliste: areaBestenliste, konten: areaKonten, sandbox: areaSandbox };
    for (const a of areas) { currentArea = AREAS[a]; console.log(currentArea); await run[a](ctx); console.log(""); }
  } finally {
    srv.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const gaps = results.filter((r) => r.kind === "gap"), known = results.filter((r) => r.kind === "known");
  console.log(`Ergebnis: ${results.length - gaps.length - known.length} gehalten, ${gaps.length} Lücke(n), ${known.length} bekannte Restrisiken`);
  if (gaps.length) { console.log("\nLücken:"); for (const r of gaps) console.log(`  ✗ [${r.area}] ${r.name}${r.detail ? ` (${r.detail})` : ""}`); }
  return gaps.length ? 1 : 0;
}

if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(e); if (srv) srv.kill(); process.exit(1); });
module.exports = { main };
