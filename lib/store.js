// Datenspeicher: SQLite-Datei (data/lobbly.db) für alle Metadaten, Spiele als Ordner
// (games/<id>/<version>/…, eine neue Version wird erst komplett geschrieben, dann umgeschaltet).
//
// Aufbau: Alle Daten liegen zusätzlich im Speicher (schnelle, synchrone Lesezugriffe wie bisher).
// Geschrieben wird nur, was sich geändert hat, Zeile für Zeile in einer Transaktion:
//   docs(coll, key, val)   ein JSON-Dokument pro Eintrag (Nutzer, Spiel, Sitzung …)
//   logs(coll, id, val)    nur anhängen: Protokoll (audit) und Mail-Verlauf (mails)
// save(coll, key) merkt einen Eintrag vor, touch(coll) eine ganze Sammlung. Zusätzlich vergleicht
// ein Abgleich jede Minute und beim Beenden alle Einträge mit dem zuletzt Geschriebenen, damit auch
// Änderungen ankommen, die ohne save() an einem Objekt gemacht wurden.
// Eine alte data/db.json wird beim ersten Start übernommen und danach in db.json.migrated umbenannt.
// Die Schnittstelle bleibt klein, damit man später auf Postgres + Objektspeicher wechseln kann.
"use strict";
const fs = require("fs");
const path = require("path");
// node:sqlite ist eingebaut (keine native Abhängigkeit), meldet in Node 22 aber noch "experimental".
const emitWarning = process.emitWarning;
process.emitWarning = function (w, ...rest) { if (/SQLite/.test(String(w && w.message || w))) return; return emitWarning.call(this, w, ...rest); };
const { DatabaseSync } = require("node:sqlite");

// Sammlungen, die Schlüssel -> Objekt sind. oauth ist zweistufig (oauth/<fach>).
const MAPS = ["users", "sessions", "logins", "games", "reports", "leaderboards", "posts", "campaigns", "meta", "comments", "likes", "commentReports", "stats", "jams"];
const SINGLES = ["settings", "notifications"]; // ganze Objekte/Listen als ein Dokument
const LOGS = { audit: 50000, mails: 20000 };   // nur anhängen, neueste zuerst, mit Obergrenze

