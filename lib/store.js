// Datenspeicher für die lokale Demo: eine JSON-Datei für Metadaten, Spiele als Ordner
// (games/<id>/<version>/…, eine neue Version wird erst komplett geschrieben, dann umgeschaltet).
// Absichtlich hinter einer kleinen Schnittstelle, damit man es später gegen eine echte
// Datenbank (z. B. Supabase/Postgres) und einen Objektspeicher tauschen kann.
"use strict";
const fs = require("fs");
const path = require("path");

function createStore(dataDir) {
  const gamesDir = path.join(dataDir, "games");
  const dbFile = path.join(dataDir, "db.json");
  fs.mkdirSync(gamesDir, { recursive: true });

  let db = { users: {}, sessions: {}, logins: {}, games: {}, reports: {}, audit: [], notifications: [], settings: {}, oauth: {}, leaderboards: {}, posts: {}, campaigns: {}, mails: [], meta: {}, comments: {}, likes: {}, commentReports: {}, stats: {} };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(dbFile, "utf8")) }; } catch { /* erste Nutzung */ }

  let saveTimer = null;
  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const tmp = dbFile + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
      fs.renameSync(tmp, dbFile);
    }, 50);
  }
  function flush() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; fs.writeFileSync(dbFile, JSON.stringify(db, null, 1)); } }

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
      save();
    } catch { /* Datei fehlt: Spiel bleibt ohne Inhalt */ }
  }

  const api = {
    flush,
    // ---------- Nutzer ----------
    userByEmail(email) { return Object.values(db.users).find(u => u.email === email) || null; },
    userById(id) { return db.users[id] || null; },
    userByApiKeyHash(h) { return Object.values(db.users).find(u => u.apiKeyHash === h) || null; },
    createUser(user) { db.users[user.id] = user; save(); return user; },
    updateUser(id, patch) { Object.assign(db.users[id], patch); save(); return db.users[id]; },
    // Account ganz entfernen (nur Test-Accounts): Sitzungen, Spiele, Likes, Kommentare gehen mit
    deleteUser(id) {
      for (const [h, ses] of Object.entries(db.sessions)) if (ses.userId === id) delete db.sessions[h];
      for (const g of Object.values(db.games)) if (g.ownerId === id) api.deleteGame(g.id);
      for (const likes of Object.values(db.likes || {})) delete likes[id];
      for (const c of Object.values(db.comments || {})) if (c.userId === id) delete db.comments[c.id];
      delete db.users[id]; save();
    },
    countUsers() { return Object.keys(db.users).length; },

    // ---------- Login-Links und Sitzungen (nur Hashes gespeichert) ----------
    putLogin(hash, rec) { db.logins[hash] = rec; save(); },
    takeLogin(hash) { const r = db.logins[hash]; delete db.logins[hash]; save(); return r || null; },
    putSession(hash, rec) { db.sessions[hash] = rec; save(); },
    getSession(hash) { return db.sessions[hash] || null; },
    deleteSession(hash) { delete db.sessions[hash]; save(); },
    sweep(now = Date.now()) {
      for (const k in db.logins) if (db.logins[k].exp < now) delete db.logins[k];
      for (const k in db.sessions) if (db.sessions[k].exp < now) delete db.sessions[k];
      for (const b of Object.values(db.oauth)) for (const k in b) if (b[k].exp && b[k].exp < now) delete b[k];
      save();
    },

    // ---------- OAuth für den Connector (Clients, Anfragen, Codes, Freigaben, Tokens) ----------
    // Einfache Schlüssel-Wert-Fächer; Einträge mit exp räumt sweep() ab.
    bucket(name) {
      const b = () => (db.oauth[name] = db.oauth[name] || {});
      return {
        get(k) { return b()[k] || null; },
        put(k, v) { b()[k] = v; save(); return v; },
        update(k, patch) { if (!b()[k]) return null; Object.assign(b()[k], patch); save(); return b()[k]; },
        del(k) { delete b()[k]; save(); },
        values() { return Object.values(b()); },
        delWhere(fn) { for (const [k, v] of Object.entries(b())) if (fn(v)) delete b()[k]; save(); },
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
      db.games[game.id] = game; save(); return game;
    },
    updateGame(id, patch) { Object.assign(db.games[id], patch); save(); return db.games[id]; },
    deleteGame(id) {
      delete db.games[id]; delete db.leaderboards[id]; delete db.likes[id]; delete db.stats[id];
      for (const c of Object.values(db.comments)) if (c.gameId === id) { delete db.comments[c.id]; delete db.commentReports[c.id]; }
      fs.rmSync(path.join(dataDir, "covers", id), { recursive: true, force: true });
      fs.rmSync(path.join(gamesDir, id), { recursive: true, force: true }); save(); },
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
      save();
    },

    // ---------- Community: Profile (users[].handle), Likes, Kommentare, gemeldete Kommentare ----------
    userByHandle(handle) { const h = String(handle || "").toLowerCase(); return Object.values(db.users).find(u => u.handle && u.handle.toLowerCase() === h) || null; },
    likesOf(gameId) { return db.likes[gameId] || {}; },
    setLike(gameId, userId, on) {
      const l = (db.likes[gameId] = db.likes[gameId] || {});
      if (on) l[userId] = Date.now(); else delete l[userId];
      if (!Object.keys(l).length) delete db.likes[gameId];
      save();
    },
    putComment(c) { db.comments[c.id] = c; save(); return c; },
    commentById(id) { return db.comments[id] || null; },
    updateComment(id, patch) { Object.assign(db.comments[id], patch); save(); return db.comments[id]; },
    commentsForGame(gameId) { return Object.values(db.comments).filter(c => c.gameId === gameId).sort((a, b) => a.createdAt - b.createdAt); },
    commentsByUser(userId) { return Object.values(db.comments).filter(c => c.userId === userId); },
    // Meldungen eines Kommentars: commentReports[commentId] = { reporterKey: { reason, at } }
    reportComment(commentId, key, rec) { const r = (db.commentReports[commentId] = db.commentReports[commentId] || {}); r[key] = rec; save(); return r; },
    commentReports(commentId) { return db.commentReports[commentId] || {}; },
    clearCommentReports(commentId) { delete db.commentReports[commentId]; save(); },
    reportedComments() { return Object.keys(db.commentReports).map(id => db.comments[id]).filter(Boolean); },

    // ---------- Moderation: Meldungen, Einstellungen, Protokoll, Benachrichtigungen ----------
    putReport(r) { db.reports[r.id] = r; save(); return r; },
    reportById(id) { return db.reports[id] || null; },
    updateReport(id, patch) { Object.assign(db.reports[id], patch); save(); return db.reports[id]; },
    allReports() { return Object.values(db.reports).sort((a, b) => b.createdAt - a.createdAt); },
    reportsForGame(gameId) { return Object.values(db.reports).filter(r => r.gameId === gameId); },
    getSettings() { return db.settings; },
    updateSettings(patch) { Object.assign(db.settings, patch); save(); return db.settings; },
    addAudit(entry) { db.audit.unshift(entry); db.audit.length = Math.min(db.audit.length, 50000); save(); },
    audit(limit = 200) { return db.audit.slice(0, limit); },
    allAudit() { return db.audit; },
    addNotification(n) { db.notifications.unshift(n); db.notifications.length = Math.min(db.notifications.length, 500); save(); },
    notifications(limit = 100) { return db.notifications.slice(0, limit); },
    markNotificationsRead() { for (const n of db.notifications) n.read = true; save(); },

    // ---------- Blog, Mails, Newsletter ----------
    // Tageswerte pro Spiel (lib/perks.js): stats[gameId][YYYY-MM-DD] = { plays, joins, peak, minutes }
    statDay(gameId, day) { const g = db.stats[gameId] || (db.stats[gameId] = {}); return g[day] || (g[day] = { plays: 0, joins: 0, peak: 0, minutes: 0 }); },
    statsOf(gameId) { return db.stats[gameId] || {}; },
    pruneStats(gameId, keepFrom) { const g = db.stats[gameId]; if (g) for (const d of Object.keys(g)) if (d < keepFrom) delete g[d]; },
    statsChanged() { save(); },
    meta(key, fallback) { if (db.meta[key] === undefined && fallback !== undefined) { db.meta[key] = fallback; save(); } return db.meta[key]; },
    allPosts() { return Object.values(db.posts).sort((a, b) => (b.publishedAt || b.createdAt) - (a.publishedAt || a.createdAt)); },
    postById(id) { return db.posts[id] || null; },
    postBySlug(slug) { return Object.values(db.posts).find(p => p.slug === slug) || null; },
    putPost(p) { db.posts[p.id] = p; save(); return p; },
    deletePost(id) { delete db.posts[id]; save(); },
    allCampaigns() { return Object.values(db.campaigns).sort((a, b) => b.createdAt - a.createdAt); },
    campaignById(id) { return db.campaigns[id] || null; },
    putCampaign(c) { db.campaigns[c.id] = c; save(); return c; },
    deleteCampaign(id) { delete db.campaigns[id]; save(); },
    addMail(m) { db.mails.unshift(m); db.mails.length = Math.min(db.mails.length, 20000); save(); return m; },
    mails({ userId, campaignId, limit = 200 } = {}) { return db.mails.filter(m => (!userId || m.userId === userId) && (!campaignId || m.campaignId === campaignId)).slice(0, limit); },
  };
  return api;
}

module.exports = { createStore };
