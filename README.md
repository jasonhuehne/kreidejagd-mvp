# Hostjam: Multiplayer-Spiele aus dem Chat online stellen

Lokale Demo. Ein Node-Prozess enthält alles:

- **Plattform-Seiten**: Startseite `/` („Free hosting“ vorne, drei Vollbild-Schritte zum Swipen entlang der Customer Journey: Skill herunterladen, in die KI legen, „put it online“; darunter eine Sektion zu den drei Bausteinen Skill, Connector, Hosting/SDK), Entwickler-Infos `/developers`, Anmeldung `/login`, Dashboard `/dashboard`, Entdecken `/discover`, Einfügen `/new`, Melden `/report`. Die Oberfläche ist auf Englisch; alte deutsche Pfade (`/entdecken`, `/neu`, `/melden`, `/anleitung.md`) leiten um.
- **Hosting**: hochgeladene Spiele unter `/g/<id>/`. Ein Spiel ist eine HTML-Datei oder ein Ordner mit `index.html` plus Bildern, Sounds, JS, CSS usw.; die Dateien liegen unter `/g/<id>/<pfad>`, relative Pfade funktionieren. SDK (`multiplayer.js`) und Artifact-Adapter (`host.js`) werden automatisch eingesetzt, Claude-Artifacts mit `window.claude.use("room")` laufen also unverändert. Das Spiel läuft in einer Sandbox (CSP `sandbox`) und kommt nicht an das Login-Cookie.
- **Relay** (`lib/relay.js`): generischer WebSocket-Relay, Räume gehören immer zu einem Spiel.
- **Anmeldung** (`lib/auth.js`): Login-Link per E-Mail, kein Passwort. Mitspieler brauchen keinen Account.
- **Speicher** (`lib/store.js`): SQLite-Datei `data/lobbly.db` (eingebautes `node:sqlite`, Node ≥ 22.13) für Accounts, Spiele-Angaben usw., Spieldateien als Ordner `data/games/<id>/<version>/…`. Geschrieben wird nur, was sich ändert; eine alte `data/db.json` wird beim ersten Start übernommen (danach `db.json.migrated`). Sichern nur mit SQLite-Backup (nicht die Datei kopieren, solange der Server läuft), siehe Schritt Backups.
- **Mehrere Dateien** (`lib/bundle.js`): Pfade prüfen, erlaubte Dateitypen, Limits, ZIP auspacken (ohne Zusatzpaket, mit Schutz gegen ZIP-Bomben).
- **Missbrauchsschutz** (`lib/moderation.js`): automatische Prüfung beim Upload, Meldungen, Benachrichtigungen, Protokoll.
- **Admin-Bereich** `/admin`: Übersicht, Meldungen, alle Spiele und Accounts, Sperren, Notschalter, Regeln, Protokoll.

Anmeldung, Speicher und Relay sind eigene Module, damit man sie beim Online-Gehen austauschen kann (z. B. Supabase Auth/Postgres, ein Objektspeicher, Supabase Realtime oder Cloudflare).

## Design

- `public/style.css`: Design-System (Farben, Schriften, Buttons, Karten). Eine Signalfarbe (Grün), Papier-Hintergrund, Pixel-Akzente. Schriften liegen selbst gehostet in `public/fonts/` (Bricolage Grotesque, Inter, Silkscreen; SIL Open Font License).
- `public/img/`: Pixel-Maskottchen (normal, winkend, jubelnd, traurig) und Icons als SVG, erzeugt mit `node scripts/pixel-art.js` (Raster im Skript bearbeiten, dann neu erzeugen).
- `public/ui.js`: gemeinsame Helfer der Plattform-Seiten, u. a. Pixel-Vorschaubilder pro Spiel, solange es keine echten Screenshots gibt.
- Name und Marke sind austauschbar: Name über `SITE_NAME`, Logo-Zeichen `public/img/mark.svg`.

## Lokal starten

Voraussetzung: Node.js 18 oder neuer.

    npm install
    node server.js

Dann http://localhost:8080 öffnen, auf „Spiel hochladen“ klicken und eine E-Mail eingeben. Lokal wird **keine echte Mail verschickt**: Der Login-Link steht im Terminal und direkt auf der Seite. Er öffnet eine Seite mit „Sign in“-Knopf; erst der Klick meldet an (Mail-Scanner, die Links vorab öffnen, verbrauchen ihn so nicht). Lokal wird der erste Account Admin.

