// Alle Plattform-Grenzen an EINER Stelle. Server, Relay, Upload, Connector und die SDK-Bausteine
// (Chat, Raumzustand, Bestenliste) lesen nur von hier, nichts wird anderswo hart codiert.
//
// Zwei Stufen: "free" (Standard für jeden Account) und "pro" (noch nicht buchbar, Werte liegen bereit).
// Die Stufe eines Spiels ist die Stufe seines Besitzers (user.plan).
//
// Warum so knapp? Die Demo läuft auf einer kleinen Maschine (1 geteilte CPU, 256 MB, Fly hard_limit 1000
// Verbindungen). Teuer ist das Weiterleiten: Eine Nachricht in einem Raum mit n Spielern wird n-1 Mal
// verschickt. Darum begrenzen wir Spieler pro Raum, Nachrichten pro Spieler UND pro Raum, und alles,
// was im Arbeitsspeicher liegt (Presence, Raumzustand, Chat-Verlauf).
//
// Werte: Stand 2026-12-11 nach Jasons Freigabe (5 Nachrichten/s, Free = 3 Lobbys, Pro 9 $/Monat), noch nicht endgültig.
// 2026-12-12 nach Konkurrenz-Abgleich angehoben (Jason): Raumtakt 40/120, Account 250 MB, Abgaben 4/16 KB, Free 3 Bestenlisten.
// Die Werte richten sich nicht nach der Demo-Maschine, sondern nach der Kapazitätsrechnung für einen
// Server um 15 $/Monat (Messung: ein Node-Prozess schafft ~100.000 Zustellungen/s auf einem vollen Kern).
// Änderungen hier = eine Zeile.
"use strict";

const KB = 1024, MB = 1024 * 1024, SEC = 1000, MIN = 60 * SEC;

const PLANS = {
  free: {
    relay: {
      maxPlayersPerRoom: 8,      // Last wächst quadratisch mit der Raumgröße
      maxRoomsPerGame: 3,        // Free = bis 3 Lobbys gleichzeitig (ohne ?room landen alle in derselben); ab 4 = Pro
      msgsPerSecond: 5,          // pro Spieler (Token-Bucket), reicht für Runden-/Partyspiele ...
      burst: 10,                 // ... mit kurzem Puffer
      roomMsgsPerSecond: 40,     // alle Spieler eines Raums zusammen (= 8 × 5/s): max. 280 Zustellungen/s bei 8 Spielern
      maxMessageBytes: 4 * KB,   // eine Nachricht (Spielzug als JSON)
      maxPresenceBytes: 1 * KB,  // Presence pro Spieler (Name, Farbe, Status)
      maxPlayersPerGame: 24,     // gleichzeitig in allen Räumen eines Spiels (3 Lobbys × 8)
      idleCloseMs: 30 * MIN,     // Raum ohne jede Nachricht wird geschlossen
    },
    state: {
      maxBytes: 32 * KB,         // room.state (liegt im Arbeitsspeicher)
    },
    chat: {
      maxChars: 300,
      perSecond: 1,
      burst: 5,
      historySize: 50,           // nur im Speicher, weg wenn der Raum leer ist
    },
    names: {
      maxChars: 24,
    },
    party: {                     // Party-Bausteine (Bildschirm + Handys, Geheimes, Abgaben); alles nur im Arbeitsspeicher
      maxScreensPerRoom: 2,      // Bildschirme (as: "screen") pro Raum, zählen nicht als Spieler
      maxSpectatorsPerRoom: 10,  // Zuschauer (as: "spectator") pro Raum, zählen nicht als Spieler
      secretBytes: 2 * KB,       // room.setSecret: geheime Daten pro Spieler (Rolle, Handkarten)
      submitKeys: 10,            // gleichzeitige Abgaben-Runden pro Raum ("answer", "vote" …)
      submitBytes: 4 * KB,       // ein abgegebener Wert (so groß wie eine Nachricht, reicht für kleine Skizzen)
      maxTeams: 4,               // Game settings: Anzahl Teams (Teams liegen im Raumzustand)
    },
    leaderboard: {
      maxBoards: 3,              // pro Spiel (z. B. leicht/mittel/schwer)
      maxEntries: 100,           // pro Bestenliste, nur der Bestwert pro Spieler
      maxNameChars: 24,
      submitsPerMin: 10,         // pro IP und Spiel
      autoReset: false,          // Game settings: Bestenliste täglich/wöchentlich/monatlich neu starten = Pro
    },
    hosting: {
      maxGamesPerUser: 10,
      maxAccountBytes: 250 * MB, // alle Spiele eines Accounts zusammen
      // Spielgröße hängt vom Spieltyp ab (beim Upload aus dem Code erkannt, lib/blocks.js gameType):
      maxGameBytes: 20 * MB,     // Multiplayer-Spiel: alle Dateien zusammen (jeder Mitspieler lädt alles, Lobby soll schnell starten)
      maxFileBytes: 5 * MB,
      maxFiles: 300,
      singleplayer: {            // Singleplayer (kein Multiplayer im Code): mehr Platz für Grafik/Sound, keine Relay-Last
        maxGameBytes: 50 * MB,
        maxFileBytes: 10 * MB,
        maxFiles: 500,
      },
      uploadsPerHour: 30,
      customAddress: false,      // eigene Adresse wählen (meinspiel.<spiele-domain>) = Pro; Free behält die zufällige ID
      privateGames: false,       // Sichtbarkeit "private": nur mit geheimem Link (Schlüssel im Pfad) spielbar = Pro
    },
    perks: {
      boost: false,              // "Boost my game": Spiel zeitweise oben auf Discover (BOOST unten)
      stats: false,              // Statistik pro Spiel im Dashboard (gesammelt wird für alle, damit nach dem Upgrade schon Verlauf da ist)
      badge: false,              // PRO-Abzeichen am Profil und an den Spielen
      hideBanner: false,         // Hostjam-Banner im Spiel ausblenden ("Hosted with", "Make your own", "Like"; Report bleibt immer)
    },
  },
  pro: {
    relay: {
      maxPlayersPerRoom: 32,
      maxRoomsPerGame: 100,      // mehrere Lobbys gleichzeitig = Pro-Funktion
      msgsPerSecond: 10,
      burst: 20,
      roomMsgsPerSecond: 120,
      maxMessageBytes: 16 * KB,
      maxPresenceBytes: 4 * KB,
      maxPlayersPerGame: 1000,
      idleCloseMs: 30 * MIN,
    },
    state: { maxBytes: 128 * KB },
    chat: { maxChars: 300, perSecond: 1, burst: 5, historySize: 50 },
    names: { maxChars: 24 },
    party: { maxScreensPerRoom: 4, maxSpectatorsPerRoom: 50, secretBytes: 8 * KB, submitKeys: 20, submitBytes: 16 * KB, maxTeams: 8 },
    leaderboard: { maxBoards: 10, maxEntries: 1000, maxNameChars: 24, submitsPerMin: 10, autoReset: true },
    hosting: {
      maxGamesPerUser: 100,
      maxAccountBytes: 2048 * MB,
      maxGameBytes: 100 * MB,
      maxFileBytes: 20 * MB,
      maxFiles: 1000,
      singleplayer: { maxGameBytes: 250 * MB, maxFileBytes: 50 * MB, maxFiles: 2000 },
      uploadsPerHour: 100,
      customAddress: true,
      privateGames: true,
    },
    perks: { boost: true, stats: true, badge: true, hideBanner: true },
  },
};

