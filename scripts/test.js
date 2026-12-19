// Test-Runner: startet die Suiten parallel und kann nur die Suiten wählen, die von geänderten Dateien betroffen sind.
//   node scripts/test.js                   alle Suiten (npm test, CI auf main vor dem Deploy)
//   node scripts/test.js --changed main    nur betroffene Suiten seit dem Stand von main (CI bei PRs)
//   node scripts/test.js ui store          nur diese Suiten
//   --list  nur anzeigen, was laufen würde.  TEST_JOBS=2  Anzahl paralleler Suiten (Standard: CPU-Kerne, max. 4)
// Unbekannte Dateien und alles im Server-Kern (server.js, lib/, package.json …) lösen immer ALLE Suiten aus.
"use strict";
const { spawn, execFileSync } = require("child_process");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
// Port-Bereich pro Suite: je 610 Ports (test/port.js wählt daraus 600). Alles bleibt unter 32768, dem Beginn der
// Linux-Ports für ausgehende Verbindungen und listen(0): Sonst kann ein Test-Server auf einen schon belegten Port treffen.
// Reicht für 51 Suiten; danach test/port.js auf weniger Ports pro Suite umstellen.
const portBase = (i) => { const p = 1100 + i * 610; if (p + 600 > 32768) throw new Error("Zu viele Suiten für die Test-Ports"); return p; };
const ALL = ["discover", "qr", "make-own", "metrics", "store", "backup", "betrieb", "konto", "limits", "hosting", "moderation", "chat-upload", "multi-file", "security", "oauth", "bausteine", "leaderboard",
  "configurator", "address", "vorlage", "wortfilter", "ui", "onboarding", "admin-panel", "spielseiten", "pro-vorteile", "demo-spiel", "fehlerseiten", "rechtsseiten", "bezahlung", "privat", "kontoseite", "aufraeumen", "einspruch", "entwickler", "spielbearbeiten", "party", "jams", "ankuendigungen", "google-login", "fremde-apis", "faq", "seo", "profilbild", "feedback", "beta", "handy", "testlauf", "missbrauch", "sackgassen", "benachrichtigungen"];
const SLOW = ["benachrichtigungen", "sackgassen", "missbrauch", "beta", "ui", "spielseiten", "onboarding", "hosting", "demo-spiel"]; // langsamste zuletzt in der Liste = zuerst gestartet
const SDK = ["testlauf", "handy", "fremde-apis", "party", "bausteine", "leaderboard", "configurator", "hosting", "demo-spiel", "vorlage", "wortfilter", "security", "multi-file", "privat", "qr", "make-own"];
const DASHBOARD = ["testlauf", "beta", "ui", "hosting", "multi-file", "pro-vorteile", "address", "leaderboard", "onboarding", "privat", "kontoseite", "spielbearbeiten", "qr", "make-own"];

