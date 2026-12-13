// Startprüfung: Sind alle Pflicht-Einstellungen da und lesbar? Fehler halten den Start an (Exit 1) und nennen
// jede fehlende oder kaputte Einstellung auf einmal, statt dass der Server halb läuft oder später abstürzt.
// Warnungen (z. B. "kein Admin", "Mails gehen nicht raus") stehen im Log, der Server startet trotzdem.
// Die Liste aller Einstellungen steht im README unter "Einstellungen".
"use strict";
const fs = require("fs");
const path = require("path");
const { parseTrustProxy } = require("./net");
const { checkBillingEnv } = require("./billing");
const { checkLegalEnv } = require("./legal");
const { checkGoogleEnv } = require("./google");

const EMAIL_RE = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;

function checkOrigin(name, v, errors, warnings, prod) {
  if (!v) return;
  let u;
  try { u = new URL(v); } catch { errors.push(`${name}="${v}" ist keine gültige Adresse (Beispiel: https://hostjam.io).`); return; }
  if (u.protocol !== "https:" && u.protocol !== "http:") { errors.push(`${name} muss mit https:// beginnen (ist: ${u.protocol}).`); return; }
  if ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) errors.push(`${name} darf nur Protokoll und Domain enthalten, ohne Pfad (ist: ${v}).`);
  if (prod && u.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)) warnings.push(`${name} nutzt http:// statt https://. Login-Cookies sind dann nicht geschützt.`);
}

const isInt = (v, min, max) => /^\d+$/.test(String(v).trim()) && Number(v) >= min && Number(v) <= max;