function openDb(file) {
  const sql = new DatabaseSync(file);
  sql.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS docs (coll TEXT NOT NULL, key TEXT NOT NULL, val TEXT NOT NULL, PRIMARY KEY (coll, key)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, coll TEXT NOT NULL, val TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS logs_coll ON logs (coll, id);`);
  return sql;
}

function createStore(dataDir, { onError = (e) => console.error("store:", e.message) } = {}) {
  const gamesDir = path.join(dataDir, "games");
  const sqlFile = path.join(dataDir, "lobbly.db");
  const jsonFile = path.join(dataDir, "db.json");
  fs.mkdirSync(gamesDir, { recursive: true });
  const sql = openDb(sqlFile);
  const q = {
    put: sql.prepare("INSERT INTO docs (coll, key, val) VALUES (?, ?, ?) ON CONFLICT (coll, key) DO UPDATE SET val = excluded.val"),
    del: sql.prepare("DELETE FROM docs WHERE coll = ? AND key = ?"),
    all: sql.prepare("SELECT coll, key, val FROM docs"),
    logAdd: sql.prepare("INSERT INTO logs (coll, val) VALUES (?, ?)"),
    logAll: sql.prepare("SELECT val FROM logs WHERE coll = ? ORDER BY id DESC LIMIT ?"),
    logTrim: sql.prepare("DELETE FROM logs WHERE coll = ? AND id <= (SELECT id FROM logs WHERE coll = ? ORDER BY id DESC LIMIT 1 OFFSET ?)"),
    count: sql.prepare("SELECT (SELECT COUNT(*) FROM docs) + (SELECT COUNT(*) FROM logs) AS n"),
  };

  let db = { users: {}, sessions: {}, logins: {}, games: {}, reports: {}, audit: [], notifications: [], settings: {}, oauth: {}, leaderboards: {}, posts: {}, campaigns: {}, mails: [], meta: {}, comments: {}, likes: {}, commentReports: {}, stats: {}, jams: {} };
  // Was zuletzt geschrieben wurde: coll -> Map(key -> JSON). Grundlage für den Abgleich.
  const written = new Map();
  const mapOf = (coll) => {
    if (coll.startsWith("oauth/")) { const n = coll.slice(6); return (db.oauth[n] = db.oauth[n] || {}); }
    return db[coll];
  };
  const allColls = () => [...MAPS, ...Object.keys(db.oauth).map(n => "oauth/" + n), ...SINGLES];

  // ---------- Laden (oder einmalig aus db.json übernehmen) ----------
  if (q.count.get().n === 0 && fs.existsSync(jsonFile)) {
    let old = {};
    try { old = JSON.parse(fs.readFileSync(jsonFile, "utf8")); } catch (e) { throw new Error(`db.json lässt sich nicht lesen (${e.message}); nichts übernommen.`); }
    db = { ...db, ...old, oauth: old.oauth || {} };
    sql.exec("BEGIN");
    try {
      for (const [c, max] of Object.entries(LOGS)) for (const e of (db[c] || []).slice(0, max).reverse()) q.logAdd.run(c, JSON.stringify(e));
      for (const c of allColls()) {
        if (SINGLES.includes(c)) { q.put.run(c, "_", JSON.stringify(db[c])); continue; }
        for (const [k, v] of Object.entries(mapOf(c) || {})) q.put.run(c, k, JSON.stringify(v));
      }
      sql.exec("COMMIT");
    } catch (e) { sql.exec("ROLLBACK"); throw e; }
    fs.renameSync(jsonFile, jsonFile + ".migrated");
  }
  db = { users: {}, sessions: {}, logins: {}, games: {}, reports: {}, audit: [], notifications: [], settings: {}, oauth: {}, leaderboards: {}, posts: {}, campaigns: {}, mails: [], meta: {}, comments: {}, likes: {}, commentReports: {}, stats: {}, jams: {} };
  for (const row of q.all.all()) {
    const v = JSON.parse(row.val);
    if (!written.has(row.coll)) written.set(row.coll, new Map());
    written.get(row.coll).set(row.key, row.val);
    if (SINGLES.includes(row.coll)) db[row.coll] = v;
    else if (row.coll.startsWith("oauth/") || MAPS.includes(row.coll)) mapOf(row.coll)[row.key] = v;
  }
  for (const [c, max] of Object.entries(LOGS)) db[c] = q.logAll.all(c, max).map(r => JSON.parse(r.val));

  // ---------- Schreiben ----------
  const dirtyKeys = new Map();  // coll -> Set(key)
  const dirtyColls = new Set();
  const pendingLogs = [];       // [coll, eintrag]
  let timer = null;
  // Schreiben im Hintergrund darf den Prozess nie zum Absturz bringen (z. B. Platte voll): Fehler merken,
  // melden und nach 5 s erneut versuchen. /health zeigt den Fehler, bis wieder ein Schreiben klappt.
  let lastError = null, lastErrorAt = null, lastOkAt = Date.now(), closed = false;
  function tryFlush(full = false) {
    timer = null;
    if (closed) return;
    try { flush(full); if (lastError) { lastError = null; lastErrorAt = null; } lastOkAt = Date.now(); }
    catch (e) {
      const first = !lastError; lastError = e.message; lastErrorAt = Date.now();
      if (first) onError(e);
      if (!timer) { timer = setTimeout(tryFlush, 5000); if (timer.unref) timer.unref(); }
    }
  }
  const schedule = () => { if (!timer) { timer = setTimeout(tryFlush, 50); if (timer.unref) timer.unref(); } };
  function save(coll, key) {
    if (key === undefined) dirtyColls.add(coll);
    else { if (!dirtyKeys.has(coll)) dirtyKeys.set(coll, new Set()); dirtyKeys.get(coll).add(String(key)); }
    schedule();
  }
  function writeKey(coll, key) {
    const w = written.get(coll) || written.set(coll, new Map()).get(coll);
    const v = SINGLES.includes(coll) ? db[coll] : mapOf(coll)[key];
    if (v === undefined) { if (w.has(key)) { q.del.run(coll, key); w.delete(key); } return 0; }
    const s = JSON.stringify(v);
    if (w.get(key) === s) return 0;
    q.put.run(coll, key, s); w.set(key, s); return 1;
  }
  function writeColl(coll) {
    if (SINGLES.includes(coll)) return writeKey(coll, "_");
    let n = 0;
    const m = mapOf(coll), w = written.get(coll);
    for (const k of Object.keys(m)) n += writeKey(coll, k);
    if (w) for (const k of [...w.keys()]) if (!(k in m)) n += writeKey(coll, k);
    return n;
  }
  // Alles Vorgemerkte schreiben. full = true: zusätzlich alle Sammlungen abgleichen.
  function flush(full = false) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!full && !dirtyKeys.size && !dirtyColls.size && !pendingLogs.length) return 0;
    let n = 0;
    const logs = pendingLogs.splice(0);
    try { sql.exec("BEGIN"); } catch (e) { pendingLogs.unshift(...logs); throw e; }
    try {
      for (const [c, e] of logs) { q.logAdd.run(c, JSON.stringify(e)); n++; }
      for (const c of Object.keys(LOGS)) if (dirtyColls.delete(c)) q.logTrim.run(c, c, LOGS[c]);
      if (full) { for (const c of allColls()) n += writeColl(c); dirtyColls.clear(); dirtyKeys.clear(); }
      for (const c of dirtyColls) n += writeColl(c);
      for (const [c, keys] of dirtyKeys) for (const k of keys) n += writeKey(c, k);
      dirtyColls.clear(); dirtyKeys.clear();
      sql.exec("COMMIT");
    } catch (e) { try { sql.exec("ROLLBACK"); } catch { /* Verbindung kaputt */ } pendingLogs.unshift(...logs); throw e; }
    return n;
  }
  const sync = setInterval(() => tryFlush(true), 60 * 1000);
  if (sync.unref) sync.unref();
  function close() { if (closed) return; clearInterval(sync); if (timer) clearTimeout(timer); timer = null; try { flush(true); } finally { closed = true; sql.close(); } }
  // Für /health: antwortet die Datenbank, und klappt das Schreiben?
  function health() {
    if (closed) return { ok: false, error: "closed" };
    try {
      const r = sql.prepare("SELECT count(*) AS n FROM docs").get();
      const pending = pendingLogs.length + dirtyColls.size + [...dirtyKeys.values()].reduce((a, k) => a + k.size, 0);
      return { ok: !lastError, rows: r.n, pending, lastWriteAt: new Date(lastOkAt).toISOString(), ...(lastError ? { error: lastError, errorAt: new Date(lastErrorAt).toISOString() } : {}) };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  function addLog(coll, entry) {
    db[coll].unshift(entry);
    if (db[coll].length > LOGS[coll]) { db[coll].length = LOGS[coll]; dirtyColls.add(coll); }
    pendingLogs.push([coll, entry]); schedule();
  }

  const versionDir = (id, version) => path.join(gamesDir, id, version);

  // Frühere Ein-Datei-Spiele (games/<id>.html) einmalig in den Ordner-Aufbau übernehmen
  for (const g of Object.values(db.games)) {
    if (g.version) continue;
    const old = path.join(gamesDir, g.id + ".html");
    try {
      const html = fs.readFileSync(old);
      fs.mkdirSync(versionDir(g.id, "v1"), { recursive: true });
      fs.writeFileSync(path.join(versionDir(g.id, "v1"), "index.html"), html);
      Object.assign(g, { version: "v1", files: [{ path: "index.html", bytes: html.length }], bytes: html.length });
      fs.rmSync(old, { force: true });
      save("games", g.id);
    } catch { /* Datei fehlt: Spiel bleibt ohne Inhalt */ }
  }

  const api = {
    flush: () => flush(true),
    close,
    health,
    file: sqlFile,
    db: sql,
    // ---------- Nutzer ----------
    userByEmail(email) { return Object.values(db.users).find(u => u.email === email) || null; },
    userById(id) { return db.users[id] || null; },
    userByGoogleSub(sub) { return sub ? Object.values(db.users).find(u => u.googleSub === sub) || null : null; },
    userByApiKeyHash(h) { return Object.values(db.users).find(u => u.apiKeyHash === h) || null; },
    createUser(user) { db.users[user.id] = user; save("users", user.id); return user; },
    updateUser(id, patch) { Object.assign(db.users[id], patch); save("users", id); return db.users[id]; },
    // Account ganz entfernen (Test-Accounts, „Delete account“): Sitzungen, Spiele, Likes, Kommentare gehen mit
    deleteUser(id) {
      for (const [k, r] of Object.entries(db.logins)) if (db.users[id] && r.email === db.users[id].email) { delete db.logins[k]; save("logins", k); }
      for (const [h, ses] of Object.entries(db.sessions)) if (ses.userId === id) delete db.sessions[h];
      for (const g of Object.values(db.games)) if (g.ownerId === id) api.deleteGame(g.id);
      for (const likes of Object.values(db.likes || {})) delete likes[id];
      for (const c of Object.values(db.comments || {})) if (c.userId === id) delete db.comments[c.id];
      const fb = db.oauth.feedback; // Feedback (lib/feedback.js) gehört zur Person und geht mit
      if (fb) { for (const [k, f] of Object.entries(fb)) if (f.userId === id) delete fb[k]; save("oauth/feedback"); }
      // Benachrichtigungen (lib/inbox.js): eigene Glocke, eigene Follows und Follows auf diese Person
      if (db.oauth.inbox) { delete db.oauth.inbox[id]; save("oauth/inbox", id); }
      const fl = db.oauth.follows;
      if (fl) { delete fl[id]; for (const f of Object.values(fl)) if (f.users && f.users[id]) delete f.users[id]; save("oauth/follows"); }
      delete db.users[id]; for (const c of ["sessions", "likes", "comments", "users"]) save(c); },
    // DSGVO: Text (z. B. die E-Mail-Adresse eines gelöschten Accounts) in Protokoll und Mail-Verlauf ersetzen.
    // Die Einträge bleiben (Nachweis, was passiert ist), nennen die Person aber nicht mehr. Liefert die Anzahl.
    scrubLogs(needle, replacement) {
      const n = JSON.stringify(String(needle)).slice(1, -1), r = JSON.stringify(String(replacement)).slice(1, -1);
      if (!n) return 0;
      let count = 0;
      for (const coll of Object.keys(LOGS)) {
        for (const e of db[coll]) {
          const str = JSON.stringify(e);
          if (!str.includes(n)) continue;
          const fixed = JSON.parse(str.split(n).join(r));
          for (const k of Object.keys(e)) delete e[k];
          Object.assign(e, fixed); count++; // gleiches Objekt: auch noch nicht geschriebene Einträge sind damit bereinigt
        }
        sql.prepare("UPDATE logs SET val = replace(val, ?, ?) WHERE coll = ? AND instr(val, ?) > 0").run(n, r, coll, n);
      }
      return count;
    },
    countUsers() { return Object.keys(db.users).length; },

    // ---------- Login-Links und Sitzungen (nur Hashes gespeichert) ----------
    putLogin(hash, rec) { db.logins[hash] = rec; save("logins", hash); },
    takeLogin(hash) { const r = db.logins[hash]; delete db.logins[hash]; save("logins", hash); return r || null; },
    putSession(hash, rec) { db.sessions[hash] = rec; save("sessions", hash); },
    getSession(hash) { return db.sessions[hash] || null; },
    deleteSession(hash) { delete db.sessions[hash]; save("sessions", hash); },
    sessionsOfUser(userId) { return Object.entries(db.sessions).filter(([, s]) => s.userId === userId); },
    // Abgelaufene Login-Links, Sitzungen und OAuth-Einträge entfernen; liefert die Anzahl
    sweep(now = Date.now()) {
      let n = 0;
      for (const k in db.logins) if (db.logins[k].exp < now) { delete db.logins[k]; n++; }
      for (const k in db.sessions) if (db.sessions[k].exp < now) { delete db.sessions[k]; n++; }
      for (const b of Object.values(db.oauth)) for (const k in b) if (b[k].exp && b[k].exp < now) { delete b[k]; n++; }
      for (const c of allColls()) if (c === "logins" || c === "sessions" || c.startsWith("oauth/")) save(c);
      return n;
    },
    countExpired(now = Date.now()) {
      let n = 0;
      for (const r of Object.values(db.logins)) if (r.exp < now) n++;
      for (const r of Object.values(db.sessions)) if (r.exp < now) n++;
      for (const b of Object.values(db.oauth)) for (const r of Object.values(b)) if (r.exp && r.exp < now) n++;
      return n;
    },
    // Datenreste ohne Spiel bzw. Account (lib/cleanup.js): Bestenlisten, Likes, Statistik, Kommentare, Kommentar-Meldungen
    orphanRows() {
      const games = db.games, users = db.users;
      const lists = { leaderboards: Object.keys(db.leaderboards).filter(id => !games[id]), stats: Object.keys(db.stats).filter(id => !games[id]),
        likes: Object.keys(db.likes).filter(id => !games[id]), comments: Object.values(db.comments).filter(c => !games[c.gameId]).map(c => c.id),
        commentReports: Object.keys(db.commentReports).filter(id => !db.comments[id] || !games[db.comments[id].gameId]) };
      const likeUsers = Object.entries(db.likes).filter(([id]) => games[id]).reduce((n, [, l]) => n + Object.keys(l).filter(u => !users[u]).length, 0);
      return { lists, likeUsers, count: Object.values(lists).reduce((n, l) => n + l.length, 0) + likeUsers };
    },
    dropOrphanRows() {
      const { lists, count } = api.orphanRows();
      for (const [coll, ids] of Object.entries(lists)) { for (const id of ids) delete db[coll][id]; if (ids.length) save(coll); }
      let changed = false;
      for (const l of Object.values(db.likes)) for (const u of Object.keys(l)) if (!db.users[u]) { delete l[u]; changed = true; }
      if (changed) save("likes");
      return count;
    },

    // ---------- OAuth für den Connector (Clients, Anfragen, Codes, Freigaben, Tokens) ----------
    // Einfache Schlüssel-Wert-Fächer; Einträge mit exp räumt sweep() ab.
    bucket(name) {
      const b = () => (db.oauth[name] = db.oauth[name] || {});
      const coll = "oauth/" + name;
      return {
        get(k) { return b()[k] || null; },
        put(k, v) { b()[k] = v; save(coll, k); return v; },
        update(k, patch) { if (!b()[k]) return null; Object.assign(b()[k], patch); save(coll, k); return b()[k]; },
        del(k) { delete b()[k]; save(coll, k); },
        values() { return Object.values(b()); },
        delWhere(fn) { for (const [k, v] of Object.entries(b())) if (fn(v)) delete b()[k]; save(coll); },
      };
    },

    // ---------- Spiele ----------
    gameById(id) { return db.games[id] || null; },
    // Spiel über seine Adresse im Link: interne ID, Wunsch-Adresse (Pro) oder eine frühere Adresse.
    // Ergebnis { game, moved } – moved = true heißt: alter Name, auf die aktuelle Adresse umleiten.
    gameByAddress(name) {
      if (db.games[name]) return { game: db.games[name], moved: false };
      for (const g of Object.values(db.games)) {
        if (g.address === name) return { game: g, moved: false };
        if ((g.oldAddresses || []).includes(name)) return { game: g, moved: true };
      }
      return null;
    },
    // Ist der Name schon vergeben (als ID, Adresse oder frühere Adresse eines anderen Spiels)?
    addressTaken(name, exceptId) {
      if (db.games[name] && name !== exceptId) return true;
      return Object.values(db.games).some(g => g.id !== exceptId && (g.address === name || (g.oldAddresses || []).includes(name)));
    },
    gamesByOwner(ownerId) { return Object.values(db.games).filter(g => g.ownerId === ownerId).sort((a, b) => b.createdAt - a.createdAt); },
    publicGames() { return Object.values(db.games).filter(g => g.visibility === "public").sort((a, b) => b.updatedAt - a.updatedAt); },
    // files: Map(pfad -> Buffer) = neue Version. Ohne files ändern sich nur die Angaben.
    putGame(game, files) {
      if (files) {
        const prev = db.games[game.id] && db.games[game.id].version;
        const version = "v" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const dir = versionDir(game.id, version);
        for (const [p, data] of files) {
          fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
          fs.writeFileSync(path.join(dir, p), data);
        }
        game = { ...game, version, files: [...files].map(([p, data]) => ({ path: p, bytes: data.length })) };
        // Alte Version etwas später löschen, damit gerade ladende Spieler sie noch fertig bekommen
        if (prev && prev !== version) setTimeout(() => fs.rmSync(versionDir(game.id, prev), { recursive: true, force: true }), 60 * 1000).unref();
      }
      db.games[game.id] = game; save("games", game.id); return game;
    },
    updateGame(id, patch) { Object.assign(db.games[id], patch); save("games", id); return db.games[id]; },
    deleteGame(id) {
      delete db.games[id]; delete db.leaderboards[id]; delete db.likes[id]; delete db.stats[id];
      for (const c of Object.values(db.comments)) if (c.gameId === id) { delete db.comments[c.id]; delete db.commentReports[c.id]; }
      fs.rmSync(path.join(dataDir, "covers", id), { recursive: true, force: true });
      fs.rmSync(path.join(dataDir, "media", id), { recursive: true, force: true });
      fs.rmSync(path.join(gamesDir, id), { recursive: true, force: true });
      for (const c of ["games", "leaderboards", "likes", "stats"]) save(c, id); save("comments"); save("commentReports"); },
    // Eine Datei der aktuellen Version (Buffer) oder null. Der Pfad ist schon bereinigt und muss in der Dateiliste stehen.
    readGameFile(id, p) {
      const g = db.games[id];
      if (!g || !g.version || !(g.files || []).some(f => f.path === p)) return null;
      try { return fs.readFileSync(path.join(versionDir(id, g.version), p)); } catch { return null; }
    },
    // Alle Dateien der aktuellen Version, z. B. um nur einzelne Dateien zu ersetzen
    readGameFiles(id) {
      const g = db.games[id];
      const out = new Map();
      for (const f of (g && g.files) || []) { const d = api.readGameFile(id, f.path); if (d) out.set(f.path, d); }
      return out;
    },
    readGameHtml(id) { const d = api.readGameFile(id, "index.html"); return d ? d.toString("utf8") : null; },
    allGames() { return Object.values(db.games).sort((a, b) => b.createdAt - a.createdAt); },
    allUsers() { return Object.values(db.users).sort((a, b) => b.createdAt - a.createdAt); },

    // ---------- Bestenlisten: leaderboards[gameId][board] = { order, entries } ----------
    leaderboard(gameId, board) { const g = db.leaderboards[gameId]; return (g && g[board]) || null; },
    leaderboardNames(gameId) { return Object.keys(db.leaderboards[gameId] || {}); },
    putLeaderboard(gameId, board, data) {
      const g = (db.leaderboards[gameId] = db.leaderboards[gameId] || {});
      if (data) g[board] = data; else delete g[board];
      if (!Object.keys(g).length) delete db.leaderboards[gameId];
      save("leaderboards", gameId);
    },

    // ---------- Community: Profile (users[].handle), Likes, Kommentare, gemeldete Kommentare ----------
    userByHandle(handle) { const h = String(handle || "").toLowerCase(); return Object.values(db.users).find(u => u.handle && u.handle.toLowerCase() === h) || null; },
    likesOf(gameId) { return db.likes[gameId] || {}; },
    setLike(gameId, userId, on) {
      const l = (db.likes[gameId] = db.likes[gameId] || {});
      if (on) l[userId] = Date.now(); else delete l[userId];
      if (!Object.keys(l).length) delete db.likes[gameId];
      save("likes", gameId);
    },
    putComment(c) { db.comments[c.id] = c; save("comments", c.id); return c; },
    commentById(id) { return db.comments[id] || null; },
    updateComment(id, patch) { Object.assign(db.comments[id], patch); save("comments", id); return db.comments[id]; },
    commentsForGame(gameId) { return Object.values(db.comments).filter(c => c.gameId === gameId).sort((a, b) => a.createdAt - b.createdAt); },
    commentsByUser(userId) { return Object.values(db.comments).filter(c => c.userId === userId); },
    // Meldungen eines Kommentars: commentReports[commentId] = { reporterKey: { reason, at } }
    reportComment(commentId, key, rec) { const r = (db.commentReports[commentId] = db.commentReports[commentId] || {}); r[key] = rec; save("commentReports", commentId); return r; },
    commentReports(commentId) { return db.commentReports[commentId] || {}; },
    clearCommentReports(commentId) { delete db.commentReports[commentId]; save("commentReports", commentId); },
    reportedComments() { return Object.keys(db.commentReports).map(id => db.comments[id]).filter(Boolean); },

    // ---------- Moderation: Meldungen, Einstellungen, Protokoll, Benachrichtigungen ----------
    putReport(r) { db.reports[r.id] = r; save("reports", r.id); return r; },
    reportById(id) { return db.reports[id] || null; },
    updateReport(id, patch) { Object.assign(db.reports[id], patch); save("reports", id); return db.reports[id]; },
    allReports() { return Object.values(db.reports).sort((a, b) => b.createdAt - a.createdAt); },
    reportsForGame(gameId) { return Object.values(db.reports).filter(r => r.gameId === gameId); },
    getSettings() { return db.settings; },
    updateSettings(patch) { Object.assign(db.settings, patch); save("settings", "_"); return db.settings; },
    addAudit(entry) { addLog("audit", entry); },
    audit(limit = 200) { return db.audit.slice(0, limit); },
    allAudit() { return db.audit; },
    addNotification(n) { db.notifications.unshift(n); db.notifications.length = Math.min(db.notifications.length, 500); save("notifications", "_"); },
    notifications(limit = 100) { return db.notifications.slice(0, limit); },
    markNotificationsRead() { for (const n of db.notifications) n.read = true; save("notifications", "_"); },

    // ---------- Blog, Mails, Newsletter ----------
    // Tageswerte pro Spiel (lib/perks.js): stats[gameId][YYYY-MM-DD] = { plays, joins, peak, minutes }
    statDay(gameId, day) { const g = db.stats[gameId] || (db.stats[gameId] = {}); return g[day] || (g[day] = { plays: 0, joins: 0, peak: 0, minutes: 0 }); },
    statsOf(gameId) { return db.stats[gameId] || {}; },
    pruneStats(gameId, keepFrom) { const g = db.stats[gameId]; if (g) for (const d of Object.keys(g)) if (d < keepFrom) delete g[d]; save("stats", gameId); },
    statsChanged() { save("stats"); },
    setMeta(key, val) { db.meta[key] = val; save("meta", key); return val; },
    meta(key, fallback) { if (db.meta[key] === undefined && fallback !== undefined) { db.meta[key] = fallback; save("meta", key); } return db.meta[key]; },
    allPosts() { return Object.values(db.posts).sort((a, b) => (b.publishedAt || b.createdAt) - (a.publishedAt || a.createdAt)); },
    postById(id) { return db.posts[id] || null; },
    postBySlug(slug) { return Object.values(db.posts).find(p => p.slug === slug) || null; },
    putPost(p) { db.posts[p.id] = p; save("posts", p.id); return p; },
    deletePost(id) { delete db.posts[id]; save("posts", id); },
    allCampaigns() { return Object.values(db.campaigns).sort((a, b) => b.createdAt - a.createdAt); },
    campaignById(id) { return db.campaigns[id] || null; },
    putCampaign(c) { db.campaigns[c.id] = c; save("campaigns", c.id); return c; },
    deleteCampaign(id) { delete db.campaigns[id]; save("campaigns", id); },
    // Game Jams (lib/jams.js)
    allJams() { return Object.values(db.jams).sort((a, b) => b.startsAt - a.startsAt); },
    jamById(id) { return db.jams[id] || null; },
    jamBySlug(slug) { return Object.values(db.jams).find(j => j.slug === slug) || null; },
    putJam(j) { db.jams[j.id] = j; save("jams", j.id); return j; },
    deleteJam(id) { delete db.jams[id]; save("jams", id); },
    addMail(m) { addLog("mails", m); return m; },
    mails({ userId, campaignId, limit = 200 } = {}) { return db.mails.filter(m => (!userId || m.userId === userId) && (!campaignId || m.campaignId === campaignId)).slice(0, limit); },
  };
  return api;
}

module.exports = { createStore };