// Niemand soll die Grenzen zur Laufzeit versehentlich verändern
const freeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === "object") freeze(v); return Object.freeze(o); };
freeze(PLANS);

// Grenzen, die nicht vom Plan abhängen (Schutz des ganzen Servers bzw. gegen Missbrauch pro IP)
const envInt = (name, fallback) => { const n = Number(process.env[name]); return Number.isInteger(n) && n > 0 ? n : fallback; };
const SERVER = {
  maxConnections: envInt("MAX_CONNECTIONS", 900),       // danach "Server voll" statt Absturz (Fly hard_limit 1000)
  maxPerIp: envInt("WS_PER_IP", 40),                    // gleichzeitige Spiel-Verbindungen pro IP (Schulen teilen sich eine IP)
  connectsPerMin: envInt("WS_CONNECTS_PER_MIN", 120),   // neue Verbindungen pro IP und Minute
  graceMs: envInt("RELAY_GRACE_MS", 20 * SEC),          // so lange bleibt der Platz nach einem Abbruch frei
  loginsPer10Min: 10,          // Login-Mails pro IP
  loginMailsPerHour: 5,        // Login-Mails an DIESELBE Adresse, egal von welcher IP (gegen Mail-Bomben)
  reportsPerHour: 10,
  addressChangesPerDay: 5,     // Umbenennungen der Wunsch-Adresse pro Spiel und Tag
  keepOldAddresses: 3,         // so viele frühere Adressen leiten weiter (bleiben für das Spiel reserviert)
};
Object.freeze(SERVER);

