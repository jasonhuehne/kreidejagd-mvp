# Kreidejagd-MVP: Relay, SDK und Testspiel

Drei Teile:

- `server.js`: generischer WebSocket-Relay. Kennt keine Spiele, nur Räume. Liefert außerdem die Dateien aus `public/` aus.
- `public/multiplayer.js`: Browser-SDK (`Multiplayer.join()`, `presence`, `peers`, `onPeers`, `send`, `on`, `inviteLink`).
- `public/kreidejagd.html`: Jasons Kreidejagd, portiert vom Artifact. Geänderte Stellen sind mit `PORT:` markiert.

## Lokal starten

Voraussetzung: Node.js 18 oder neuer.

    npm install
    node server.js

Dann http://localhost:8080 öffnen. Die Adresszeile bekommt automatisch `?room=…`. Diesen Link (oder den Knopf „Einladungslink kopieren“) in einem zweiten Tab öffnen, dann spielen beide zusammen.

## Protokoll (JSON über `/ws?room=<id>`)

Client an Server: `{t:"presence", d}` · `{t:"msg", type, d, to?}`
Server an Client: `{t:"welcome", id, peers:[{peer,presence}]}` · `{t:"join", peer}` · `{t:"leave", peer}` · `{t:"presence", peer, d}` · `{t:"msg", from, type, d}`

Grenzen: 16 KB pro Nachricht, 16 Spieler pro Raum, 60 Nachrichten/s pro Verbindung. Das SDK schickt Presence höchstens 20-mal pro Sekunde und nur bei Änderung.

## Automatischer Test

    npm install playwright && npx playwright install chromium
    node test/zwei-tabs.js

Öffnet zwei Tabs, lässt Tab A zehn Sterne sammeln und prüft in Tab B Punktestand, Siegmeldung, Revanche und Abmeldung.

## Bewusst noch nicht dabei

Hosting/Upload, Reconnect nach Verbindungsabbruch, Schutz gegen Schummeln, Skill und MCP-Connector.
