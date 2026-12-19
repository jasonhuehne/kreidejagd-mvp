// Aufräumen (Admin > Overview > Clean up): alte Links und Datenmüll finden und entfernen.
// check() zählt nur, run() räumt auf. Nichts davon betrifft laufende Spiele, aktive Konten oder Sicherungen.
//
//   expired       abgelaufene Login-Links, Sitzungen, OAuth-Codes/Tokens (macht sonst alle 10 Min store.sweep)
//   oldVersions   alte Spielversionen auf der Platte (eigentlich 1 Min nach dem Update gelöscht; bleibt bei Neustart liegen)
//   orphanGames   Spielordner ohne Spiel in der Datenbank
//   orphanCovers  Titel-, Galerie- und Profilbilder gelöschter Spiele/Accounts und ersetzte oder entfernte Dateien
//   orphanRows    Bestenlisten, Likes, Statistik, Kommentare zu Spielen, die es nicht mehr gibt; Likes gelöschter Accounts
//   staleKeys     geheime Schlüssel von Spielen, die nicht mehr privat sind (würden beim nächsten Privat-Stellen ohnehin neu erzeugt)
//   oldAddresses  (nur auf Wunsch) für Spiele reservierte frühere Adressen freigeben: andere können die Namen dann nehmen
//   oldRestores   (nur auf Wunsch) Ordner pre-restore-* älter als 7 Tage (alter Stand vor einer Wiederherstellung)
"use strict";
const fs = require("fs");
const path = require("path");

const VERSION_GRACE_MS = 10 * 60 * 1000;    // gerade ersetzte Versionen noch ausliefern lassen
const RESTORE_KEEP_MS = 7 * 24 * 3600 * 1000;

function dirSize(p) {
  let n = 0;
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    for (const e of fs.readdirSync(p)) n += dirSize(path.join(p, e));
  } catch { /* weg */ }
  return n;
}
const listDirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };
const listFiles = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name); } catch { return []; } };
const olderThan = (p, ms, now) => { try { return now - fs.statSync(p).mtimeMs > ms; } catch { return false; } };

function createCleanup({ store, dataDir, now = () => Date.now() }) {
  const gamesDir = path.join(dataDir, "games"), coversDir = path.join(dataDir, "covers");

  // Alles finden, was weg kann. Liefert pro Art { count, bytes?, items } (items: was genau, für run()).
  function find({ releaseOldAddresses = false, oldRestores = false } = {}) {
    const t = now();
    const games = new Map(store.allGames().map(g => [g.id, g]));
    const out = {};

    out.expired = { count: store.countExpired(t) };

    const versions = [], orphanGames = [];
    for (const id of listDirs(gamesDir)) {
      const g = games.get(id), dir = path.join(gamesDir, id);
      if (!g) { orphanGames.push(dir); continue; }
      for (const v of listDirs(dir)) if (v !== g.version && olderThan(path.join(dir, v), VERSION_GRACE_MS, t)) versions.push(path.join(dir, v));
    }
    out.oldVersions = { count: versions.length, bytes: versions.reduce((n, p) => n + dirSize(p), 0), items: versions };
    out.orphanGames = { count: orphanGames.length, bytes: orphanGames.reduce((n, p) => n + dirSize(p), 0), items: orphanGames };

    const covers = [];
    for (const id of listDirs(coversDir)) {
      const g = games.get(id), dir = path.join(coversDir, id);
      if (!g) { covers.push(dir); continue; }
      const keep = g.cover && g.cover.file;
      for (const f of listFiles(dir)) if (f !== keep && olderThan(path.join(dir, f), VERSION_GRACE_MS, t)) covers.push(path.join(dir, f));
    }
    // Galerie der Spielseite (lib/media.js): Ordner gelöschter Spiele und entfernte Dateien
    const mediaDir = path.join(dataDir, "media");
    for (const id of listDirs(mediaDir)) {
      const g = games.get(id), dir = path.join(mediaDir, id);
      if (!g) { covers.push(dir); continue; }
      const keep = new Set((g.media || []).map(m => m.file));
      for (const f of listFiles(dir)) if (!keep.has(f) && olderThan(path.join(dir, f), VERSION_GRACE_MS, t)) covers.push(path.join(dir, f));
    }
    // Profilbilder (lib/avatar.js): Ordner gelöschter Accounts und ersetzte Bilder
    const avatarsDir = path.join(dataDir, "avatars");
    for (const id of listDirs(avatarsDir)) {
      const u = store.userById(id), dir = path.join(avatarsDir, id);
      if (!u) { covers.push(dir); continue; }
      const keep = u.avatar && u.avatar.file;
      for (const f of listFiles(dir)) if (f !== keep && olderThan(path.join(dir, f), VERSION_GRACE_MS, t)) covers.push(path.join(dir, f));
    }
    out.orphanCovers = { count: covers.length, bytes: covers.reduce((n, p) => n + dirSize(p), 0), items: covers };

    out.orphanRows = { count: store.orphanRows().count };
    out.staleKeys = { count: [...games.values()].filter(g => g.accessKey && g.visibility !== "private").length };

    const reserved = [...games.values()].filter(g => (g.oldAddresses || []).length);
    out.oldAddresses = { count: reserved.reduce((n, g) => n + g.oldAddresses.length, 0), optional: true, selected: !!releaseOldAddresses,
      items: reserved.map(g => g.id), names: reserved.flatMap(g => g.oldAddresses).slice(0, 50) };

    const restores = listDirs(dataDir).filter(n => /^pre-restore-/.test(n)).map(n => path.join(dataDir, n)).filter(p => olderThan(p, RESTORE_KEEP_MS, t));
    out.oldRestores = { count: restores.length, bytes: restores.reduce((n, p) => n + dirSize(p), 0), optional: true, selected: !!oldRestores, items: restores };
    return out;
  }

  // Für die Anzeige: ohne die Pfadlisten
  function check(opts) {
    const f = find(opts);
    return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { count: v.count, ...(v.bytes !== undefined ? { bytes: v.bytes } : {}), ...(v.optional ? { optional: true } : {}), ...(v.names ? { names: v.names } : {}) }]));
  }

  function run(opts = {}) {
    const f = find(opts);
    const done = {};
    const rm = (list) => { let n = 0; for (const p of list) { try { fs.rmSync(p, { recursive: true, force: true }); n++; } catch { /* nächstes Mal */ } } return n; };
    done.expired = store.sweep(now());
    done.oldVersions = rm(f.oldVersions.items);
    done.orphanGames = rm(f.orphanGames.items);
    done.orphanCovers = rm(f.orphanCovers.items);
    done.orphanRows = store.dropOrphanRows();
    done.staleKeys = 0;
    for (const g of store.allGames()) if (g.accessKey && g.visibility !== "private") { store.updateGame(g.id, { accessKey: undefined }); delete g.accessKey; done.staleKeys++; }
    done.oldAddresses = 0;
    if (opts.releaseOldAddresses) for (const id of f.oldAddresses.items) { const g = store.gameById(id); if (g) { done.oldAddresses += g.oldAddresses.length; store.updateGame(id, { oldAddresses: [] }); } }
    done.oldRestores = opts.oldRestores ? rm(f.oldRestores.items) : 0;
    const bytes = ["oldVersions", "orphanGames", "orphanCovers"].reduce((n, k) => n + f[k].bytes, 0) + (opts.oldRestores ? f.oldRestores.bytes : 0);
    return { done, bytes };
  }

  return { check, run };
}

module.exports = { createCleanup };
