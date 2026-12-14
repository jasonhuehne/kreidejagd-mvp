// Sicherungen: Datenbank (SQLite-Abzug per VACUUM INTO) und Dateien (games/, covers/, avatars/) als ein .tar.gz.
// Ziel: Ordner (BACKUP_DIR, Standard DATA_DIR/backups) und optional S3-kompatibler Speicher (BACKUP_S3_*).
// Aufbewahrung: die letzten N (BACKUP_KEEP_LAST) und die neueste je Tag, Woche und Monat (BACKUP_KEEP_DAILY/WEEKLY/MONTHLY).
// Wiederherstellen: scripts/restore.js. Läuft der Server, wird nur vorbereitet (DATA_DIR/.restore-staging)
// und beim nächsten Start übernommen; der alte Stand wandert nach DATA_DIR/pre-restore-<zeit>/.
//
// Archiv-Inhalt: lobbly.db, games/<id>/<version>/…, covers/<id>/…, avatars/<user-id>/…, blog-media/<datei>, zuletzt manifest.json
// ({ format, createdAt, app, db: { sha256, bytes, docs, logs }, files, bytes, skipped }).
// Archive sind normale tar.gz-Dateien und lassen sich zur Not auch mit "tar -xzf" öffnen.
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
require("./store"); // blendet die "experimental"-Warnung von node:sqlite aus
const { DatabaseSync } = require("node:sqlite");
const { writeTarGz, extractTarGz } = require("./tar");
const { createS3 } = require("./s3");

const FORMAT = 1;
const NAME_RE = /^lobbly-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z(?:-[a-z0-9]+)?\.tar\.gz$/;
const DATA_ITEMS = ["lobbly.db", "games", "covers", "avatars", "blog-media"];   // was gesichert und beim Wiederherstellen ersetzt wird
const STAGING = ".restore-staging";
const PID_FILE = "server.pid";

const int = (v, d) => (v === undefined || v === "" || isNaN(Number(v)) ? d : Math.max(0, Math.floor(Number(v))));

// Einstellungen aus der Umgebung. enabled: Zeitplan im Server an/aus (lokal aus, in Produktion an).
function backupConfig(env = process.env, dataDir) {
  const s3 = env.BACKUP_S3_BUCKET ? {
    endpoint: env.BACKUP_S3_ENDPOINT || `https://s3.${env.BACKUP_S3_REGION || "us-east-1"}.amazonaws.com`,
    bucket: env.BACKUP_S3_BUCKET,
    region: env.BACKUP_S3_REGION || (env.BACKUP_S3_ENDPOINT && /r2\.cloudflarestorage\.com/.test(env.BACKUP_S3_ENDPOINT) ? "auto" : "us-east-1"),
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY,
    prefix: (env.BACKUP_S3_PREFIX ?? "lobbly-backups/").replace(/^\//, ""),
  } : null;
  return {
    enabled: env.BACKUP === "1" || (env.BACKUP !== "0" && env.NODE_ENV === "production"),
    dir: path.resolve(env.BACKUP_DIR || path.join(dataDir, "backups")),
    hour: Math.min(23, int(env.BACKUP_HOUR, 3)),   // Stunde in UTC
    keep: { last: int(env.BACKUP_KEEP_LAST, 3), daily: int(env.BACKUP_KEEP_DAILY, 7), weekly: int(env.BACKUP_KEEP_WEEKLY, 4), monthly: int(env.BACKUP_KEEP_MONTHLY, 6) },
    // Mit S3 reichen lokal wenige Kopien (schnelles Wiederherstellen); ohne S3 gilt die volle Aufbewahrung auch lokal
    localKeep: s3 ? int(env.BACKUP_LOCAL_KEEP, 2) : null,
    verify: env.BACKUP_VERIFY !== "0",
    s3,
  };
}

const backupName = (d = new Date()) => `lobbly-${d.toISOString().slice(0, 19).replace(/:/g, "-")}Z.tar.gz`;
const timeOf = (name) => { const m = NAME_RE.exec(name); return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : null; };

// Welche Sicherungen bleiben? names: Dateinamen. Die letzten keep.last, dazu die neueste je Tag (daily Tage), je ISO-Woche, je Monat.
function retain(names, keep) {
  const list = names.filter(n => timeOf(n) !== null).sort((a, b) => timeOf(b) - timeOf(a));
  const stay = new Set();
  const pick = (count, bucketOf) => {
    const seen = new Set();
    for (const n of list) {
      if (seen.size >= count) break;
      const b = bucketOf(new Date(timeOf(n)));
      if (!seen.has(b)) { seen.add(b); stay.add(n); }
    }
  };
  for (const n of list.slice(0, keep.last || 0)) stay.add(n);   // die letzten N immer, egal von wann
  pick(keep.daily, d => d.toISOString().slice(0, 10));
  pick(keep.weekly, d => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7))); return t.toISOString().slice(0, 10); });
  pick(keep.monthly, d => d.toISOString().slice(0, 7));
  if (list.length && !stay.size) stay.add(list[0]);   // nie alles löschen
  return { keep: list.filter(n => stay.has(n)), drop: list.filter(n => !stay.has(n)) };
}