// env: Umgebung; dataDir: wohin der Server schreibt. Liefert { errors, warnings } (Texte auf Deutsch für den Betreiber).
function checkEnv(env = process.env, { dataDir } = {}) {
  const errors = [], warnings = [];
  const prod = env.NODE_ENV === "production";

  if (env.PORT !== undefined && env.PORT !== "" && !isInt(env.PORT, 1, 65535)) errors.push(`PORT="${env.PORT}" ist keine gültige Portnummer (1 bis 65535).`);
  if (env.NODE_ENV && !["production", "development", "test"].includes(env.NODE_ENV)) warnings.push(`NODE_ENV="${env.NODE_ENV}" ist unbekannt, der Server läuft im lokalen Modus. Online: NODE_ENV=production.`);

  // Eigene Adresse: in Produktion Pflicht, sonst ließen sich Login-Links über den Host-Header auf fremde Domains umbiegen
  if (prod && !env.BASE_URL && !env.APP_ORIGIN) errors.push("NODE_ENV=production braucht BASE_URL (oder APP_ORIGIN), z. B. BASE_URL=https://hostjam.io");
  checkOrigin("BASE_URL", env.BASE_URL, errors, warnings, prod);
  checkOrigin("APP_ORIGIN", env.APP_ORIGIN, errors, warnings, prod);
  checkOrigin("GAMES_ORIGIN", env.GAMES_ORIGIN, errors, warnings, prod);
  if (env.GAMES_ORIGIN && env.APP_ORIGIN) {
    try { if (new URL(env.GAMES_ORIGIN).host === new URL(env.APP_ORIGIN).host) errors.push("GAMES_ORIGIN und APP_ORIGIN müssen verschiedene Domains sein (Spiele getrennt von Login und Konten)."); } catch { /* oben gemeldet */ }
  }
  if (env.GAME_SUBDOMAINS === "1" && !env.GAMES_ORIGIN) warnings.push("GAME_SUBDOMAINS=1 braucht GAMES_ORIGIN, Spiele bleiben unter /g/<adresse>/.");

  try { parseTrustProxy(env.TRUST_PROXY); } catch (e) { errors.push(e.message); }

  const admins = String(env.ADMIN_EMAILS || "").split(",").map(s => s.trim()).filter(Boolean);
  const badAdmins = admins.filter(a => !EMAIL_RE.test(a));
  if (badAdmins.length) errors.push(`ADMIN_EMAILS enthält ungültige Adressen: ${badAdmins.join(", ")} (mehrere mit Komma trennen).`);
  if (prod && !admins.length) warnings.push("ADMIN_EMAILS ist leer, in Produktion gibt es dann keinen Admin.");

  // Mailversand ist in Produktion Pflicht: ohne ihn kann sich niemand anmelden (Login nur per Mail-Link).
  // Nur für Testumgebungen ohne Mail-Konto: ALLOW_NO_MAIL=1, dann stehen die Login-Links im Server-Log.
  if (prod && !env.RESEND_API_KEY) {
    if (env.ALLOW_NO_MAIL === "1") warnings.push("RESEND_API_KEY fehlt (ALLOW_NO_MAIL=1): Login-Links werden nicht verschickt, sondern stehen nur im Server-Log. Nur für Testumgebungen.");
    else errors.push("NODE_ENV=production braucht RESEND_API_KEY für Login-Mails (resend.com). Nur für Testumgebungen ohne Mailversand: ALLOW_NO_MAIL=1.");
  }
  if (prod && env.RESEND_API_KEY && !env.MAIL_FROM) warnings.push("MAIL_FROM fehlt: Resend verschickt dann nur an die eigene Resend-Adresse. Für echte Nutzer eigene, bei Resend bestätigte Domain eintragen, z. B. MAIL_FROM=\"Hostjam <login@hostjam.io>\".");
  for (const k of ["MAIL_FROM", "MAIL_FROM_NEWS"]) {
    if (env[k] && !/<[^\s@<>]+@[^\s@<>]+>\s*$|^[^\s@<>]+@[^\s@<>]+$/.test(env[k].trim())) errors.push(`${k}="${env[k]}" ist kein Absender. Beispiel: Hostjam <login@hostjam.io>`);
  }
  if (env.MAIL_REPLY_TO && !EMAIL_RE.test(env.MAIL_REPLY_TO.trim())) errors.push(`MAIL_REPLY_TO="${env.MAIL_REPLY_TO}" ist keine E-Mail-Adresse.`);

  // Sicherungen (lib/backup.js)
  if (env.BACKUP_S3_BUCKET && !((env.BACKUP_S3_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID) && (env.BACKUP_S3_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY)))
    errors.push("BACKUP_S3_BUCKET ist gesetzt, aber BACKUP_S3_ACCESS_KEY_ID und BACKUP_S3_SECRET_ACCESS_KEY fehlen.");
  if (env.BACKUP_S3_ENDPOINT) checkOrigin("BACKUP_S3_ENDPOINT", env.BACKUP_S3_ENDPOINT, errors, [], false);
  if (env.BACKUP_HOUR !== undefined && env.BACKUP_HOUR !== "" && !isInt(env.BACKUP_HOUR, 0, 23)) errors.push(`BACKUP_HOUR="${env.BACKUP_HOUR}" muss eine Stunde von 0 bis 23 sein (UTC).`);
  for (const k of ["BACKUP_KEEP_LAST", "BACKUP_KEEP_DAILY", "BACKUP_KEEP_WEEKLY", "BACKUP_KEEP_MONTHLY", "BACKUP_LOCAL_KEEP"]) {
    if (env[k] !== undefined && env[k] !== "" && !isInt(env[k], 0, 10000)) errors.push(`${k}="${env[k]}" muss eine ganze Zahl sein.`);
  }
  if (prod && env.BACKUP !== "0" && !env.BACKUP_S3_BUCKET) warnings.push("Sicherungen liegen nur auf derselben Festplatte (BACKUP_S3_BUCKET fehlt). Fällt die Platte aus, sind sie mit weg.");

  if (env.SHUTDOWN_TIMEOUT_MS !== undefined && env.SHUTDOWN_TIMEOUT_MS !== "" && !isInt(env.SHUTDOWN_TIMEOUT_MS, 1000, 300000)) errors.push(`SHUTDOWN_TIMEOUT_MS="${env.SHUTDOWN_TIMEOUT_MS}" muss zwischen 1000 und 300000 liegen.`);
  if (env.LOG_FORMAT && !["json", "text"].includes(env.LOG_FORMAT.toLowerCase())) warnings.push(`LOG_FORMAT="${env.LOG_FORMAT}" ist unbekannt (json oder text).`);
  if (env.KILL_SWITCH === "1") warnings.push("KILL_SWITCH=1: Notschalter ist an, alle Spiele sind offline.");
  if (env.MAINTENANCE === "1") warnings.push("MAINTENANCE=1: Wartungsmodus ist an. Besucher sehen \"Back in a moment\", nur Admins kommen durch.");

  // Bezahlung (lib/billing.js, docs/bezahlung.md)
  checkBillingEnv(env, errors, warnings);

  // Betreiber-Angaben für die Rechtsseiten (lib/legal.js, LEGAL_*)
  checkLegalEnv(env, errors);

  // Google-Login (lib/google.js): aus, solange beide Werte fehlen
  checkGoogleEnv(env, errors, warnings);

  // Datenordner muss beschreibbar sein (Datenbank, Spiele, Sicherungen)
  if (dataDir) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const probe = path.join(dataDir, `.write-test-${process.pid}`);
      fs.writeFileSync(probe, "ok"); fs.rmSync(probe, { force: true });
    } catch (e) { errors.push(`DATA_DIR "${dataDir}" ist nicht beschreibbar: ${e.code || e.message}`); }
  }
  return { errors, warnings };
}

module.exports = { checkEnv };