// Erste passende Regel gilt. "all" = alle Suiten, [] = keine Tests nötig.
const RULES = [
  [/^test\/port\.js$/, "all"],
  [/^test\/([\w-]+)\.js$/, (m) => ALL.includes(m[1]) ? [m[1]] : []],
  [/^test\/fixtures\//, "all"],
  [/^(server\.js|lib\/|package(-lock)?\.json$|Dockerfile$|fly\.toml$|scripts\/test\.js$|\.github\/)/, "all"],
  [/^scripts\/(backup|restore)\.js$/, ["backup"]],
  [/^scripts\/missbrauch\.js$/, ["missbrauch"]],
  [/^(README\.md|screenshots\/|\.gitignore$|scripts\/pixel-art\.js$)/, []],
  [/^docs\/vorlage-spiel\.html$/, ["vorlage"]],
  [/^docs\/demo-spiel\.html$/, ["demo-spiel"]],
  [/^docs\/missbrauch-spiel\.html$/, ["missbrauch"]],
  [/^docs\/ki-anleitung\.md$/, ["vorlage", "chat-upload", "handy", "testlauf"]],
  [/^docs\/.*\.md$/, []],
  // Reines Design: Stylesheet, Schriften, Bilder
  [/^public\/(style\.css|fonts\/|img\/)/, ["benachrichtigungen", "ui", "fehlerseiten", "rechtsseiten", "ankuendigungen"]],
  [/^views\//, ["benachrichtigungen", "ui", "onboarding", "fehlerseiten", "rechtsseiten", "feedback", "sackgassen"]],
  [/^public\/(multiplayer|host)\.js$/, SDK],
  [/^public\/qr\.js$/, ["qr"]],
  [/^public\/make\.html$/, ["make-own", "metrics", "rechtsseiten", "sackgassen"]],
  [/^public\/(dashboard\.html|upload\.js|plans\.js)$/, [...DASHBOARD, "bezahlung", "entwickler", "sackgassen"]],
  [/^public\/account\.html$/, ["benachrichtigungen", "profilbild", "google-login", "ui", "onboarding", "admin-panel", "konto", "bezahlung", "kontoseite", "entwickler", "sackgassen"]],
  [/^public\/(admin\.html|admin-more\.js)$/, ["benachrichtigungen", "profilbild", "admin-panel", "moderation", "ui", "backup", "konto", "aufraeumen", "einspruch", "metrics", "jams", "ankuendigungen", "feedback", "sackgassen"]],
  [/^public\/connect\.html$/, ["oauth", "onboarding", "sackgassen"]],
  [/^public\/cropper\.js$/, ["spielbearbeiten", "profilbild"]],
  [/^public\/(customize|game-tools)\.js$|^public\/game-edit\.html$/, ["configurator", "spielbearbeiten", "spielseiten", "ui", "jams", "testlauf", "sackgassen"]],
  [/^public\/test\.html$/, ["testlauf", "sackgassen"]],
  [/^public\/multiplayer\.d\.ts$/, ["testlauf"]],
  [/^public\/(discover|game-page|profile)\.html$/, ["benachrichtigungen", "profilbild", "google-login", "discover", "spielseiten", "pro-vorteile", "fehlerseiten", "kontoseite", "spielbearbeiten", "qr", "make-own", "sackgassen"]],
  [/^public\/example-game\.html$/, ["hosting"]],
  [/^public\/(index|developers)\.html$/, ["ui", "onboarding", "fehlerseiten", "entwickler", "faq", "seo", "handy", "sackgassen"]],
  [/^public\/login\.html$/, ["google-login", "security", "ui", "rechtsseiten", "metrics", "sackgassen"]],
  [/^public\/verify\.html$/, ["security", "ui", "sackgassen"]],
  [/^public\/join\.html$/, ["party", "sackgassen"]],
  [/^public\/(new|publish)\.html$/, ["onboarding", "ui", "multi-file", "sackgassen"]],
  [/^public\/report\.html$/, ["moderation", "sackgassen"]],
  [/^public\/onboarding\.js$/, ["onboarding", "beta", "ui", "sackgassen"]],
  [/^public\/jams\.js$/, ["jams", "sackgassen"]],
  [/^public\/ui\.js$/, ["benachrichtigungen", "profilbild", "ui", "onboarding", "spielseiten", "admin-panel", "fehlerseiten", "qr", "jams", "ankuendigungen", "feedback", "sackgassen"]],
];

function suitesFor(files) {
  const out = new Set();
  for (const f of files) {
    const rule = RULES.find(([re]) => re.test(f));
    const hit = rule ? (typeof rule[1] === "function" ? rule[1](f.match(rule[0])) : rule[1]) : "all";
    if (hit === "all") return { suites: ALL, why: `${f} betrifft alles` };
    hit.forEach(s => out.add(s));
  }
  return { suites: ALL.filter(s => out.has(s)), why: `${files.length} geänderte Datei(en)` };
}

function run(suites, jobs) {
  return new Promise((resolve) => {
    // Langsame Browser-Suiten zuerst, damit sie nicht am Ende allein laufen
    const queue = suites.map((s, i) => ({ s, i })).sort((a, b) => SLOW.indexOf(b.s) - SLOW.indexOf(a.s));
    const failed = [];
    let active = 0;
    const t0 = Date.now();
    const next = () => {
      if (!queue.length && !active) return resolve({ failed, secs: (Date.now() - t0) / 1000 });
      while (active < jobs && queue.length) {
        const { s, i } = queue.shift();
        active++;
        const started = Date.now();
        let output = "";
        const child = spawn(process.execPath, [path.join("test", s + ".js")], {
          // Beta-Modus (lib/beta.js) ist sonst an; die Suiten prüfen den vollen Stand mit Pro, test/beta.js schaltet ihn selbst ein
          cwd: ROOT, env: { ...process.env, BETA_MODE: process.env.BETA_MODE || "0", QUIET: "1", TEST_PORT_BASE: String(portBase(i)) },
        });
        child.stdout.on("data", d => output += d);
        child.stderr.on("data", d => output += d);
        child.on("close", (code) => {
          active--;
          const secs = ((Date.now() - started) / 1000).toFixed(1);
          if (code === 0) console.log(`✓ ${s} (${secs} s)`);
          else { failed.push(s); console.log(`✗ ${s} (${secs} s, Exit ${code})\n${output.trim().split("\n").map(l => "    " + l).join("\n")}`); }
          next();
        });
      }
    };
    next();
  });
}

async function main() {
  const args = process.argv.slice(2);
  const list = args.includes("--list");
  const ci = args.indexOf("--changed");
  let suites = ALL, why = "alle Suiten";
  if (ci >= 0) {
    const base = args[ci + 1] || "main";
    const files = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    ({ suites, why } = suitesFor(files));
  } else {
    const named = args.filter(a => !a.startsWith("--"));
    if (named.length) {
      const bad = named.filter(n => !ALL.includes(n));
      if (bad.length) { console.error("Unbekannte Suite: " + bad.join(", ")); process.exit(2); }
      suites = ALL.filter(s => named.includes(s)); why = "von Hand gewählt";
    }
  }
  if (list) { console.log(suites.join("\n")); return; }
  if (!suites.length) { console.log(`Keine Tests nötig (${why}).`); return; }
  const jobs = Math.max(1, Number(process.env.TEST_JOBS) || Math.min(4, os.cpus().length));
  console.log(`${suites.length} von ${ALL.length} Suiten, ${jobs} parallel (${why})\n`);
  const { failed, secs } = await run(suites, jobs);
  console.log(`\n${failed.length ? `${failed.length} fehlgeschlagen: ${failed.join(", ")}` : "Alle Suiten bestanden"} in ${secs.toFixed(0)} s.`);
  process.exit(failed.length ? 1 : 0);
}
if (require.main === module) main();

module.exports = { suitesFor };
