# Missbrauch und Limits selbst testen

Stand 2026-12-14. Zwei Wege: das automatische Skript (schnell, wiederholbar, läuft auch in der CI) und eigene Tests von
Hand mit dem Testspiel `docs/missbrauch-spiel.html`. Hintergrund zu Risiken und Gegenmaßnahmen: `docs/missbrauch.md`.

## Wichtig vorab

- **Nur gegen die eigene Kopie oder sehr sparsam gegen die Demo.** Die Grenzen gelten pro IP: Wer online flutet, sperrt
  sich selbst für 10 Minuten bis 1 Stunde aus (Login, Melden, Feedback). Fly zählt außerdem Traffic.
- **Immer mit einem Zweitkonto** und einem eigenen Testspiel. Das erste Konto einer lokalen Kopie ist Admin und umgeht
  einige Grenzen (privat, eigene Adresse); damit sieht man Lücken, die es nicht gibt.
- Im Beta-Modus gelten die Free-Werte aus `lib/limits.js`. Ändert sich dort etwas, passt sich das Skript selbst an.

## 1. Automatisch: `npm run missbrauch`

Im Projektordner (Windows: Terminal im Ordner `kreidejagd-mvp`):

```
npm install
npx playwright install chromium   # einmalig, für die Sandbox-Prüfung im echten Browser
npm run missbrauch                 # alle sechs Bereiche, ca. 40 Sekunden
node scripts/missbrauch.js flut sandbox   # nur einzelne Bereiche
```

Bereiche: `fehler`, `flut`, `grenzen`, `bestenliste`, `konten`, `sandbox`. Das Skript startet eine frische lokale Kopie
(eigener Port, leerer Datenordner, `TRUST_PROXY=1` wie auf Fly) und täuscht über `X-Forwarded-For` viele Spieler-IPs vor.

Ausgabe pro Versuch:

| Zeichen | Bedeutung |
|---|---|
| ✓ | Plattform hält |
| ✗ LÜCKE | etwas rutscht durch; Exit-Code 1, die CI wird rot |
| ~ | bekanntes, bewusst offenes Restrisiko (steht in `docs/missbrauch.md`) |

Neue Angriffsidee? Einen `check(...)` im passenden Bereich in `scripts/missbrauch.js` ergänzen. Läuft automatisch mit
`npm test` (Suite `missbrauch`).

## 2. Von Hand mit dem Testspiel

1. Mit dem Zweitkonto `docs/missbrauch-spiel.html` hochladen (Dashboard oder KI).
2. Das Spiel in zwei bis drei Tabs öffnen. Jeder Tab ist ein Spieler; das Log unten zeigt, was ankommt und was der Server
   antwortet.
3. Knöpfe drücken und mit der Tabelle vergleichen.

| Knopf | Erwartet |
|---|---|
| Throw 50 errors | Edit-Seite → "Test & errors": höchstens 10 Meldungen pro Seitenaufruf |
| Send 300 messages at once | anderer Tab: etwa 10 sofort, danach höchstens 5 pro Sekunde; Absender bekommt `too_fast` |
| Send 30 chat lines | höchstens 5 sofort, danach 1 pro Sekunde; Links als `[link removed]` |
| Send 5 KB message | `message_too_large`, nichts kommt an |
| Send 70 KB message | nur dieser Tab wird getrennt (verbindet neu), **alle anderen Spiele laufen weiter** |
| Fill room state (40 KB) | `state_too_large` ab 32 KB |
| Set maxPlayers 100 | trotzdem kommt Spieler 9 nicht rein |
| Open another lobby | ab der 4. gleichzeitigen Lobby "rooms full" |
| Submit ohne Spiel-Token (Skript/curl) oder mit doppelt benutztem Token | abgelehnt (403) |
| Submit 999999999 mit Token | ohne "Allowed scores"/"Max points per second" angenommen (bekannt, wird als Ausreißer markiert), mit Bereich oder Rate abgelehnt |
| Submit 15 scores | ab dem 11. in einer Minute abgelehnt |
| Try to escape the sandbox | origin `null`, localStorage/Cookies/Konto/Login-Mail/http alles "blocked" bzw. 401/403 |

## 3. Weitere Handtests ohne Testspiel

- **Viele Tabs:** Spiel in 9 Tabs öffnen; der 9. bekommt "full". 41 Verbindungen aus einem Netz: ab der 41. "too many".
- **Upload:** ZIP mit 600 Dateien, eine 6-MB-Datei in einem Multiplayer-Spiel, 11. Spiel im Konto, 31. Update in einer
  Stunde: jeweils klare Fehlermeldung statt Absturz.
- **Melden:** Dasselbe Spiel aus einem Browser 11-mal melden: ab der 11. "Too many reports". Ein Spiel geht durch anonyme
  Meldungen oder frische Konten nie automatisch offline.
- **Login:** Login-Link sechsmal an dieselbe Adresse anfordern: ab der 6. in einer Stunde "We already sent several
  sign-in links".

## Gefundene und behobene Lücken (2026-12-14)

- **Server-Absturz:** Eine einzelne WebSocket-Nachricht über 64 KB warf einen Fehler ohne Empfänger und startete den
  ganzen Server neu (alle Spiele getrennt). Jetzt wird nur diese Verbindung getrennt (`lib/relay.js`).
- **Mail-Bombe:** Login-Links an dieselbe Adresse waren nur pro IP begrenzt. Jetzt zusätzlich höchstens 5 pro Adresse und
  Stunde (`SERVER.loginMailsPerHour`).
- **Fehlerprotokoll fluten:** 30 erfundene Fehler aus verschiedenen IPs verdrängten echte Fehler. Jetzt fliegt bei vollem
  Protokoll die seltenste Gruppe raus, eine IP legt höchstens 10 neue Gruppen pro Stunde und Spiel an, und "aus dem
  Testlauf" zählt nur mit gültiger Testmarke (vorher fälschbar). Echte Testläufe des Erstellers sind nicht gebremst.
