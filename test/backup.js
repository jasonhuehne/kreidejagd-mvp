// Sicherungen (lib/backup.js, lib/tar.js, lib/s3.js, scripts/backup.js, scripts/restore.js):
// Aufbewahrung, Archiv-Format, S3-Signatur, und eine echte Wiederherstellung gegen einen laufenden Server
// mit Spiel-Upload, Änderung danach, Wiederherstellen aus S3 (Testserver im Prozess) und Neustart.
// Start: node test/backup.js
"use strict";
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const assert = require("assert");
const aws4 = require("aws4");
const { retain, verifyDir, NAME_RE } = require("../lib/backup");
const { writeTarGz, extractTarGz } = require("../lib/tar");
const { createS3 } = require("../lib/s3");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const dbg = (m) => process.env.DEBUG && console.log("…", m);
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
// Skripte asynchron starten: der S3-Testserver läuft in diesem Prozess und muss antworten können
const script = (args, env) => new Promise((res, rej) => require("child_process").execFile(process.execPath, args, { cwd: ROOT, env, encoding: "utf8", timeout: 15000 },
  (err, stdout, stderr) => { dbg(args.join(" ") + " -> " + (err && err.message) + "\n" + stdout + stderr); return err ? rej(Object.assign(err, { stdout, stderr })) : res(stdout); }));
const wait = (ms) => new Promise(r => setTimeout(r, ms));

// ---------- S3-Testserver: speichert Objekte im Speicher, verlangt eine gültige Signatur ----------
function fakeS3(creds) {
  const objects = new Map();
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      // Signatur nachrechnen (aws4 = unabhängige Umsetzung von SigV4)
      const signed = req.headers["authorization"] && req.headers["authorization"].match(/SignedHeaders=([^,]+)/)[1].split(";");
      const headers = {};
      for (const h of signed || []) if (h !== "host") headers[h] = req.headers[h];
      const expect = aws4.sign({ host: req.headers.host, path: req.url, method: req.method, service: "s3", region: "us-east-1", headers }, creds);
      if (!signed || expect.headers.Authorization !== req.headers["authorization"]) { res.writeHead(403); return res.end("<Error><Code>SignatureDoesNotMatch</Code></Error>"); }
      const u = new URL(req.url, "http://x");
      const [, bucket, ...rest] = u.pathname.split("/");
      const key = rest.map(decodeURIComponent).join("/");
      if (bucket !== "lobbly-test") { res.writeHead(404); return res.end("<Error><Code>NoSuchBucket</Code></Error>"); }
      if (req.method === "PUT") { objects.set(key, body); res.writeHead(200); return res.end(); }
      if (req.method === "DELETE") { objects.delete(key); res.writeHead(204); return res.end(); }
      if (req.method === "GET" && !key) {
        const prefix = u.searchParams.get("prefix") || "";
        const items = [...objects].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.length}</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>`);
        res.writeHead(200, { "content-type": "application/xml" });
        return res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${items.join("")}</ListBucketResult>`);
      }
      if (req.method === "GET" && objects.has(key)) { res.writeHead(200); return res.end(objects.get(key)); }
      res.writeHead(404); res.end("<Error><Code>NoSuchKey</Code></Error>");
    });
  });
  return { srv, objects };
}

function startServer(env) {
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  srv.stdout.on("data", d => out += d); srv.stderr.on("data", d => out += d);
  const ready = new Promise((res, rej) => {
    srv.stdout.on("data", d => String(d).includes("running") && res());
    srv.on("exit", (c) => rej(new Error("Server beendet (" + c + "): " + out)));
  });
  return { srv, ready, out: () => out, stop: () => new Promise(r => { if (srv.exitCode !== null || srv.signalCode) return r(); srv.removeAllListeners("exit"); srv.on("exit", r); srv.kill("SIGTERM"); }) };
}