Einstellungen über Umgebungsvariablen: `PORT`, `SITE_NAME` (Standard „Hostjam“), `DATA_DIR`, `BASE_URL`, `NODE_ENV=production` (zeigt den Login-Link nicht mehr an, setzt `Secure`-Cookies), `ADMIN_EMAILS` (kommagetrennt; lokal zusätzlich zum ersten Account), `APP_ORIGIN` und `GAMES_ORIGIN` (zwei Domains, siehe unten), `KILL_SWITCH=1` (Notschalter beim Start, ohne Browser), `MAINTENANCE=1` (Wartungsmodus für die ganze Plattform: Seiten zeigen „Back in a moment“, API antwortet 503, Spiele offline, angemeldete Admins kommen durch; eigener Text mit `MAINTENANCE_MESSAGE`), `BETA_MODE` (Standard an: Pro, Preise und sichtbare Grenzen sind ausgeblendet, nur ein „Notify me“-Hinweis; `BETA_MODE=0` zeigt wieder alles, siehe `lib/beta.js`), `TRUST_PROXY`, `WS_PER_IP`, `WS_CONNECTS_PER_MIN`, `LOG_FORMAT`, `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS` (siehe „Stabiler Betrieb“). Sicherungen: `BACKUP_*` ([docs/backups.md](docs/backups.md)). Bezahlung des Pro-Abos (Stripe, standardmäßig aus): `BILLING`, `STRIPE_*` ([docs/bezahlung.md](docs/bezahlung.md)). Anmelden mit Google (aus, bis beide gesetzt sind): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` ([docs/go-live.md](docs/go-live.md), Abschnitt 4b; `lib/google.js`). Angaben für die Rechtsseiten (`lib/legal.js`): `LEGAL_NAME`, `LEGAL_ADDRESS` (Zeilen mit `|` trennen), `LEGAL_EMAIL`, `LEGAL_PHONE`, `LEGAL_MIN_AGE` (Vorschlag 13), `LEGAL_CONSENT_AGE` (Standard 16), `LEGAL_AUTHORITY` und `LEGAL_AUTHORITY_URL` (Datenschutzbehörde des Bundeslands), `LEGAL_EFFECTIVE_DATE` (JJJJ-MM-TT); optional `LEGAL_PRIVACY_EMAIL`, `LEGAL_DSA_EMAIL` (beide sonst `LEGAL_EMAIL`), `LEGAL_VAT_ID`, `LEGAL_REGISTER`, `LEGAL_RESPONSIBLE`, `LEGAL_COUNTRY` (Standard Germany). Fehlt eine Pflichtangabe, zeigt die Seite einen gelben Platzhalter und „Draft“.

### Online betreiben (`NODE_ENV=production`)

- **`BASE_URL` ist Pflicht** (oder `APP_ORIGIN`), sonst startet der Server nicht. Login-Links werden nie aus dem Host-Header einer Anfrage gebaut (sonst ließen sie sich auf fremde Domains umbiegen).
- **Admin nur über `ADMIN_EMAILS`**. Der erste Account wird online kein Admin.
- **`TRUST_PROXY`**, sobald ein Proxy oder CDN davor steht, damit Ratenlimits und Melder die echte Client-IP sehen: `cloudflare` (liest `CF-Connecting-IP`) oder die Anzahl eigener Proxys, meist `1` (liest `X-Forwarded-For` von rechts). Ohne Proxy leer lassen, sonst kann jeder seine IP fälschen.
- Plattform-Seiten und API senden `X-Frame-Options: DENY` und `frame-ancestors 'none'` (kein Einbetten, Clickjacking). Login-Mails nur per JSON, Einlösen und Abmelden nur mit eigenem Header (CSRF).
- Relay: höchstens `WS_PER_IP` (40) gleichzeitige und `WS_CONNECTS_PER_MIN` (120) neue Verbindungen pro IP. Fremde Webseiten (Origin) werden abgewiesen, Spiele aus der Sandbox (Origin `null`) und die eigenen Domains sind erlaubt. Der offene Test-Raum ohne Spiel (`/example-game.html`) gibt es nur lokal.

## Melden, Admin und Notschalter

- **Leiste im Spiel**: unten rechts „Hosted with Hostjam · Report · Invite players“. „Report“ öffnet `/report?game=<id>` auf der App-Domain (Grund, Details, optional E-Mail, kein Account nötig, 10 Meldungen pro Stunde und IP).
- **Grenzen** (im Admin unter „Regeln“ einstellbar, Start: 3 und 5): ab *Benachrichtigen ab* verschiedenen Meldern kommt eine Benachrichtigung, ab *Automatisch offline ab* Punkten (angemeldeter Melder 1, anonymer ½, damit ein paar wechselnde Handy-IPs nicht reichen) geht das Spiel vorläufig offline („Wird geprüft“), bis ein Admin freigibt oder sperrt. 0 schaltet die jeweilige Stufe ab.
- **Automatische Prüfung** beim Upload und bei jeder neuen Version: lokale Regeln für Phishing (Passwort-, Karten-, Bankfelder, Formulare an fremde Adressen, Marken plus Login), Krypto-Miner, Weiterleitungen, verschleierten Code, fremde Frames/Skripte und eigene Begriffe. Modus „Verdächtiges erst nach Freigabe“ (Standard), „Nur markieren“ oder „Aus“. Später lassen sich in `lib/moderation.js` externe Dienste ergänzen (z. B. Safe Browsing, KI-Moderation, Hash-Abgleich).
- **Sperren**: Spiel gesperrt = Link zeigt „Nicht verfügbar“ (410). Account gesperrt = kein Login, kein API-Zugriff, alle Spiele offline.
- **Notschalter**: alle Spiele sofort offline (503 mit eigenem Text), alle Spieler getrennt, Uploads pausiert. Login, Dashboard und Admin laufen weiter.
- **Protokoll**: jede Meldung und jede Admin- oder Systemaktion mit Zeit und Urheber (Nachweis für Takedowns). Melder werden nur als Hash gespeichert, keine IP.

## Audit-Log, Mails, Newsletter und Blog (Admin)

- **Audit-Log** (`lib/audit.js`): neue Accounts, Anmeldungen, API-Schlüssel, verbundene KI-Apps, Uploads, neue Versionen, Titel/Sichtbarkeit/Adresse, Löschen, Planwechsel (Kategorie *Billing*, später auch Käufe), Mails, Blog, Moderation und Admin-Aktionen. Im Admin unter „Audit log“ nach Kategorie, Text und Zeitraum filtern, sortieren, als CSV exportieren. Spiele- und Account-Tabellen sind nach Spalten sortierbar; „History“ zeigt den Verlauf eines Accounts oder Spiels.
- **Mail an eine Person**: Accounts → „Email“. Markdown, Vorschau, Versand über Resend (`RESEND_API_KEY`), ohne Schlüssel nur ins Server-Log.
- **Rundmails** (Tab „Mail“, `lib/comms.js`): *Newsletter* nur an Accounts mit Zustimmung (Dashboard → Email, standardmäßig aus), mit Abmeldelink und `List-Unsubscribe` (Ein-Klick). *Service-Hinweise* an alle aktiven Accounts, nur für Wichtiges. Gruppen: alle, Free, Pro, aktiv in 30 Tagen. Testmail an sich selbst, dann Versand in Paketen zu 100. Absender: `MAIL_FROM_NEWS` (sonst `MAIL_FROM`), Antwortadresse `MAIL_REPLY_TO`.
- **Blog**: `/blog`, `/blog/<adresse>`, `/blog/rss.xml`, serverseitig gerendert mit Beschreibung und Open-Graph-Daten. Schreiben im Tab „Blog“ (Markdown, Vorschau, Entwurf/Veröffentlicht); ein Artikel lässt sich als Newsletter-Entwurf übernehmen.
- API für das Onboarding: `PUT /api/me/email { newsletter: true }` (optional `via: "onboarding"`), `GET /api/me` liefert `newsletter`.

## Zwei Domains

Online sollen Spiele auf einer eigenen Domain laufen (eigene eTLD+1), getrennt von Login, Dashboard und Admin:

    APP_ORIGIN=https://hostjam.io GAMES_ORIGIN=https://hostjam.gg node server.js

Der Spiele-Host liefert dann nur `/g/<id>`, `multiplayer.js` und `host.js` aus, alles andere gibt 404. `/g/…` auf der App-Domain leitet auf die Spiele-Domain um. Lokal ohne diese Variablen läuft alles auf einem Host; der Test nutzt `localhost` als App und `127.0.0.1` als Spiele-Host.

## Upload per API (Grundlage für den Chat-Connector)

Im Dashboard einen Schlüssel erzeugen, dann:

    curl -X POST "http://localhost:8080/api/games?title=Mein%20Spiel&visibility=public" \
      -H "Authorization: Bearer sk_…" -H "Content-Type: text/html" --data-binary @spiel.html

Spiele aus mehreren Dateien als ZIP (`Content-Type: application/zip`, ein Ordner drumherum wird automatisch weggelassen) oder als JSON:

    {"files": [{"path": "index.html", "content": "<!doctype html>…"},
               {"path": "img/star.png", "content": "iVBOR…", "encoding": "base64"}]}

Antwort: `{ id, url, title, visibility, fileCount, warnings?, … }`. `warnings` nennt z. B. Pfade, die mit `/` beginnen (finden die Dateien nicht). Weitere Endpunkte: `GET /api/games`, `GET /api/games/<id>` (mit Dateiliste), `PUT /api/games/<id>` (neue Version, gleicher Link; ZIP oder Dateiliste ersetzt das ganze Spiel, eine einzelne HTML-Datei nur `index.html`, `?merge=1` ersetzt nur die gesendeten Dateien und löscht `removeFiles`), `PATCH /api/games/<id>` (`title`, `visibility`: `public` oder `unlisted`), `DELETE /api/games/<id>`, `GET /api/discover`.

Grenzen: alle in `lib/limits.js`, je Plan (Free/Pro) und Spieltyp (Singleplayer/Multiplayer); für Nutzer sichtbar im Preisvergleich (Startseite, Dashboard). Nur Web-, Bild-, Sound-, Schrift- und Datendateien.

## Upload aus dem Chat

Drei Wege, vom einfachsten zum bequemsten:

1. **Einfüge-Seite `/new`** (vorerst nicht in der Oberfläche verlinkt, weil Spiele oft mehr als eine Datei sind; der richtige Upload-Weg ist noch offen) (geht in jedem Chat, ohne Einrichtung): Die KI gibt den HTML-Code aus, man fügt ihn ein und bekommt den Link. Markdown-Codeblöcke (```` ```html ````) werden automatisch entfernt. Wer nicht angemeldet ist, wird zum Login geschickt und landet danach wieder auf `/new`, der Code bleibt erhalten.
2. **MCP-Connector `/mcp`** (Streamable HTTP, zustandslos, `lib/mcp.js`): Werkzeuge `get_game_guide`, `publish_game`, `update_game`, `list_my_games`. `publish_game` nimmt `html` (eine Datei) oder `files` (Liste aus `path`, `content`, `encoding` `utf8`/`base64`); `update_game` ersetzt nur die gesendeten Dateien, `remove_files` löscht, `replace_all` ersetzt alles. Anmeldung per OAuth (claude.ai, ChatGPT, Gemini, Claude Code) oder mit dem API-Schlüssel (`Authorization: Bearer sk_…`), nie per Cookie. Beispiel Claude Code mit Schlüssel (ohne `--header` meldet man sich stattdessen über `/mcp` im Browser an):

       claude mcp add --transport http hostjam http://localhost:8080/mcp --header "Authorization: Bearer sk_…"

   Danach reicht „Bau mir ein Partyspiel und stell es online“. claude.ai, ChatGPT und Gemini brauchen eine öffentliche HTTPS-Adresse (siehe [Online-Demo](docs/online-demo.md)).