// Spielseiten, Profile, Likes und Kommentare (gleich für alle Pläne). Liken/Kommentieren nur mit Account.
const envMin = (name, fallback) => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 0 ? n : fallback; };
const COMMUNITY = {
  descriptionMaxChars: 500,     // Beschreibung eines Spiels
  commentMaxChars: 500,
  bioMaxChars: 200,             // kurze Info im Profil
  handleMin: 3, handleMax: 20,  // Benutzername: a-z, 0-9, _ (öffentlich, statt der E-Mail)
  commentsPerMinute: 2,         // pro Account
  commentsPerDay: 30,
  likesPerMinute: 30,
  commentReportsPerHour: 20,    // Meldungen von Kommentaren pro IP
  commentHideAt: 3,             // so viele verschiedene Meldungen blenden einen Kommentar bis zur Prüfung aus
  newAccountWaitMs: envMin("COMMENT_WAIT_MIN", 10) * MIN, // frische Accounts dürfen erst nach dieser Zeit kommentieren
  coverMaxBytes: 1024 * 1024,   // eigenes Titelbild: PNG, JPEG oder WebP
  avatarMaxBytes: 256 * 1024,   // eigenes Profilbild (quadratisch, im Browser zugeschnitten)
  mediaMax: 8,                  // Bilder und Videos in der Galerie der Spielseite (lib/media.js)
  mediaImageMaxBytes: 2 * 1024 * 1024,  // PNG, JPEG oder WebP (der Browser verkleinert große Bilder vorher)
  mediaVideoMaxBytes: 15 * 1024 * 1024, // MP4 oder WebM, z. B. ein kurzer Clip vom Spiel
  commentsPerPage: 50,
  maxTags: 5,                   // eigene Tags pro Spiel (beschreiben das Spiel, z. B. "quiz", "party")
  tagMaxChars: 20,
};
Object.freeze(COMMUNITY);

// "Boost my game" (Pro): fair und gekennzeichnet, damit Discover nicht gekauft wirkt
const BOOST = {
  durationMs: 24 * 60 * MIN,      // so lange steht ein Spiel oben
  cooldownMs: 0,                  // keine Wartezeit (Jason 2026-12-12): ein Boost gleichzeitig pro Account, jederzeit auf ein anderes Spiel umlegbar
  topSlots: 3,                    // so viele Boosts stehen gleichzeitig oben; sind es mehr, wechseln sie sich ab
  rotateMs: 60 * MIN,             // ... jede Stunde in neuer Reihenfolge
};
Object.freeze(BOOST);
const STATS_DAYS = 30;            // so viele Tage Statistik pro Spiel

const DEFAULT_PLAN = "free";
const planOf = (plan) => (Object.prototype.hasOwnProperty.call(PLANS, plan) ? plan : DEFAULT_PLAN);

// Alle Grenzen einer Stufe; Relay-Grenzen enthalten auch die serverweiten Werte.
function limitsFor(plan) {
  const p = PLANS[planOf(plan)];
  return { plan: planOf(plan), ...p, relay: { ...p.relay, maxPerIp: SERVER.maxPerIp, connectsPerMin: SERVER.connectsPerMin, graceMs: SERVER.graceMs } };
}

// Größe/Dateien eines Spiels je Spieltyp ("singleplayer" | "multiplayer"); das Gesamtbudget des Accounts gilt für beide
const GAME_TYPES = ["singleplayer", "multiplayer"];
function gameLimits(hosting, type) {
  const src = type === "singleplayer" ? hosting.singleplayer : hosting;
  return { maxGameBytes: src.maxGameBytes, maxFileBytes: src.maxFileBytes, maxFiles: src.maxFiles };
}
// Größte Spielgrenze eines Plans (Singleplayer ist immer die größere), z. B. als Transportgrenze für Uploads
const largestGame = (hosting) => { const a = gameLimits(hosting, "singleplayer"), b = gameLimits(hosting, "multiplayer");
  return { maxGameBytes: Math.max(a.maxGameBytes, b.maxGameBytes), maxFileBytes: Math.max(a.maxFileBytes, b.maxFileBytes), maxFiles: Math.max(a.maxFiles, b.maxFiles) }; };

// Größter Wert über alle Stufen (z. B. um eine Anfrage vor dem Login-Check nicht zu früh abzuschneiden)
const maxOverPlans = (group, key) => Math.max(...Object.values(PLANS).map(p => p[group][key]));

// Preise für Pro (Anzeige auf allen Seiten; abgerechnet wird über die Stripe-Preise in lib/billing.js, die müssen dazu passen)
const PRICES = { currency: "USD", symbol: "$", pro: { monthly: 9, yearly: 79 } };
const priceText = (p = PRICES) => ({
  monthly: `${p.symbol}${p.pro.monthly}/month`, yearly: `${p.symbol}${p.pro.yearly}/year`,
  both: `${p.symbol}${p.pro.monthly}/month or ${p.symbol}${p.pro.yearly}/year`,
  monthlyShort: `${p.symbol}${p.pro.monthly}`, yearlyShort: `${p.symbol}${p.pro.yearly}`,
  yearlySaves: Math.round((1 - p.pro.yearly / (p.pro.monthly * 12)) * 100), // Prozent
});

module.exports = { PRICES, priceText, PLANS, SERVER, COMMUNITY, BOOST, STATS_DAYS, DEFAULT_PLAN, GAME_TYPES, planOf, limitsFor, maxOverPlans, gameLimits, largestGame };
