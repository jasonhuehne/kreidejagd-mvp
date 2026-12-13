// Missbrauchsschutz: Einstellungen, automatische Inhaltsprüfung beim Upload, Meldungen und
// Benachrichtigungen an den Betreiber. Bewusst ein eigenes Modul, damit man die Prüfung später um
// externe Dienste ergänzen kann (z. B. Google Safe Browsing für Links, ein KI-Moderationsmodell für
// Texte/Bilder, Hash-Abgleich bekannter Inhalte), ohne den Server anzufassen.
"use strict";
const { categoryOf } = require("./audit");
const crypto = require("crypto");
const { isText } = require("./bundle");
const { hostsIn, blockedHost } = require("./netguard");

// Alle Werte lassen sich im Admin-Bereich ändern; das hier sind nur die Startwerte.
const DEFAULT_SETTINGS = {
  notifyAt: 3,          // ab so vielen offenen Meldungen (verschiedene Melder) bekommt der Betreiber eine Benachrichtigung
  autoHideAt: 5,        // ab so vielen Punkten wird das Spiel automatisch vorläufig offline genommen (0 = nie automatisch).
                        // Angemeldeter Melder = 1 Punkt, anonymer (nur IP) = ½: ein paar wechselnde Handy-IPs reichen nicht.
  minSignedIn: 1,       // so viele angemeldete (ältere) Accounts müssen dabei sein, sonst nie automatisch offline (0 = egal)
  reporterMinAgeHours: 24, // jüngere Accounts zählen wie anonym (½, nicht für minSignedIn): schnell angelegte Wegwerf-Accounts helfen nicht
  ignoreAfterDismissed: 3, // Melder, deren Meldungen so oft abgewiesen wurden, zählen nicht mehr (0 = nie ignorieren)
  protectDaysAfterReview: 7, // nach Freigabe durch den Admin so viele Tage nicht automatisch offline, nur Benachrichtigung (0 = aus)
  scanMode: "hold",     // "hold": verdächtige Uploads erst nach Freigabe online · "flag": online, aber markiert · "off"
  blockedWords: [],     // eigene Begriffe, die beim Upload auffallen sollen (Kleinschreibung egal)
  blockedHosts: [],     // eigene gesperrte Server (Domain samt Subdomains), zusätzlich zur eingebauten Liste in lib/netguard.js
  killSwitch: false,    // Notschalter: alle Spiele offline, keine Uploads
  killMessage: "",
  emailAdmins: true,    // Admins (ADMIN_EMAILS) bekommen Meldungen, Offline-Nahmen, Upload-Prüfungen und Einsprüche auch per Mail
};

const REPORT_REASONS = {
  illegal: "Illegal content",
  hate: "Violence, hate or harassment",
  sexual: "Sexual content / child safety",
  scam: "Scam, phishing or malware",
  copyright: "Copyright or trademark",
  other: "Something else",
};