## OAuth für den Connector (`lib/oauth.js`)

So wie claude.ai es verlangt: `/mcp` ohne Token antwortet `401` mit `WWW-Authenticate: Bearer resource_metadata=…`. Metadaten unter `/.well-known/oauth-protected-resource[/mcp]` und `/.well-known/oauth-authorization-server`. Apps registrieren sich selbst (`POST /oauth/register`, nur öffentliche Clients, Rücksprung https oder Loopback mit beliebigem Port), `/oauth/authorize` mit PKCE S256 führt auf die Zustimmungsseite `/connect` (vorher Login per Mail-Link, falls nötig), `/oauth/token` gibt Access-Token (1 h) und Refresh-Token (30 Tage, rotiert; ein wiederverwendeter alter Refresh-Token trennt die Verbindung), `/oauth/revoke`. Tokens und Codes nur als Hash gespeichert. Verbundene Apps sieht und trennt man im Dashboard; gesperrte Accounts verlieren sofort alle Verbindungen. Noch nicht: CIMD (Claude nimmt dann automatisch die Selbst-Registrierung).

## Sicherungen

Täglich (in Produktion automatisch) Datenbank und Spieldateien als `.tar.gz`, lokal und optional auf S3-kompatiblem
Speicher, mit Aufbewahrung und Probe-Wiederherstellung. Wiederherstellen mit `node scripts/restore.js`.
Einstellungen und Ablauf: [docs/backups.md](docs/backups.md).

