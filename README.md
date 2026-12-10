# Spielhafen (Arbeitsname): Multiplayer-Spiele aus dem Chat online stellen

Lokale Demo. Ein Node-Prozess enthält alles:

- **Plattform-Seiten**: Startseite `/`, Anmeldung `/login`, Dashboard `/dashboard`, Entdecken `/entdecken`.
- **Hosting**: hochgeladene Spiele unter `/g/<id>`. SDK (`multiplayer.js`) und Artifact-Adapter (`host.js`) werden automatisch eingesetzt, Claude-Artifacts mit `window.claude.use("room")` laufen also unverändert. Das Spiel läuft in einer Sandbox (CSP `sandbox`) und kommt nicht an das Login-Cookie.
- **Relay** (`lib/relay.js`): generischer WebSocket-Relay, Räume gehören immer zu einem Spiel.
- **Anmeldung** (`lib/auth.js`): Login-Link per E-Mail, kein Passwort. Mitspieler brauchen keinen Account.
- **Speicher** (`lib/store.js`): `data/db.json` plus `data/games/<id>.html`.

Anmeldung, Speicher und Relay sind eigene Module, damit man sie beim Online-Gehen austauschen kann (z. B. Supabase Auth/Postgres, ein Objektspeicher, Supabase Realtime oder Cloudflare).

## Lokal starten

Voraussetzung: Node.js 18 oder neuer.

    npm install
    node server.js

Dann http://localhost:8080 öffnen, auf „Spiel hochladen“ klicken und eine E-Mail eingeben. Lokal wird **keine echte Mail verschickt**: Der Login-Link steht im Terminal und direkt auf der Seite. Der erste Account wird Admin.

Einstellungen über Umgebungsvariablen: `PORT`, `SITE_NAME` (Platzhalter „Spielhafen“), `DATA_DIR`, `BASE_URL`, `NODE_ENV=production` (zeigt den Login-Link nicht mehr an, setzt `Secure`-Cookies).

## Upload per API (Grundlage für den Chat-Connector)

Im Dashboard einen Schlüssel erzeugen, dann:

    curl -X POST "http://localhost:8080/api/games?title=Mein%20Spiel&visibility=public" \
      -H "Authorization: Bearer sk_…" -H "Content-Type: text/html" --data-binary @spiel.html

Antwort: `{ id, url, title, visibility, … }`. Weitere Endpunkte: `GET /api/games`, `PUT /api/games/<id>` (neue Version, gleicher Link), `PATCH /api/games/<id>` (`title`, `visibility`: `public` oder `unlisted`), `DELETE /api/games/<id>`, `GET /api/discover`.

Grenzen: 2 MB pro Datei, 20 Spiele pro Account, 30 Uploads pro Stunde, 10 Login-Anfragen pro 10 Minuten und IP.

## Upload aus dem Chat

Drei Wege, vom einfachsten zum bequemsten:

1. **Einfüge-Seite `/neu`** (geht in jedem Chat, ohne Einrichtung): Die KI gibt den HTML-Code aus, man fügt ihn ein und bekommt den Link. Markdown-Codeblöcke (```` ```html ````) werden automatisch entfernt. Wer nicht angemeldet ist, wird zum Login geschickt und landet danach wieder auf `/neu`, der Code bleibt erhalten.
2. **MCP-Connector `/mcp`** (Streamable HTTP, zustandslos, `lib/mcp.js`): Werkzeuge `get_game_guide`, `publish_game`, `update_game`, `list_my_games`. Anmeldung vorerst nur mit dem API-Schlüssel (`Authorization: Bearer sk_…`), kein Cookie. Beispiel Claude Code:

       claude mcp add --transport http spielhafen http://localhost:8080/mcp --header "Authorization: Bearer sk_…"

   Danach reicht „Bau mir ein Partyspiel und stell es online“. claude.ai, ChatGPT und Gemini brauchen eine öffentliche HTTPS-Adresse und OAuth; das ist der nächste Schritt.
3. **REST-API** (siehe oben), z. B. für ein ChatGPT-GPT mit Actions.

Die **Bauanleitung für die KI** steht in `docs/ki-anleitung.md` (Englisch, damit sie für Nutzer in jeder Sprache taugt) und wird über `get_game_guide` und unter `/anleitung.md` ausgeliefert. `test/fixtures/rechenduell.html` ist ein Beispielspiel, das genau nach dieser Anleitung gebaut ist (Host-Muster mit Host-Wechsel).

## Tests

    npm install playwright
    node test/hosting.js      # anmelden, Original-Artifact hochladen, zwei Tabs bis zum Sieg, Entdecken, API, Löschen
    node test/chat-upload.js  # MCP: Anleitung, veröffentlichen, ändern, Rechte; Rechenduell mit 3 Spielern und Host-Wechsel; /neu
    node test/zwei-tabs.js    # alter Relay-Test mit /kreidejagd.html (Server muss auf 8080 laufen)

`SHOTS=1 node test/hosting.js` schreibt Screenshots nach `screenshots/`.

## Protokoll (JSON über `/ws?room=<id>&game=<id>`)

Client an Server: `{t:"presence", d}` · `{t:"msg", type, d, to?}`
Server an Client: `{t:"welcome", id, peers:[{peer,presence}]}` · `{t:"join", peer}` · `{t:"leave", peer}` · `{t:"presence", peer, d}` · `{t:"msg", from, type, d}`

## Bewusst noch nicht dabei

Melden und Admin-Sperre, Pläne (Free/Pro), Testlink ohne Account, echter Mailversand und Google-Login, Deployment, Reconnect, Schutz gegen Schummeln, OAuth für den MCP-Connector.