// ---------- Automatische Inhaltsprüfung ----------
// Lokale Regeln ohne externe Dienste. Sie fangen die typischen Missbrauchsfälle auf einer
// Spiele-Plattform ab: Phishing-Seiten, Krypto-Miner, Weiterleitungen und verschleierten Code.
// "high" = vor dem Online-Gehen prüfen (bei scanMode "hold"), "medium" = markieren, "low" = nur Hinweis.
const RULES = [
  { id: "miner", level: "high", label: "Crypto miner code",
    test: (h) => /coinhive|coin-hive|cryptonight|webminepool|crypto-?loot|coinimp|stratum\+(?:tcp|ssl)|\bminer\.start\s*\(|\bxmrig\b|deepminer|webmine\.cz|minero\.cc|jsecoin|\bnew\s+(?:CoinHive|CRLT|Client)\.(?:Anonymous|User)\(|\bthrottleMiner\b/i.test(h) },
  { id: "password-form", level: "high", label: "Password field (possible phishing)",
    test: (h) => /<input[^>]*type\s*=\s*["']?password/i.test(h) },
  { id: "payment-fields", level: "high", label: "Card or bank detail fields",
    test: (h) => /<input[^>]*(?:name|id|placeholder|autocomplete)\s*=\s*["'][^"']*(?:cc-number|card.?number|kartennummer|cvv|cvc|iban|sort.?code)/i.test(h) },
  { id: "external-form", level: "high", label: "Form sends data to an outside address",
    test: (h) => /<form[^>]*action\s*=\s*["']?\s*(?:https?:)?\/\//i.test(h) },
  { id: "brand-login", level: "medium", label: "Mentions known brands together with a login",
    test: (h) => /\b(?:paypal|sparkasse|apple id|icloud|microsoft|outlook|gmail|steam|amazon|netflix|instagram|facebook|bank)\b/i.test(h)
      && /\b(?:log ?in|sign ?in|anmelden|passwort|password|verify|bestätigen)\b/i.test(h) },
  { id: "redirect", level: "medium", label: "Redirects to an outside site",
    test: (h) => /(?:location(?:\.href)?\s*=|location\.(?:replace|assign)\s*\()\s*["'`]\s*(?:https?:)?\/\//i.test(h)
      || /<meta[^>]*http-equiv\s*=\s*["']?refresh[^>]*url\s*=/i.test(h) },
  { id: "obfuscation", level: "medium", label: "Obfuscated code",
    test: (h) => /eval\s*\(\s*(?:atob|unescape|decodeURIComponent)\s*\(|eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k|(?:\\x[0-9a-f]{2}){200,}/i.test(h)
      || /String\.fromCharCode\((?:\s*\d+\s*,){80,}/.test(h) },
  { id: "external-frame", level: "medium", label: "Embeds outside sites in a frame",
    test: (h) => /<iframe[^>]*src\s*=\s*["']?\s*(?:https?:)?\/\//i.test(h) },
  { id: "external-script", level: "low", label: "Loads scripts from outside servers",
    test: (h) => /<script[^>]*src\s*=\s*["']?\s*(?:https?:)?\/\//i.test(h) },
];
const LEVELS = { none: 0, low: 1, medium: 2, high: 3 };

function scanHtml(html, settings = {}) {
  const findings = [];
  for (const r of RULES) {
    try { if (r.test(html)) findings.push({ rule: r.id, level: r.level, label: r.label }); } catch { /* Regel defekt: ignorieren */ }
  }
  // Gesperrte Server (IP-Logger, Miner-Pools, vom Admin eingetragene Domains)
  const bad = new Set();
  for (const h of hostsIn(new Map([["x.html", Buffer.from(html)]]))) { const b = blockedHost(h, settings.blockedHosts || []); if (b) bad.add(h); }
  if (bad.size) findings.push({ rule: "blocked-host", level: "high", label: `Connects to a blocked address: ${[...bad].slice(0, 3).join(", ")}` });
  const lower = html.toLowerCase();
  for (const w of settings.blockedWords || []) {
    const word = String(w).trim().toLowerCase();
    if (word && lower.includes(word)) findings.push({ rule: "word", level: "medium", label: `Contains blocked term “${word}”` });
  }
  const level = findings.reduce((m, f) => (LEVELS[f.level] > LEVELS[m] ? f.level : m), "none");
  return { level, findings, at: Date.now() };
}

// Spiel aus mehreren Dateien: alle Textdateien prüfen (HTML, JS, CSS, JSON, SVG …), Funde nennen die Datei.
// Bilder, Sounds und andere Binärdateien prüft lokal nichts (später externer Dienst, siehe Notiz oben).
function scanFiles(files, settings = {}) {
  const findings = [];
  const seen = new Set();
  let skipped = 0;
  for (const [p, data] of files) {
    if (!isText(p)) { skipped++; continue; }
    for (const f of scanHtml(data.toString("utf8"), settings).findings) {
      const key = f.rule + "|" + f.label;
      if (seen.has(key)) continue; // gleiche Regel in mehreren Dateien nur einmal nennen
      seen.add(key);
      findings.push({ ...f, file: p, label: files.size > 1 ? `${f.label} (${p})` : f.label });
    }
  }
  const level = findings.reduce((m, f) => (LEVELS[f.level] > LEVELS[m] ? f.level : m), "none");
  return { level, findings, at: Date.now(), files: files.size, unchecked: skipped };
}

// ---------- Moderation rund um den Speicher ----------
function createModeration({ store, log = console.log, killSwitchEnv = false, onNotify = () => {} }) {
  if (!Object.keys(store.getSettings()).length) store.updateSettings({ ...DEFAULT_SETTINGS });

  const settings = () => ({ ...DEFAULT_SETTINGS, ...store.getSettings(), ...(killSwitchEnv ? { killSwitch: true } : {}) });

  // refs: { userId, gameId } für den Verlauf eines Accounts/Spiels im Admin
  function audit(actor, action, target, detail = "", refs = {}) {
    store.addAudit({ at: Date.now(), actor, action, target, detail, category: categoryOf(action), ...refs });
  }

  // Benachrichtigung im Admin-Bereich und im Log; onNotify (Server) schickt dazu Mails an Admins bzw. den Ersteller.
  function notify(kind, text, ref = {}) {
    store.addNotification({ id: "n_" + crypto.randomBytes(6).toString("hex"), at: Date.now(), kind, text, ...ref, read: false });
    log(`🔔 ${text}`);
    try { onNotify(kind, text, ref); } catch (e) { log("onNotify: " + e.message); }
  }

  // Ist ein Spiel gerade erreichbar? Liefert null (ja) oder den Grund.
  function offlineReason(game) {
    if (settings().killSwitch) return "kill";
    if (!game) return "missing";
    const owner = store.userById(game.ownerId);
    if (owner && owner.blocked) return "owner-blocked";
    if (game.status === "blocked") return "blocked";
    if (game.status === "review") return "review";
    return null;
  }

  // Nach Upload oder neuer Version: prüfen. Liefert die Felder, die am Spiel gespeichert werden.
  // files: Map(pfad -> Buffer) der neuen Version (ein String gilt als einzelne index.html)
  function checkUpload(game, files) {
    const s = settings();
    if (typeof files === "string") files = new Map([["index.html", Buffer.from(files)]]);
    const scan = s.scanMode === "off" ? null : scanFiles(files, s);
    const patch = { scan };
    const heldByScan = game.status === "review" && game.statusBy === "scan";
    // Gesperrt oder wegen Meldungen offline: darüber entscheidet nur der Admin, nicht eine neue Version
    if (game.status === "blocked" || (game.status === "review" && !heldByScan)) return patch;
    const flagged = scan ? scan.findings.filter(f => f.level !== "low") : [];
    if (scan && scan.level === "high" && s.scanMode === "hold") {
      Object.assign(patch, { status: "review", statusBy: "scan", statusAt: Date.now() });
      if (!heldByScan) {
        notify("scan", `Upload “${game.title}” is waiting for approval: ${flagged.filter(f => f.level === "high").map(f => f.label).join(", ")}`, { gameId: game.id });
        audit("system", "scan-hold", game.id, flagged.map(f => f.rule).join(","));
      }
    } else {
      if (heldByScan || !game.status) Object.assign(patch, { status: "active", statusBy: "scan", statusAt: Date.now() });
      if (flagged.length) audit("system", "scan-flag", game.id, flagged.map(f => f.rule).join(","));
    }
    return patch;
  }

  // Gewicht einer Meldung für „automatisch offline“ (0 = zählt nicht). Schutz gegen Missbrauch der Meldefunktion:
  // anonym ½, angemeldet 1, aber junge Accounts nur ½, Melder mit mehrfach abgewiesenen Meldungen 0,
  // der Ersteller selbst 0. Jeder Melder zählt pro Spiel nur einmal (höchstes Gewicht).
  function reporterWeight(x, s, game) {
    if (x.reporterUser && x.reporterUser === game.ownerId) return { w: 0, why: "owner" };
    if (s.ignoreAfterDismissed > 0) {
      const dismissed = store.allReports().filter(o => o.reporter === x.reporter && o.status === "dismissed").length;
      if (dismissed >= s.ignoreAfterDismissed) return { w: 0, why: "dismissed" };
    }
    if (!x.signedIn) return { w: 0.5, why: "anonymous" };
    const u = x.reporterUser ? store.userById(x.reporterUser) : null;
    const age = u ? x.createdAt - (u.createdAt || 0) : 0;
    if (!u || age < (s.reporterMinAgeHours || 0) * 3600 * 1000) return { w: 0.5, why: "new-account" };
    return { w: 1, why: "signed-in", trusted: true };
  }

  // Neue Meldung verarbeiten: speichern, zählen, ggf. benachrichtigen und vorläufig offline nehmen
  function report({ game, reason, text, email, reporterKey }) {
    const r = store.putReport({
      id: "r_" + crypto.randomBytes(6).toString("hex"),
      gameId: game.id, ownerId: game.ownerId, reason, text, email: email || null,
      reporter: crypto.createHash("sha256").update("melder:" + reporterKey).digest("hex").slice(0, 16), // keine IP speichern
      signedIn: reporterKey.startsWith("u:"),
      ...(reporterKey.startsWith("u:") ? { reporterUser: reporterKey.slice(2) } : {}),
      status: "open", createdAt: Date.now(),
    });
    const s = settings();
    const open = store.reportsForGame(game.id).filter(x => x.status === "open");
    const distinct = new Set(open.map(x => x.reporter)).size;
    const byReporter = new Map();
    for (const x of open) {
      const k = reporterWeight(x, s, game), cur = byReporter.get(x.reporter);
      if (!cur || k.w > cur.w) byReporter.set(x.reporter, k);
    }
    const counted = [...byReporter.values()];
    const weight = counted.reduce((a, k) => a + k.w, 0);
    const trusted = counted.filter(k => k.trusted).length;
    const own = byReporter.get(r.reporter);
    if (own && own.w < (r.signedIn ? 1 : 0.5)) store.updateReport(r.id, { weight: own.w, weightWhy: own.why });
    audit("reporter:" + r.reporter, "report", game.id, reason);

    if (s.notifyAt > 0 && distinct >= s.notifyAt && !game.notifiedAt) {
      store.updateGame(game.id, { notifiedAt: Date.now() });
      notify("reports", `“${game.title}” was reported ${distinct} times.`, { gameId: game.id });
    }
    let hidden = false;
    const protectedUntil = game.reviewedAt && s.protectDaysAfterReview > 0 ? game.reviewedAt + s.protectDaysAfterReview * 86400000 : 0;
    if (s.autoHideAt > 0 && weight >= s.autoHideAt && (game.status || "active") === "active") {
      if (trusted < (s.minSignedIn || 0) || protectedUntil > Date.now()) {
        // Genug Punkte, aber nicht genug glaubwürdige Melder bzw. vom Admin kürzlich geprüft: nur Bescheid geben (einmal)
        if (!game.heldBackAt || game.heldBackAt < (game.reviewedAt || 0)) {
          store.updateGame(game.id, { heldBackAt: Date.now() });
          const why = protectedUntil > Date.now() ? "you approved it recently" : `fewer than ${s.minSignedIn} trusted signed-in reporters`;
          notify("reports", `“${game.title}” has ${weight} report points but stays online (${why}). Please take a look.`, { gameId: game.id });
          audit("system", "auto-hide-skip", game.id, `${distinct} reports (${weight} points, ${trusted} trusted) · ${why}`);
        }
      } else {
        store.updateGame(game.id, { status: "review", statusBy: "reports", statusAt: Date.now() });
        audit("system", "auto-hide", game.id, `${distinct} reports (${weight} points)`);
        notify("auto-hide", `“${game.title}” is offline for now after ${distinct} reports and waits for your review.`, { gameId: game.id });
        hidden = true;
      }
    }
    return { report: r, distinct, weight, hidden };
  }

  return { settings, audit, notify, offlineReason, checkUpload, report, scanHtml, scanFiles };
}

module.exports = { createModeration, scanHtml, scanFiles, DEFAULT_SETTINGS, REPORT_REASONS, RULES };
