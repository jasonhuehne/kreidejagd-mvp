#!/usr/bin/env node
// Sicherung wiederherstellen (Datenbank + Spieldateien + Titelbilder).
//   node scripts/restore.js                  zeigt, was "latest" enthält, und prüft es (ändert nichts)
//   node scripts/restore.js <quelle> --yes   wiederherstellen
//   node scripts/restore.js --list           vorhandene Sicherungen
// <quelle>: "latest" (Standard), Name einer Sicherung (lokal oder aus S3) oder Pfad zu einer .tar.gz-Datei.
// --force: auch übernehmen, wenn die Prüfung Fehler meldet (nur im Notfall).
//
// Läuft der Server nicht: wird sofort übernommen. Läuft er: wird nur vorbereitet, übernommen wird beim
// nächsten Start des Servers (z. B. "fly machine restart" bzw. Dienst neu starten). Der bisherige Stand
// bleibt in DATA_DIR/pre-restore-<zeit>/ liegen und kann so von Hand zurückgeholt werden.
"use strict";
const fs = require("fs");
const path = require("path");
const { createBackups, applyStagedRestore, serverRunning, STAGING } = require("../lib/backup");

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const source = args.find(a => !a.startsWith("--")) || "latest";
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, "..", "data"));
const backups = createBackups({ dataDir });

(async () => {
  if (flag("--list")) {
    const { backups: list, remoteError } = await backups.list();
    if (remoteError) console.error("S3 nicht erreichbar:", remoteError);
    for (const b of list) console.log(`${b.name}  ${[b.local && "lokal", b.remote && "S3"].filter(Boolean).join(" + ")}`);
    if (!list.length) console.log("Keine Sicherungen gefunden.");
    return;
  }
  const yes = flag("--yes");
  console.log(`Datenordner: ${dataDir}`);
  const r = await backups.stage(source, { force: flag("--force") });
  const s = r.summary;
  console.log(`Sicherung:   ${path.basename(r.file)} (erstellt ${s.createdAt || "?"})`);
  console.log(`Inhalt:      ${s.games} Spiele, ${s.docs} Datenbank-Einträge, ${s.logs} Protokollzeilen, ${s.files ?? "?"} Dateien`);
  for (const w of r.warnings) console.log("Hinweis:    ", w);
  for (const e of r.errors) console.log("FEHLER:     ", e);
  if (!r.staged) { console.log("\nNicht wiederhergestellt: Die Sicherung ist nicht in Ordnung (mit --force trotzdem)."); process.exit(1); }
  if (!yes) {
    fs.rmSync(path.join(dataDir, STAGING), { recursive: true, force: true });
    console.log(`\nPrüfung ${r.ok ? "bestanden" : "mit Fehlern"}. Nichts geändert. Zum Wiederherstellen: node scripts/restore.js ${source} --yes`);
    return;
  }
  const pid = serverRunning(dataDir);
  if (pid) {
    console.log(`\nDer Server läuft (PID ${pid}). Die Sicherung ist vorbereitet und wird beim nächsten Start übernommen.`);
    console.log("Jetzt den Server neu starten (Fly: fly machine restart; sonst Dienst neu starten).");
    return;
  }
  const old = applyStagedRestore(dataDir, (m) => console.log("\n" + m));
  if (!old) throw new Error("Nichts übernommen");
  console.log("Fertig. Jetzt den Server starten.");
})().catch((e) => { console.error("Fehler:", e.message); process.exit(1); });
