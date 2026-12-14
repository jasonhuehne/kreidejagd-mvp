// Missbrauchs-Check als Test-Suite: startet scripts/missbrauch.js (alle Bereiche) und schlägt fehl, sobald eine Lücke auftaucht.
// Start: node test/missbrauch.js   (ausführliche Ausgabe und einzelne Bereiche: node scripts/missbrauch.js --help in docs/missbrauch-testen.md)
"use strict";
require("../scripts/missbrauch").main([]).then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
