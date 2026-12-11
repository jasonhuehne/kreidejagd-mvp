// Wortfilter gegen Beleidigungen, Hass und grobe Vulgärsprache (Englisch und Deutsch).
// Gilt überall, wo Nutzer etwas benennen: Spielernamen, Chat, Bestenlisten-Namen, Spieltitel, eigene Adresse.
// Harmlose Flüche (damn, crap, Mist …) gehen durch. Die Admin-Wortliste (Moderation) kommt dazu.
//
// Schreibweisen in der Liste:
//   "wort"     ganzes Wort (ab 5 Buchstaben auch mit Endung s, es, en, er, e, n; kürzere mit Endungen ausschreiben)
//   "wort*"    Wortanfang (wort, wörter, wortreich …)
//   "*wort*"   irgendwo im Wort, nur für eindeutige Wörter (sonst Scunthorpe-Problem)
//   "zwei worte"  Wortfolge
// Tricks werden aufgelöst: Groß/klein, Akzente, Leetspeak (4→a, 3→e, 0→o, 1→i, $→s, @→a …), Zeichen im Wort
// (f.u.c.k, f*ck), gesperrte Buchstaben (f u c k) und gedehnte Buchstaben (fuuuck).
"use strict";

const DEFAULT_WORDS = [
  // Englisch: Beleidigungen, Hass, grobe Vulgärsprache
  "*fuck*", "*fuk*", "fck*", "fcuk*", "*motherf*", "cunt*", "twat*", "bitch*", "biatch", "whore*", "slut*", "skank*",
  "*nigger*", "*nigga*", "nig", "nigs", "*faggot*", "fag", "fags", "fagg*", "dyke*", "tranny", "trannies", "retard*", "retarted",
  "spastic", "spaz", "chink*", "gook*", "kike*", "spic", "spics", "wetback*", "paki", "pakis", "coon", "coons", "raghead*", "towelhead*",
  "dick", "dickhead*", "dicks", "cock", "cocks", "cocksuck*", "pussy", "pussies", "asshole*", "arsehole*", "bastard*",
  "wanker*", "wank", "jerkoff*", "dildo*", "blowjob*", "handjob*", "cum", "cumshot*", "jizz*", "porn*", "rape", "raped", "rapist*", "raping",
  "pedo", "pedos", "pedophil*", "paedo*", "molest*", "incest*", "nazi*", "hitler*", "kys", "kill yourself", "kill urself", "go die",
  "sieg heil", "heil hitler", "white power", "gas the", "isis",
  // Deutsch: Beleidigungen, Hass, grobe Vulgärsprache
  "arschloch*", "arschgeige*", "*wichser*", "*hurensohn*", "hurenkind*", "hure", "huren", "fotze*", "*missgeburt*", "spast", "spasti*", "spacko*",
  "schlampe*", "nutte*", "schwuchtel*", "kanake*", "neger*", "zigeuner*", "kinderficker*", "*ficker*", "fick", "ficken", "fickt", "fickdich",
  "fick dich", "verpiss dich", "halt die fresse", "drecksau*", "dreckssau*", "pisser", "mongo", "mongos", "behindi*", "judensau*", "untermensch*",
  "vergasen", "vergast", "endsieg", "wixxer*", "wixer*",
];

const LEET = { "0": "o", "1": "i", "!": "i", "|": "i", "3": "e", "4": "a", "@": "a", "5": "s", "$": "s", "7": "t", "8": "b", "9": "g", "+": "t", "€": "e" };
const ENDINGS = ["", "s", "es", "en", "er", "e", "n", "ern"];

function compile(list) {
  const exact = new Set(), prefix = [], anywhere = [], phrases = [];
  for (const raw of list) {
    let w = String(raw || "").trim().toLowerCase();
    if (!w) continue;
    if (/\s/.test(w)) { const p = w.split(/\s+/).map(norm).join(""); if (p) phrases.push(p); continue; }
    const a = w.startsWith("*"), b = w.endsWith("*");
    w = norm(w.replace(/\*/g, ""));
    if (!w) continue;
    if (a && b) anywhere.push(w); else if (b) prefix.push(w); else exact.add(w);
  }
  return { exact, prefix, anywhere, phrases };
}
// Ein Wort vergleichbar machen: klein, ohne Akzente, Leetspeak aufgelöst, nur Buchstaben
function norm(s) {
  return String(s).toLowerCase().replace(/ß/g, "ss").normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[0-9!|@$+€]/g, (c) => LEET[c] || c).replace(/[^a-z]/g, "");
}
const squeeze = (w) => w.replace(/(.)\1+/g, "$1"); // fuuuck -> fuck

