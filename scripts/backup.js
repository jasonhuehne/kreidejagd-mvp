#!/usr/bin/env node
// Sicherung von Hand anlegen (gleiche Einstellungen wie der Server: DATA_DIR, BACKUP_DIR, BACKUP_S3_* …).
//   node scripts/backup.js          Sicherung anlegen, prüfen, ggf. hochladen, alte aufräumen
//   node scripts/backup.js --list   vorhandene Sicherungen (lokal und S3)
// Darf laufen, während der Server läuft (konsistenter Abzug per SQLite VACUUM INTO). Änderungen der letzten
// Minute, die der Server noch nicht geschrieben hat, fehlen dann; im Admin-Bereich "Back up now" hat sie.
"use strict";
const path = require("path");
const { createBackups } = require("../lib/backup");

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, "..", "data"));
const backups = createBackups({ dataDir, log: (s) => console.log(s) });
const mb = (b) => (b / 1048576).toFixed(1) + " MB";

(async () => {
  if (process.argv.includes("--list")) {
    const { backups: list, remoteError } = await backups.list();
    if (remoteError) console.error("S3 nicht erreichbar:", remoteError);
    if (!list.length) return console.log("Keine Sicherungen in", backups.config.dir);
    for (const b of list) console.log(`${b.name}  ${b.bytes !== undefined ? mb(b.bytes).padStart(9) : ""}  ${[b.local && "lokal", b.remote && "S3"].filter(Boolean).join(" + ")}`);
    return;
  }
  const r = await backups.run({ by: "cli" });
  console.log(`Fertig: ${r.file}`);
  for (const w of r.warnings) console.log("Hinweis:", w);
})().catch((e) => { console.error("Fehler:", e.message); process.exit(1); });