## Stabiler Betrieb

- **Konto und Datenschutz** (`lib/account.js`, Seite `/account`): Geräte-Liste mit „Sign out“ pro Gerät und „Sign out all other devices“ (Sitzungen speichern nur grob Browser/System, keine IP); „Download your data“ liefert ein `.tar.gz` mit `account.json` und allen Spieldateien; „Delete account“ (E-Mail eintippen) löscht Account, Spiele, Kommentare, Likes, Sitzungen, KI-Verbindungen und ersetzt die E-Mail in Protokoll und Mail-Verlauf durch `deleted-<id>`. Sicherungen enthalten gelöschte Daten noch bis zum Ende ihrer Aufbewahrung. Accounts aus `ADMIN_EMAILS` lassen sich nicht selbst löschen. Sperren meldet alle Geräte ab.
- **Melde-Missbrauch** (`lib/moderation.js`, Admin → Rules): anonym ½ Punkt, angemeldet 1, Accounts jünger als `reporterMinAgeHours` (24) nur ½, Ersteller 0, Melder mit `ignoreAfterDismissed` (3) abgewiesenen Meldungen 0. Automatisch offline erst ab `autoHideAt` Punkten UND `minSignedIn` (1) vertrauenswürdigen Meldern; nach Freigabe `protectDaysAfterReview` (7) Tage nur Hinweis. Alles im Admin einstellbar, 0 schaltet die jeweilige Regel ab.
- **Startprüfung** (`lib/config.js`): Vor dem Start werden alle Einstellungen geprüft (Pflicht in Produktion: `BASE_URL` oder `APP_ORIGIN` und `RESEND_API_KEY` für Login-Mails, Ausnahme nur für Testumgebungen mit `ALLOW_NO_MAIL=1`; Formate von Adressen, `PORT`, `TRUST_PROXY`, `ADMIN_EMAILS`, `MAIL_FROM`, `BACKUP_*`; Datenordner beschreibbar). Fehler: alle auf einmal im Log, Exit 1. Hinweise (kein Admin, `MAIL_FROM` fehlt, Sicherungen nur auf derselben Platte, Notschalter an): im Log, Start geht weiter.
- **Logs** (`lib/logger.js`): online eine JSON-Zeile pro Ereignis (`time`, `level`, `msg`, Felder, `err` mit Stack), lokal lesbarer Text. `LOG_FORMAT=json|text`, `LOG_LEVEL=debug|info|warn|error`. Fehler und Warnungen gehen nach stderr.
- **`/health`**: `200` wenn alles gut ist, sonst `503`. Prüft Datenbank (Lesen und ob das letzte Schreiben klappte) und ob der Datenordner beschreibbar ist; dazu Version, Laufzeit, Speicher, Räume, Spieler. Beim Herunterfahren `503` mit `status: "shutting_down"`.
- **Herunterfahren** (`lib/lifecycle.js`, SIGTERM oder SIGINT): keine neuen Verbindungen, laufende Anfragen werden fertig, Spieler bekommen Schließ-Code `1012`. Das SDK zeigt „Server update, reconnecting…“ (`room.statusReason === "server_restart"`) und verbindet selbst neu; der Host stellt Raumzustand und Lobby wieder her. Danach Sicherung abwarten, Datenbank schreiben, Exit 0. Höchstens `SHUTDOWN_TIMEOUT_MS` (Standard 10000); der Host muss länger warten (Fly: `kill_timeout = "15s"`).
- **Abstürze**: Unerwarteter Fehler wird mit Stack geloggt (`fatal`), dann wie oben herunterfahren und Exit 1, der Host startet neu. Vergessene Promise-Fehler werden geloggt, der Server läuft weiter. Schreibfehler der Datenbank (z. B. Platte voll) bringen den Prozess nicht um: Fehler im Log und in `/health`, neuer Versuch alle 5 s.