const DEFAULT = compile(DEFAULT_WORDS);
let cache = { key: null, extra: null };
function listsFor(extra) {
  if (!extra || !extra.length) return [DEFAULT];
  const key = extra.join("\n");
  if (cache.key !== key) cache = { key, extra: compile(extra.map(w => /[*\s]/.test(w) ? w : `*${w}*`)) }; // Admin-Begriffe: überall im Wort
  return [DEFAULT, cache.extra];
}

function wordHits(w, L) {
  if (!w) return false;
  const sq = squeeze(w), stretched = sq !== w; // gedehnte Buchstaben nur prüfen, wenn das Wort welche hat (sonst Nigeria ≈ niger)
  for (const v of stretched ? [w, sq] : [w]) {
    const same = (p) => (v === sq && stretched ? squeeze(p) : p);
    if ([...L.exact].some(x => same(x) === v)) return true;
    // Endungen (Mehrzahl, Beugung) nur bei längeren Wörtern; kurze stehen mit Endungen ausgeschrieben in der Liste (spic ≠ spice)
    for (const e of ENDINGS) if (e && v.endsWith(e) && [...L.exact].some(x => x.length >= 5 && same(x) === v.slice(0, v.length - e.length))) return true;
    if (L.prefix.some(p => v.startsWith(same(p)))) return true;
    if (L.anywhere.some(p => v.includes(same(p)))) return true;
  }
  return false;
}

// Liefert für jedes Wort des Textes (getrennt an Leerzeichen/Bindestrichen) true/false, plus ob eine Wortfolge trifft
function scan(text, extra) {
  const parts = String(text || "").split(/([\s\-_]+)/); // Trenner bleiben erhalten (für maskieren)
  const words = parts.map((p, i) => (i % 2 ? null : norm(p)));
  const bad = parts.map(() => false);
  for (const L of listsFor(extra)) {
    words.forEach((w, i) => { if (w && wordHits(w, L)) bad[i] = true; });
    // gesperrte Buchstaben: f u c k / f-u-c-k -> ein Wort
    let run = [];
    const flush = () => {
      if (run.length >= 3 && wordHits(run.map(i => words[i]).join(""), L)) run.forEach(i => { bad[i] = true; });
      run = [];
    };
    words.forEach((w, i) => { if (w === null) return; if (w.length === 1) run.push(i); else flush(); });
    flush();
    // Wortfolgen ("kill yourself") über benachbarte Wörter
    if (L.phrases.length) {
      const idx = words.map((w, i) => (w ? i : -1)).filter(i => i >= 0);
      for (let a = 0; a < idx.length; a++) {
        let joined = "";
        for (let b = a; b < Math.min(idx.length, a + 4); b++) {
          joined += words[idx[b]];
          if (L.phrases.includes(joined) || L.phrases.includes(squeeze(joined))) for (let k = a; k <= b; k++) bad[idx[k]] = true;
        }
      }
    }
  }
  return { parts, bad };
}

// Enthält der Text etwas Gesperrtes?
function isOffensive(text, extra = []) { return scan(text, extra).bad.some(Boolean); }
// Gesperrte Wörter durch Sternchen ersetzen (für Chat): das ganze Wort, damit nichts erratbar bleibt
function maskOffensive(text, extra = []) {
  const { parts, bad } = scan(text, extra);
  // Satzzeichen am Rand bleiben stehen ("Idiot!" -> "*****!")
  return parts.map((p, i) => (bad[i] ? p.replace(/^([.,;:!?"'()\[\]]*)(.*?)([.,;:!?"'()\[\]]*)$/s, (m, a, core, z) => a + "*".repeat(Math.max(3, core.length)) + z) : p)).join("");
}

module.exports = { isOffensive, maskOffensive, DEFAULT_WORDS, norm };
