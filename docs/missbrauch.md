# Fremde APIs und Missbrauchsschutz

Stand 2026-12-13. Jason hat entschieden: Spiele dürfen fremde APIs nutzen. Diese Notiz hält fest, was sich dadurch
öffnet, was dagegen gebaut ist und welche Restrisiken bewusst offen bleiben.

## Was jetzt gilt

- Spiele laufen weiter in der CSP-Sandbox **ohne** `allow-same-origin`: eigener leerer Origin (`null`), keine Cookies,
  kein localStorage, kein Zugriff auf Hostjam-Konten oder -Seiten.
- `connect-src` erlaubt den eigenen Host und **jeden Server per `https:`/`wss:`** (fetch, WebSocket, EventSource).
  Unverschlüsseltes `http:`/`ws:` bleibt gesperrt.
- Zusätzlich schickt jede Spielseite eine **Report-Only-Richtlinie** ohne fremde Server. Der Browser meldet dadurch jede
  fremde Verbindung an `POST /g/<id>/_net`. Der Admin sieht pro Spiel, welche Server es wirklich anspricht.
- Code: `lib/netguard.js`, Test: `test/fremde-apis.js`.

## Risiken und Gegenmaßnahmen

| Risiko | Gegenmaßnahme | Rest |
|---|---|---|
| Spiel ruft Hostjam-Hauptdomain auf (Login-Mails auslösen, Meldungen gegen fremde Spiele über Spieler-Browser, Konten abtasten) | Server weist alle Anfragen mit Origin `null` oder von der Spiele-Domain an `/api`, `/auth`, `/oauth`, `/mcp`, `/admin`, `/billing` und jedes POST/PUT/DELETE außerhalb von `/g/` und `/ws` ab (403). Cookies kommen aus der Sandbox ohnehin nicht mit (SameSite=Lax). | – |
| Tracking, IP-Logger, Datenabfluss an Dritte | Eingebaute Sperrliste (IP-Logger, Miner-Pools) + eigene Liste im Admin (Moderation → "Blocked servers"). Upload mit gesperrtem Server wartet auf Prüfung. Spielseite nennt alle fremden Server aus dem Code ("talks to outside services"). Datenschutzerklärung und Regeln angepasst: Ersteller verantwortlich. | Zusammengesetzte Adressen findet die statische Prüfung nicht; die Browser-Meldungen zeigen sie dem Admin. |
| Krypto-Miner | Mehr Erkennungsmuster beim Upload (xmrig, CoinHive/CryptoLoot-Aufrufe, Pools). Miner-Domains in der Sperrliste. | Verschleierter Miner mit eigenem Pool: nur über Meldungen und die Server-Liste im Admin. |
| Phishing (Login-Formular schickt Daten an fremden Server) | Bestehende Prüfung: Passwort- und Kartenfelder halten den Upload zurück, Markenname + Login wird markiert. | Popups dürfen die Sandbox verlassen (nötig für Links); Phishing auf fremden Seiten liegt außerhalb. |
| Gefälschte Browser-Meldungen, um ein fremdes Spiel offline zu nehmen oder Namen auf seine Seite zu schreiben | Meldungen nehmen **nie** ein Spiel offline (nur Admin-Hinweis bei gesperrtem Server), max. 30 Hosts pro Spiel, 30 Meldungen/Min pro IP, öffentlich nur Hosts aus dem Code. | – |
| Ersteller legt geheimen API-Schlüssel ins Spiel (OpenAI, Anthropic, Stripe, Discord-Webhook …) | Hinweis beim Upload (Dashboard und Connector-Antwort), Anleitung für die KI sagt: nie Schlüssel ins Spiel. | Nur Hinweis, kein Sperren (eigener Schaden des Erstellers). |
| Eigener Multiplayer über Firebase o. ä., um Singleplayer-Speichergrenzen zu bekommen | Bewusst erlaubt: unser Relay wird dabei nicht genutzt. | Spiel kann mehr Speicher nutzen als ein Multiplayer-Spiel. |

## Restrisiken, die schon vorher bestanden

- **Relay/Bestenliste fremder Spiele über Spieler-Browser:** Alle Spiele senden Origin `null`, der Server kann Spiel A
  nicht von Spiel B unterscheiden. Spiel A könnte seine Spieler in Räume von Spiel B schicken. Bremsen: Limits pro IP,
  Kick/Bann durch den Host, Wortfilter, Meldungen. Lösung später: jedes Spiel mit eigenem Origin
  (`<adresse>.hostjam.gg`, hostjam.gg auf der Public Suffix List), dann Origin-Prüfung pro Spiel möglich.
- **Downloads aus dem Spiel** (`allow-downloads`): ein Spiel kann eine Datei im Browser erzeugen und anbieten. Hochladen
  lassen sich nur erlaubte Dateitypen (keine .exe). Bei Missbrauch `allow-downloads` streichen.
- **Account-Spam:** Login nur per Mail-Link oder Google, Ratenlimit pro IP. Bei echtem Spam vor dem Login ein Captcha
  (z. B. Cloudflare Turnstile) ergänzen.
- **DSA-Meldeweg:** Meldeformular ohne Account für jedes Spiel, Begründung an den Ersteller, Einspruch vorhanden.
  Vor Go-Live prüfen: Eingangsbestätigung an Melder mit E-Mail und Mitteilung der Entscheidung (Art. 16 Abs. 4/5 DSA).