## Online-Demo (Fly.io)

`Dockerfile`, `fly.toml` und `.github/workflows/deploy.yml`: Wenn die Tests auf `main` grün sind (oder per Knopf), legt der Workflow App und Volume an, setzt die Secrets und deployt. Ohne das Secret `FLY_API_TOKEN` passiert nichts. Login-Mails über Resend (`RESEND_API_KEY`, optional `MAIL_FROM`, `lib/mail.js`); ohne Schlüssel startet Produktion nicht; der Workflow setzt dann `ALLOW_NO_MAIL=1` (Warnung), und der Login-Link steht im Server-Log. Schritt-für-Schritt ohne Terminal: [docs/online-demo.md](docs/online-demo.md).
3. **REST-API** (siehe oben), z. B. für ein ChatGPT-GPT mit Actions.

Die **Bauanleitung für die KI** steht in `docs/ki-anleitung.md` (Englisch, damit sie für Nutzer in jeder Sprache taugt) und wird über `get_game_guide`, unter `/guide.md` und als herunterladbarer Skill unter `/SKILL.md` (mit Skill-Kopf) ausgeliefert. `test/fixtures/rechenduell.html` ist ein Beispielspiel, das genau nach dieser Anleitung gebaut ist (Host-Muster mit Host-Wechsel).