function* walk(root, rel = "") {
  let items;
  try { items = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
  for (const it of items.sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? rel + "/" + it.name : it.name;
    if (it.isDirectory()) yield* walk(root, r);
    else if (it.isFile()) yield r;
  }
}

async function fileHash(file) {
  const h = crypto.createHash("sha256");
  for await (const c of fs.createReadStream(file)) h.update(c);
  return h.digest("hex");
}

function dbCounts(file) {
  const d = new DatabaseSync(file, { readOnly: true });
  try {
    const ok = d.prepare("PRAGMA integrity_check").get().integrity_check;
    const has = (t) => !!d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
    if (!has("docs") || !has("logs")) return { ok: "Tabellen docs/logs fehlen", docs: 0, logs: 0, games: [] };
    const games = d.prepare("SELECT val FROM docs WHERE coll = 'games'").all().map(r => JSON.parse(r.val));
    return { ok, docs: d.prepare("SELECT COUNT(*) n FROM docs").get().n, logs: d.prepare("SELECT COUNT(*) n FROM logs").get().n, games };
  } finally { d.close(); }
}

// Prüft einen entpackten Stand (Ordner mit lobbly.db, games/, manifest.json). Ergebnis { ok, errors, warnings, summary }.
async function verifyDir(dir) {
  const errors = [], warnings = [];
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")); } catch { errors.push("manifest.json fehlt oder ist kaputt"); }
  const dbFile = path.join(dir, "lobbly.db");
  let counts = { docs: 0, logs: 0, games: [] };
  if (!fs.existsSync(dbFile)) errors.push("lobbly.db fehlt");
  else {
    try {
      counts = dbCounts(dbFile);
      if (counts.ok !== "ok") errors.push("Datenbank fehlerhaft: " + counts.ok);
    } catch (e) { errors.push("Datenbank lässt sich nicht öffnen: " + e.message); }
    if (manifest && manifest.db) {
      if (manifest.db.sha256 && manifest.db.sha256 !== await fileHash(dbFile)) errors.push("Prüfsumme der Datenbank stimmt nicht");
      if (manifest.db.docs !== undefined && manifest.db.docs !== counts.docs) errors.push(`Datenbank hat ${counts.docs} statt ${manifest.db.docs} Einträge`);
    }
  }
  // Jedes Spiel braucht die Dateien seiner aktuellen Version
  let missing = 0;
  for (const g of counts.games) {
    if (!g.version) continue;
    for (const f of g.files || []) {
      const p = path.join(dir, "games", g.id, g.version, f.path);
      let st = null; try { st = fs.statSync(p); } catch { /* fehlt */ }
      if (!st) { missing++; if (missing <= 5) warnings.push(`Datei fehlt: games/${g.id}/${g.version}/${f.path}`); }
      else if (f.bytes !== undefined && st.size !== f.bytes) warnings.push(`Größe passt nicht: games/${g.id}/${g.version}/${f.path}`);
    }
  }
  if (missing > 5) warnings.push(`… insgesamt ${missing} fehlende Spieldateien`);
  if (manifest && manifest.skipped && manifest.skipped.length) warnings.push(`${manifest.skipped.length} Datei(en) waren beim Sichern schon gelöscht (meist alte Spielversionen)`);
  return {
    ok: !errors.length, errors, warnings,
    summary: { createdAt: manifest && manifest.createdAt, docs: counts.docs, logs: counts.logs, games: counts.games.length, missingFiles: missing, files: manifest && manifest.files, bytes: manifest && manifest.bytes },
  };
}

// Läuft ein Server auf diesem Datenordner? (server.pid, Prozess lebt noch)
function serverRunning(dataDir) {
  try {
    const pid = Number(fs.readFileSync(path.join(dataDir, PID_FILE), "utf8"));
    if (!pid || pid === process.pid) return false;
    process.kill(pid, 0);
    return pid;
  } catch (e) { return e.code === "EPERM" ? true : false; }
}

// Vorbereiteten Stand (DATA_DIR/.restore-staging mit READY) übernehmen. Nur ohne laufenden Server aufrufen.
// Gibt den Ordner mit dem bisherigen Stand zurück oder null, wenn nichts anstand.
function applyStagedRestore(dataDir, log = () => {}) {
  const staging = path.join(dataDir, STAGING);
  if (!fs.existsSync(path.join(staging, "READY"))) return null;
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
  let old = path.join(dataDir, `pre-restore-${stamp}`);
  for (let i = 2; fs.existsSync(old); i++) old = path.join(dataDir, `pre-restore-${stamp}-${i}`);
  fs.mkdirSync(old, { recursive: true });
  // Erst den bisherigen Stand beiseite, dann den neuen hinein. Geht etwas schief, wird alles zurückgedreht.
  const moved = [];
  try {
    for (const item of [...DATA_ITEMS, "lobbly.db-wal", "lobbly.db-shm"]) {
      const p = path.join(dataDir, item);
      if (fs.existsSync(p)) { fs.renameSync(p, path.join(old, item)); moved.push([path.join(old, item), p]); }
    }
    for (const item of DATA_ITEMS) {
      const p = path.join(staging, item);
      if (fs.existsSync(p)) { fs.renameSync(p, path.join(dataDir, item)); moved.push([path.join(dataDir, item), p]); }
    }
  } catch (e) {
    for (const [from, to] of moved.reverse()) { try { fs.renameSync(from, to); } catch { /* weiter zurückdrehen */ } }
    throw new Error(`Wiederherstellen abgebrochen, alter Stand bleibt: ${e.message}`);
  }
  fs.mkdirSync(path.join(dataDir, "games"), { recursive: true });
  const info = (() => { try { return JSON.parse(fs.readFileSync(path.join(staging, "READY"), "utf8")); } catch { return {}; } })();
  fs.rmSync(staging, { recursive: true, force: true });
  log(`Sicherung wiederhergestellt (${info.source || "?"}). Vorheriger Stand: ${old}`);
  return old;
}

function createBackups({ dataDir, config, store = null, log = () => {}, audit = () => {} }) {
  const cfg = config || backupConfig(process.env, dataDir);
  const s3 = cfg.s3 ? createS3(cfg.s3) : null;
  let running = null;
  let timer = null;

  const localList = () => { try { return fs.readdirSync(cfg.dir).filter(n => NAME_RE.test(n)); } catch { return []; } };
  const status = () => (store ? store.meta("backup") : null) || {};
  const setStatus = (patch) => { if (store) store.setMeta("backup", { ...status(), ...patch }); };

  async function list({ remote = true } = {}) {
    const local = localList().map(n => ({ name: n, at: timeOf(n), bytes: fs.statSync(path.join(cfg.dir, n)).size, local: true }));
    let remoteList = [], remoteError = null;
    if (s3 && remote) {
      try { remoteList = (await s3.list(cfg.s3.prefix)).map(o => ({ name: o.key.slice(cfg.s3.prefix.length), bytes: o.size })).filter(o => NAME_RE.test(o.name)); }
      catch (e) { remoteError = e.message; }
    }
    const byName = new Map();
    for (const b of local) byName.set(b.name, { ...b, remote: false });
    for (const b of remoteList) byName.set(b.name, { ...(byName.get(b.name) || { name: b.name, at: timeOf(b.name), bytes: b.bytes, local: false }), remote: true });
    return { backups: [...byName.values()].sort((a, b) => b.at - a.at), remoteError };
  }

  async function prune() {
    const removed = [];
    const localKeep = cfg.localKeep === null ? cfg.keep : null;
    const local = localList();
    const drop = localKeep ? retain(local, localKeep).drop : local.sort((a, b) => timeOf(b) - timeOf(a)).slice(Math.max(1, cfg.localKeep));
    for (const n of drop) { fs.rmSync(path.join(cfg.dir, n), { force: true }); removed.push(n); }
    if (s3) {
      const names = (await s3.list(cfg.s3.prefix)).map(o => o.key.slice(cfg.s3.prefix.length)).filter(n => NAME_RE.test(n));
      for (const n of retain(names, cfg.keep).drop) { await s3.del(cfg.s3.prefix + n); removed.push("s3:" + n); }
    }
    return removed;
  }

  // Eine Sicherung anlegen. Ergebnis { name, file, bytes, files, ms, verified, uploaded, removed }.
  async function run({ by = "schedule" } = {}) {
    if (running) return running;
    running = (async () => {
      const t0 = Date.now();
      fs.mkdirSync(cfg.dir, { recursive: true });
      let name = backupName();
      if (fs.existsSync(path.join(cfg.dir, name))) name = name.replace(".tar.gz", `-${crypto.randomBytes(2).toString("hex")}.tar.gz`);
      const tmp = fs.mkdtempSync(path.join(cfg.dir, ".tmp-"));
      try {
        // 1. Datenbank: konsistenter Abzug, auch während der Server schreibt
        const snap = path.join(tmp, "lobbly.db");
        const dbFile = path.join(dataDir, "lobbly.db");
        if (store) { store.flush(); store.db.prepare("VACUUM INTO ?").run(snap); }
        else {
          if (!fs.existsSync(dbFile)) throw new Error(`Keine Datenbank gefunden: ${dbFile}`);
          const d = new DatabaseSync(dbFile, { readOnly: true });
          try { d.prepare("VACUUM INTO ?").run(snap); } finally { d.close(); }
        }
        const counts = dbCounts(snap);
        if (counts.ok !== "ok") throw new Error("Abzug der Datenbank ist fehlerhaft: " + counts.ok);
        const manifest = {
          format: FORMAT, createdAt: new Date().toISOString(), by, app: process.env.GIT_SHA || null,
          db: { sha256: await fileHash(snap), bytes: fs.statSync(snap).size, docs: counts.docs, logs: counts.logs, games: counts.games.length },
          files: 0, bytes: 0, skipped: [],
        };
        // 2. Dateien: Spiele und Titelbilder
        async function* entries() {
          yield { name: "lobbly.db", file: snap };
          for (const dir of ["games", "covers", "avatars", "blog-media"]) {
            for (const rel of walk(path.join(dataDir, dir))) {
              let size = 0; try { size = fs.statSync(path.join(dataDir, dir, rel)).size; } catch { /* gleich weg */ }
              manifest.files++; manifest.bytes += size;
              yield { name: `${dir}/${rel}`, file: path.join(dataDir, dir, rel) };
            }
          }
          yield { name: "manifest.json", data: Buffer.from(JSON.stringify({ ...manifest, files: manifest.files - manifest.skipped.length }, null, 2)) };
        }
        const part = path.join(tmp, name);
        await writeTarGz(part, entries(), (n) => manifest.skipped.push(n));
        // 3. Probe: entpacken und prüfen, ob sich daraus ein vollständiger Stand ergibt
        let verified = null;
        if (cfg.verify) {
          const check = path.join(tmp, "check");
          await extractTarGz(part, check);
          verified = await verifyDir(check);
          fs.rmSync(check, { recursive: true, force: true });
          if (!verified.ok) throw new Error("Probe-Wiederherstellung fehlgeschlagen: " + verified.errors.join("; "));
        }
        const file = path.join(cfg.dir, name);
        fs.renameSync(part, file);
        const bytes = fs.statSync(file).size;
        // 4. Hochladen und alte Sicherungen aufräumen
        let uploaded = false;
        if (s3) { await s3.putFile(cfg.s3.prefix + name, file); uploaded = true; }
        const removed = await prune();
        const res = { name, file, bytes, files: manifest.files - manifest.skipped.length, ms: Date.now() - t0, verified: verified ? verified.ok : null, warnings: verified ? verified.warnings : [], uploaded, removed };
        setStatus({ lastOk: Date.now(), lastName: name, lastBytes: bytes, lastFiles: res.files, lastMs: res.ms, lastUploaded: uploaded, lastError: null, lastErrorAt: null });
        log(`Sicherung ${name}: ${(bytes / 1048576).toFixed(1)} MB, ${res.files} Dateien, ${res.ms} ms${uploaded ? ", hochgeladen" : ""}${removed.length ? `, ${removed.length} alte entfernt` : ""}`);
        audit(by, "backup-ok", name, `${(bytes / 1048576).toFixed(1)} MB${uploaded ? ", S3" : ""}`);
        return res;
      } catch (e) {
        setStatus({ lastError: e.message, lastErrorAt: Date.now() });
        console.error("Sicherung fehlgeschlagen:", e.message);
        audit(by, "backup-failed", name, e.message);
        throw e;
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
        running = null;
      }
    })();
    return running;
  }

  // Sicherung als Datei bereitstellen: Pfad, Name einer Sicherung (lokal oder S3) oder "latest"
  async function fetch(source = "latest") {
    if (source !== "latest" && fs.existsSync(source) && fs.statSync(source).isFile()) return path.resolve(source);
    let name = source;
    if (source === "latest") {
      const { backups } = await list();
      if (!backups.length) throw new Error("Keine Sicherung gefunden");
      name = backups[0].name;
    }
    if (!NAME_RE.test(name)) throw new Error(`Sicherung nicht gefunden: ${source}`);
    const local = path.join(cfg.dir, name);
    if (fs.existsSync(local)) return local;
    if (!s3) throw new Error(`Sicherung nicht gefunden: ${name}`);
    fs.mkdirSync(cfg.dir, { recursive: true });
    const part = local + ".download";
    try { await s3.getFile(cfg.s3.prefix + name, part); } catch (e) { fs.rmSync(part, { force: true }); throw e; }
    fs.renameSync(part, local);
    return local;
  }

  // Sicherung entpacken und prüfen; legt DATA_DIR/.restore-staging an. Übernommen wird erst mit applyStagedRestore().
  async function stage(source = "latest", { force = false } = {}) {
    const file = await fetch(source);
    const staging = path.join(dataDir, STAGING);
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    await extractTarGz(file, staging);
    const result = await verifyDir(staging);
    if (!result.ok && !force) { fs.rmSync(staging, { recursive: true, force: true }); return { file, ...result, staged: false }; }
    fs.writeFileSync(path.join(staging, "READY"), JSON.stringify({ source: path.basename(file), at: new Date().toISOString() }));
    return { file, ...result, staged: true };
  }

  // Täglich zur eingestellten Stunde (UTC); holt verpasste Sicherungen nach (z. B. nach Neustart)
  function due(now = Date.now()) {
    const last = status().lastOk || 0;
    const day = (t) => new Date(t).toISOString().slice(0, 10);
    return !last || now - last >= 26 * 3600e3 || (day(last) !== day(now) && new Date(now).getUTCHours() >= cfg.hour);
  }
  function start() {
    if (!cfg.enabled || timer) return;
    const tick = () => { if (due()) run().catch(() => {}); };
    timer = setInterval(tick, 10 * 60 * 1000); timer.unref();
    setTimeout(tick, 60 * 1000).unref();
    log(`Sicherungen an: täglich ab ${cfg.hour}:00 UTC nach ${cfg.dir}${s3 ? ` und S3 (${new URL(cfg.s3.endpoint).host}/${cfg.s3.bucket})` : ""}`);
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  // Für Admin-Ansicht: keine Schlüssel
  const info = () => ({
    enabled: cfg.enabled, dir: cfg.dir, hour: cfg.hour, keep: cfg.keep, localKeep: cfg.localKeep, verify: cfg.verify,
    s3: s3 ? { host: new URL(cfg.s3.endpoint).host, bucket: cfg.s3.bucket, prefix: cfg.s3.prefix } : null,
    running: !!running, status: status(), sameDisk: !s3 && cfg.dir.startsWith(path.resolve(dataDir) + path.sep),
  });

  return { run, list, prune, fetch, stage, due, start, stop, info, config: cfg };
}

// Server-Kennung im Datenordner, damit restore.js weiß, ob gerade ein Server läuft
function writePidFile(dataDir) {
  const f = path.join(dataDir, PID_FILE);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(f, String(process.pid));
  return () => { try { if (fs.readFileSync(f, "utf8") === String(process.pid)) fs.rmSync(f); } catch { /* weg */ } };
}

module.exports = { createBackups, backupConfig, retain, backupName, verifyDir, applyStagedRestore, serverRunning, writePidFile, STAGING, NAME_RE };