(async () => {
  // 1. Aufbewahrung: letzte N, 7 Tage, 4 Wochen, 6 Monate
  const names = [];
  for (let d = 0; d < 400; d++) for (const h of [3, 15]) {
    const t = new Date(Date.UTC(2026, 11, 12, h) - d * 86400e3);
    names.push(`lobbly-${t.toISOString().slice(0, 19).replace(/:/g, "-")}Z.tar.gz`);
  }
  assert.ok(names.every(n => NAME_RE.test(n)));
  const r = retain(names, { last: 0, daily: 7, weekly: 4, monthly: 6 });
  assert.strictEqual(r.keep[0], "lobbly-2026-12-12T15-00-00Z.tar.gz");
  const days = new Set(r.keep.map(n => n.slice(7, 17)));
  assert.strictEqual(days.size, r.keep.length, "höchstens eine Sicherung pro Tag");
  assert.ok(r.keep.length >= 7 && r.keep.length <= 17, "Anzahl " + r.keep.length);
  assert.ok(r.keep.some(n => n.startsWith("lobbly-2026-07")), "älteste Monatssicherung bleibt");
  assert.ok(!r.keep.some(n => n.startsWith("lobbly-2026-05")), "noch ältere fliegen raus");
  assert.strictEqual(r.keep.length + r.drop.length, names.length);
  assert.deepStrictEqual(retain(names, { last: 3, daily: 7, weekly: 4, monthly: 6 }).keep.slice(0, 3), ["lobbly-2026-12-12T15-00-00Z.tar.gz", "lobbly-2026-12-12T03-00-00Z.tar.gz", "lobbly-2026-12-11T15-00-00Z.tar.gz"], "die letzten 3 immer, auch am selben Tag");
  assert.deepStrictEqual(retain(["lobbly-2026-12-12T03-00-00Z.tar.gz"], { daily: 0, weekly: 0, monthly: 0 }).keep.length, 1, "nie alles löschen");
  // Zeitplan: einmal am Tag ab der eingestellten Stunde, verpasste werden nachgeholt
  const { createBackups, backupConfig } = require("../lib/backup");
  const dueWith = (lastOk, now) => createBackups({ dataDir: os.tmpdir(), config: { ...backupConfig({ BACKUP_HOUR: "3" }, os.tmpdir()) }, store: { meta: () => ({ lastOk }), setMeta() {} } }).due(Date.parse(now));
  assert.strictEqual(dueWith(0, "2026-12-12T01:00:00Z"), true, "noch nie gesichert");
  assert.strictEqual(dueWith(Date.parse("2026-12-11T03:05:00Z"), "2026-12-12T02:00:00Z"), false, "vor 3 Uhr");
  assert.strictEqual(dueWith(Date.parse("2026-12-11T03:05:00Z"), "2026-12-12T03:01:00Z"), true, "ab 3 Uhr");
  assert.strictEqual(dueWith(Date.parse("2026-12-12T03:05:00Z"), "2026-12-12T23:00:00Z"), false, "heute schon");
  assert.strictEqual(dueWith(Date.parse("2026-12-10T03:05:00Z"), "2026-12-12T00:30:00Z"), true, "über 26 h her");
  assert.strictEqual(backupConfig({}, "/d").enabled, false);
  assert.strictEqual(backupConfig({ NODE_ENV: "production" }, "/d").enabled, true);
  assert.strictEqual(backupConfig({ NODE_ENV: "production", BACKUP: "0" }, "/d").enabled, false);
  ok(`Aufbewahrung: ${r.keep.length} von ${names.length} bleiben (Tag/Woche/Monat); Zeitplan täglich mit Nachholen`);

  // 2. Archiv: lange und Unicode-Pfade, Lesbarkeit mit GNU tar, Schutz vor "../"
  const t = tmp("lobbly-tar-");
  const long = "assets/" + "sehr-langer-ordner/".repeat(8) + "größe ✓.png";
  await writeTarGz(path.join(t, "a.tar.gz"), (async function* () {
    yield { name: "index.html", data: Buffer.from("<h1>hi</h1>") };
    yield { name: long, data: Buffer.alloc(70000, 1) };
    yield { name: "leer.txt", data: Buffer.alloc(0) };
    yield { name: "weg.txt", file: path.join(t, "gibt-es-nicht") };
  })(), (n) => assert.strictEqual(n, "weg.txt"));
  const files = await extractTarGz(path.join(t, "a.tar.gz"), path.join(t, "x"));
  assert.deepStrictEqual(files.map(f => f.name), ["index.html", long, "leer.txt"]);
  assert.strictEqual(fs.statSync(path.join(t, "x", long)).size, 70000);
  try {
    fs.mkdirSync(path.join(t, "gnu"));
    execFileSync("tar", ["-xzf", path.join(t, "a.tar.gz"), "-C", path.join(t, "gnu")]);
    assert.strictEqual(fs.statSync(path.join(t, "gnu", long)).size, 70000);
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  await writeTarGz(path.join(t, "bad.tar.gz"), [{ name: "../boese.txt", data: Buffer.from("x") }]);
  await assert.rejects(extractTarGz(path.join(t, "bad.tar.gz"), path.join(t, "y")), /Unsicherer Pfad/);
  assert.ok(!fs.existsSync(path.join(t, "boese.txt")));
  fs.writeFileSync(path.join(t, "kaputt.tar.gz"), fs.readFileSync(path.join(t, "a.tar.gz")).subarray(0, 200));
  await assert.rejects(extractTarGz(path.join(t, "kaputt.tar.gz"), path.join(t, "z")));
  ok("Archiv: lange/Unicode-Pfade, mit tar lesbar, ../ und abgeschnittene Archive abgelehnt");

  // 3. S3-Signatur entspricht der Referenz (aws4), inkl. Sonderzeichen und Abfrage
  const creds = { accessKeyId: "AKIDTEST", secretAccessKey: "geheim/123+abc" };
  const fixed = new Date("2026-12-12T03:00:00Z");
  const s3 = createS3({ endpoint: "https://s3.example.com", bucket: "my-bucket", region: "eu-central-1", ...creds, now: () => fixed });
  for (const [method, key, query] of [["PUT", "lobbly-backups/lobbly-2026 x+y.tar.gz", {}], ["GET", "", { "list-type": 2, prefix: "lobbly-backups/" }]]) {
    const s = s3.sign(method, key, query, "abc123", method === "PUT" ? { "content-length": 10 } : {});
    const u = new URL(s.url);
    const ref = aws4.sign({ host: u.host, path: u.pathname + u.search, method, service: "s3", region: "eu-central-1",
      headers: Object.fromEntries(Object.entries(s.headers).filter(([k]) => !["authorization", "host"].includes(k))) }, creds);
    assert.strictEqual(s.headers.authorization, ref.headers.Authorization, method);
  }
  ok("S3-Signatur (V4) stimmt mit Referenz überein");

  // 4. Ganzer Ablauf mit laufendem Server, S3-Testserver und Neustart
  const s3c = { accessKeyId: "AKIDLOBBLY", secretAccessKey: "s3cr3t" };
  const fake = fakeS3(s3c);
  await new Promise(res => fake.srv.listen(0, res));
  const PORT = require("./port")();
  const APP = `http://localhost:${PORT}`;
  const dataDir = tmp("lobbly-backup-data-");
  const env = { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1", BACKUP: "0",
    BACKUP_S3_ENDPOINT: `http://127.0.0.1:${fake.srv.address().port}`, BACKUP_S3_BUCKET: "lobbly-test",
    BACKUP_S3_ACCESS_KEY_ID: s3c.accessKeyId, BACKUP_S3_SECRET_ACCESS_KEY: s3c.secretAccessKey, BACKUP_LOCAL_KEEP: "1" };
  delete env.RESEND_API_KEY;
  let server = startServer(env);
  await server.ready;
  const H = { "x-requested-with": "app", "content-type": "application/json" };
  try {
    const { devLink } = await (await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email: "boss@example.com" }) })).json();
    const v = await fetch(APP + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = v.headers.get("set-cookie").split(";")[0];
    const { apiKey } = await (await fetch(APP + "/api/key", { method: "POST", headers: { ...H, cookie } })).json();
    const up = await fetch(APP + "/api/games?title=Saved%20Game", { method: "POST", headers: { authorization: "Bearer " + apiKey, "content-type": "text/html" }, body: "<!doctype html><title>Saved Game</title><h1>Version A</h1>" });
    assert.strictEqual(up.status, 201);
    const game = await up.json();
    const playUrl = APP + "/g/" + game.id + "/";
    assert.match(await (await fetch(playUrl)).text(), /Version A/);

    // Nicht-Admins kommen nicht an Sicherungen
    const anna = await (await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email: "anna@example.com" }) })).json();
    const annaCookie = (await fetch(APP + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: new URL(anna.devLink).searchParams.get("token") }) })).headers.get("set-cookie").split(";")[0];
    assert.strictEqual((await fetch(APP + "/api/admin/backups", { headers: { ...H, cookie: annaCookie } })).status, 403);

    // Sicherung über den Admin-Bereich
    const adm = (method = "GET") => fetch(APP + "/api/admin/backups" + (method === "GET" ? "?remote=1" : ""), { method, headers: { ...H, cookie } }).then(r => r.json().then(j => ({ status: r.status, ...j })));
    assert.strictEqual((await adm("POST")).status, 202);
    let info;
    for (let i = 0; i < 50; i++) { info = await adm(); if (info.status.lastOk || info.status.lastError) break; await wait(100); }
    assert.ok(info.status.lastOk, "Sicherung fertig: " + JSON.stringify(info.status));
    assert.strictEqual(info.status.lastUploaded, true);
    assert.strictEqual(info.backups.length, 1);
    assert.ok(info.backups[0].local && info.backups[0].remote);
    assert.strictEqual(fake.objects.size, 1);
    assert.ok(info.s3 && !JSON.stringify(info).includes(s3c.secretAccessKey), "kein Schlüssel in der Antwort");
    const first = info.backups[0].name;
    const audit = await (await fetch(APP + "/api/admin/audit?q=backup", { headers: { ...H, cookie } })).json();
    assert.ok(audit.audit.some(e => e.action === "backup-ok" && e.actor === "boss@example.com"));
    // Karte im Admin-Bereich zeigt den Stand
    const { chromium } = require("playwright");
    const browser = await chromium.launch();
    try {
      const ctx = await browser.newContext();
      await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: APP }]);
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(APP + "/admin");
      await page.waitForFunction(() => /Last backup/.test(document.querySelector("#backupText").textContent));
      assert.match(await page.textContent("#backupWhere"), /copies in 127\.0\.0\.1:\d+\/lobbly-test/);
      assert.deepStrictEqual(errors, []);
    } finally { await browser.close(); }
    ok("Sicherung per Admin: geprüft, lokal + S3, im Protokoll, nur für Admins, Karte im Admin-Bereich");

    // Danach ändert sich einiges: neue Version, weiterer Account
    await wait(1100); // neuer Name für die zweite Sicherung
    const put = await fetch(APP + "/api/games/" + game.id, { method: "PUT", headers: { authorization: "Bearer " + apiKey, "content-type": "text/html" }, body: "<!doctype html><title>Saved Game</title><h1>Version B</h1>" });
    assert.strictEqual(put.status, 200);
    assert.match(await (await fetch(playUrl)).text(), /Version B/);
    await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email: "later@example.com" }) });

    // Zweite Sicherung per Skript (während der Server läuft); lokal bleibt nur 1, in S3 beide
    // Das Skript liest die Datei; der Server schreibt Änderungen nach spätestens 50 ms bzw. beim Minuten-Abgleich
    await wait(500);
    const out = await script(["scripts/backup.js"], env);
    assert.match(out, /Fertig/);
    assert.strictEqual(fs.readdirSync(path.join(dataDir, "backups")).filter(n => NAME_RE.test(n)).length, 1, "lokal nur die neueste");
    assert.strictEqual(fake.objects.size, 2);
    ok("Sicherung per Skript bei laufendem Server, Aufbewahrung lokal/S3 getrennt");

    // Wiederherstellen der ERSTEN Sicherung (nur noch in S3) bei laufendem Server: wird nur vorbereitet
    const dry = await script(["scripts/restore.js", first], env);
    assert.match(dry, /Prüfung bestanden\. Nichts geändert/);
    assert.ok(!fs.existsSync(path.join(dataDir, ".restore-staging")));
    const staged = await script(["scripts/restore.js", first, "--yes"], env);
    assert.match(staged, /Der Server läuft/);
    assert.match(await (await fetch(playUrl)).text(), /Version B/, "noch nichts übernommen");
    await server.stop();
    server = startServer(env);
    await server.ready;
    assert.match(server.out(), /Sicherung wiederhergestellt/);
    assert.match(await (await fetch(playUrl)).text(), /Version A/, "alte Version wieder da");
    const pre = fs.readdirSync(dataDir).filter(n => n.startsWith("pre-restore-"));
    assert.strictEqual(pre.length, 1, "vorheriger Stand aufgehoben");
    // Die Sitzung des Admins stammt von vor der Sicherung und gilt weiter
    assert.ok((await adm()).backups.length >= 1);
    ok("Wiederherstellung aus S3: vorbereitet, beim Neustart übernommen, alter Stand aufgehoben");

    // Ohne laufenden Server sofort, aus Datei-Pfad; kaputte Sicherung wird abgelehnt
    dbg("stop"); await server.stop(); dbg("stopped");
    const latestLocal = path.join(dataDir, "backups", fs.readdirSync(path.join(dataDir, "backups")).filter(n => NAME_RE.test(n)).sort().pop());
    dbg("restore " + latestLocal); const now = await script(["scripts/restore.js", latestLocal, "--yes"], env);
    assert.match(now, /Fertig\. Jetzt den Server starten/);
    const broken = path.join(dataDir, "backups", "lobbly-2020-01-01T00-00-00Z.tar.gz");
    fs.writeFileSync(broken, fs.readFileSync(latestLocal).subarray(0, 300));
    await assert.rejects(script(["scripts/restore.js", broken, "--yes"], env));
    fs.rmSync(broken); dbg("start");
    server = startServer(env);
    await server.ready;
    assert.match(await (await fetch(playUrl)).text(), /Version B/, "neueste Sicherung übernommen");
    const v2 = await verifyDir(path.join(dataDir)).catch(() => null);
    assert.ok(v2 && v2.summary.games === 1);
    ok("Wiederherstellung ohne Server sofort; beschädigtes Archiv abgelehnt");

    // Falsche S3-Zugangsdaten: Sicherung schlägt fehl, Status zeigt den Fehler, lokale Datei bleibt
    await server.stop();
    server = startServer({ ...env, BACKUP_S3_SECRET_ACCESS_KEY: "falsch" });
    await server.ready;
    assert.strictEqual((await adm("POST")).status, 202);
    for (let i = 0; i < 50; i++) { info = await adm(); if (info.status.lastErrorAt) break; await wait(100); }
    assert.match(info.status.lastError || "", /403 SignatureDoesNotMatch/);
    assert.match(info.remoteError || "", /403/);
    ok("Fehler beim Hochladen wird gemeldet (Status, Protokoll)");
  } finally {
    await server.stop();
    fake.srv.close();
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(t, { recursive: true, force: true });
  console.log("\nAlle Prüfungen bestanden.");
})().catch((e) => { console.error(e); process.exit(1); });