## Tests

    npm install               # Playwright ist Dev-Abhängigkeit; einmal: npx playwright install chromium
    npm test                  # alle Suites (läuft auch per GitHub Actions bei jedem Push/PR)
    node test/hosting.js      # anmelden, Original-Artifact hochladen, zwei Tabs bis zum Sieg, Entdecken, API, Löschen
    node test/admin-panel.js  # Audit-Log, Mails, Newsletter mit Abmeldung, Blog
    node test/moderation.js   # Prüfung, Melden, Grenzen, Admin, Sperren, Notschalter, getrennte Domains
    node test/multi-file.js   # mehrere Dateien: ZIP, Ordner, JSON, Connector, Sandbox-Auslieferung, Limits, Pfad-Tricks, Prüfung, alte Spiele
    node test/chat-upload.js  # MCP: Anleitung, veröffentlichen, ändern, Rechte; Rechenduell mit 3 Spielern und Host-Wechsel; /neu
    node test/security.js     # Betrieb: BASE_URL-Pflicht, Admin, Proxy-IP, Login-Bestätigung, CSRF, Header, Relay-Limits/Origin, Reconnect
    node test/oauth.js        # OAuth wie claude.ai: 401, Metadaten, Registrierung, Login + Zustimmung, PKCE, Refresh-Rotation, Trennen, Resend
    node test/zwei-tabs.js    # alter Relay-Test mit /example-game.html (Server muss auf 8080 laufen)

`SHOTS=1 node test/hosting.js` schreibt Screenshots nach `screenshots/`.

## Protokoll (JSON über `/ws?room=<id>&game=<id>`)

Client an Server: `{t:"presence", d}` · `{t:"msg", type, d, to?}` · `{t:"bye"}` (bewusst gehen)
Server an Client: `{t:"welcome", id, key, resumed, peers:[{peer,presence}]}` · `{t:"join", peer}` · `{t:"leave", peer}` · `{t:"presence", peer, d}` · `{t:"msg", from, type, d}`

**Reconnect:** Reißt die Verbindung ab (Handy-Bildschirm aus, WLAN-Wechsel), hält der Relay den Platz 20 Sekunden frei (mit Presence, die anderen sehen kein `leave`). Das SDK verbindet selbst neu mit `&peer=<id>&key=<key>` aus dem `welcome` und behält so seine ID; Nachrichten aus der Pause werden nachgesendet (höchstens 100). Danach gibt es einen neuen Platz mit neuer ID. Wer den Tab schließt oder `leave()` aufruft, schickt `bye` und ist sofort weg. `room.status`/`room.onStatus` melden `connected`, `reconnecting`, `closed`; die Leiste im Spiel zeigt „Reconnecting…“. `onClose` kommt erst, wenn es nach etwa 2 Minuten nicht klappt oder das Spiel offline genommen wurde.

## Bewusst noch nicht dabei

E-Mail-Benachrichtigung an den Admin (lokal: im Admin-Bereich und im Terminal), externe Prüfdienste (auch für Bilder und Sounds in Spielen aus mehreren Dateien; lokal werden nur Textdateien geprüft), Einspruch für Uploader, Pläne (Free/Pro), Testlink ohne Account, Google-Login, eigene Domains, CIMD für OAuth, Schutz gegen Schummeln.
