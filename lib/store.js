// Datenspeicher für die lokale Demo: eine JSON-Datei für Metadaten, Spiele als einzelne HTML-Dateien.
// Absichtlich hinter einer kleinen Schnittstelle, damit man es später gegen eine echte
// Datenbank (z. B. Supabase/Postgres) und einen Objektspeicher tauschen kann.
"use strict";
const fs = require("fs");
const path = require("path");

function createStore(dataDir) {
  const gamesDir = path.join(dataDir, "games");
  const dbFile = path.join(dataDir, "db.json");
  fs.mkdirSync(gamesDir, { recursive: true });

  let db = { users: {}, sessions: {}, logins: {}, games: {}, reports: {}, audit: [], notifications: [], settings: {} };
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

  const gameFile = (id) => path.join(gamesDir, id + ".html");

  return {
    flush,
    // ---------- Nutzer ----------
    userByEmail(email) { return Object.values(db.users).find(u => u.email === email) || null; },
    userById(id) { return db.users[id] || null; },
    userByApiKeyHash(h) { return Object.values(db.users).find(u => u.apiKeyHash === h) || null; },
    createUser(user) { db.users[user.id] = user; save(); return user; },
    updateUser(id, patch) { Object.assign(db.users[id], patch); save(); return db.users[id]; },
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
      save();
    },

    // ---------- Spiele ----------
    gameById(id) { return db.games[id] || null; },
    gamesByOwner(ownerId) { return Object.values(db.games).filter(g => g.ownerId === ownerId).sort((a, b) => b.createdAt - a.createdAt); },
    publicGames() { return Object.values(db.games).filter(g => g.visibility === "public").sort((a, b) => b.updatedAt - a.updatedAt); },
    putGame(game, html) {
      if (html !== undefined) fs.writeFileSync(gameFile(game.id), html);
      db.games[game.id] = game; save(); return game;
    },
    updateGame(id, patch) { Object.assign(db.games[id], patch); save(); return db.games[id]; },
    deleteGame(id) { delete db.games[id]; fs.rmSync(gameFile(id), { force: true }); save(); },
    readGameHtml(id) { try { return fs.readFileSync(gameFile(id), "utf8"); } catch { return null; } },
    allGames() { return Object.values(db.games).sort((a, b) => b.createdAt - a.createdAt); },
    allUsers() { return Object.values(db.users).sort((a, b) => b.createdAt - a.createdAt); },

    // ---------- Moderation: Meldungen, Einstellungen, Protokoll, Benachrichtigungen ----------
    putReport(r) { db.reports[r.id] = r; save(); return r; },
    reportById(id) { return db.reports[id] || null; },
    updateReport(id, patch) { Object.assign(db.reports[id], patch); save(); return db.reports[id]; },
    allReports() { return Object.values(db.reports).sort((a, b) => b.createdAt - a.createdAt); },
    reportsForGame(gameId) { return Object.values(db.reports).filter(r => r.gameId === gameId); },
    getSettings() { return db.settings; },
    updateSettings(patch) { Object.assign(db.settings, patch); save(); return db.settings; },
    addAudit(entry) { db.audit.unshift(entry); db.audit.length = Math.min(db.audit.length, 5000); save(); },
    audit(limit = 200) { return db.audit.slice(0, limit); },
    addNotification(n) { db.notifications.unshift(n); db.notifications.length = Math.min(db.notifications.length, 500); save(); },
    notifications(limit = 100) { return db.notifications.slice(0, limit); },
    markNotificationsRead() { for (const n of db.notifications) n.read = true; save(); },
  };
}

module.exports = { createStore };
