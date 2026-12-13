# Go-Live mit hostjam.io und hostjam.gg

Checkliste für die Public Beta. Reihenfolge so, dass nichts auf etwas wartet, das noch fehlt.
Website, Login, Dashboard und Admin laufen auf **hostjam.io**, jedes Spiel auf **&lt;adresse&gt;.hostjam.gg**.
Die Spiele-Domain ist eine eigene Domain, damit ein Spiel nie an Cookies oder Seiten der Plattform kommt.

Alles mit ☐ macht Jason (Konto oder Kauf nötig), alles andere ist im Code schon fertig.

## 1. Vorher (einmalig)

- ☐ Markencheck „Hostjam“ bei [DPMA](https://register.dpma.de) und [EUIPO](https://euipo.europa.eu/eSearch/) (Klassen 9, 41, 42).
- ☐ **hostjam.io** und **hostjam.gg** kaufen (Namecheap: .io ca. 28 €, .gg ca. 64 € im ersten Jahr). Automatische Verlängerung an.
- ☐ Fly-App für die Produktion: entweder die Demo-App weiterverwenden oder `flyctl apps create hostjam` und ein Volume `flyctl volumes create hostjam_data --region iad --size 3`.
  Bei einer neuen App in `fly.toml` `app` und `[mounts] source` anpassen und die GitHub-Variable `FLY_APP` setzen.
- ☐ Maschine auf 1 GB: `flyctl scale memory 1024`. Nötig, sobald Titelbilder per Chromium online erzeugt werden sollen (ca. 6–7 $ im Monat statt ca. 2 $).

## 2. Domains auf Fly zeigen lassen

1. IP-Adressen der App: `flyctl ips list` (falls keine IPv4 da ist: `flyctl ips allocate-v4 --shared`, `flyctl ips allocate-v6`).
2. Zertifikate anlegen:
   ```
   flyctl certs add hostjam.io
   flyctl certs add www.hostjam.io
   flyctl certs add hostjam.gg
   flyctl certs add "*.hostjam.gg"
   ```
   Für den Platzhalter zeigt `flyctl certs show "*.hostjam.gg"` einen `_acme-challenge`-CNAME an, ohne den gibt es kein Zertifikat.
3. ☐ DNS bei Namecheap (Advanced DNS), jeweils für beide Domains:

   | Typ | Host | Wert |
   |---|---|---|
   | A | `@` | IPv4 aus `flyctl ips list` |
   | AAAA | `@` | IPv6 aus `flyctl ips list` |
   | CNAME | `www` (nur .io) | `hostjam.io` |
   | A / AAAA | `*` (nur .gg) | wie `@` |
   | CNAME | `_acme-challenge` (nur .gg) | Wert aus `flyctl certs show "*.hostjam.gg"` |

4. Prüfen: `flyctl certs check hostjam.io` usw., bis alle „Ready“ zeigen (meist wenige Minuten).

## 3. Einstellungen (Secrets) setzen

```
flyctl secrets set \
  APP_ORIGIN=https://hostjam.io \
  BASE_URL=https://hostjam.io \
  GAMES_ORIGIN=https://hostjam.gg \
  GAME_SUBDOMAINS=1 \
  ADMIN_EMAILS=<deine Adresse>
```

Danach sind Spiele unter `https://<adresse>.hostjam.gg/` erreichbar. Alte `/g/<id>/`-Links leiten automatisch dorthin um,
der Connector meldet ab dann die neuen Links. Die Startprüfung (`lib/config.js`) bricht ab, wenn etwas Pflicht fehlt,
und schreibt ins Log, was.

## 4. Mails (Login-Links)

1. ☐ Bei Resend Domain **hostjam.io** hinzufügen; Resend zeigt 3–4 DNS-Einträge (SPF, DKIM, optional DMARC), bei Namecheap eintragen und bestätigen lassen.
2. `flyctl secrets set RESEND_API_KEY=re_… MAIL_FROM="Hostjam <login@hostjam.io>"`, danach `ALLOW_NO_MAIL` entfernen, falls gesetzt (`flyctl secrets unset ALLOW_NO_MAIL`).
3. Testen: mit einer fremden Adresse anmelden, Mail kommt von login@hostjam.io.

### 4b. Anmelden mit Google (optional, aus bis die Schlüssel gesetzt sind)

Ohne `GOOGLE_CLIENT_ID` und `GOOGLE_CLIENT_SECRET` fehlt der Knopf „Continue with Google“ einfach, der Mail-Link geht immer.
Wir fragen nur `openid email` ab (Google-Konto-ID, E-Mail, ob bestätigt): das sind keine „sensiblen“ Scopes, eine
Sicherheitsprüfung durch Google ist nicht nötig. Nur wenn Logo und App-Name auf Googles Auswahlseite erscheinen sollen,
prüft Google die Marke (Brand Verification, meist wenige Tage).

1. ☐ [console.cloud.google.com](https://console.cloud.google.com) → neues Projekt „Hostjam“.
2. ☐ **Google Auth Platform → Branding**: App-Name „Hostjam“, Support-Mail, Logo (optional), Startseite `https://hostjam.io`,
   Datenschutz `https://hostjam.io/legal/privacy`, Nutzungsbedingungen `https://hostjam.io/legal/terms`, autorisierte Domain `hostjam.io`.
3. ☐ **Audience**: User type **External**, danach **Publish app** („In production“). Im Testmodus können sich nur eingetragene Testnutzer anmelden.
4. ☐ **Data Access**: Scopes `openid` und `.../auth/userinfo.email` (nichts weiter).
5. ☐ **Clients → Create client** → Typ **Web application**, Name „Hostjam Web“.
   - Authorized redirect URI: `https://hostjam.io/auth/google/callback` (für die Fly-Demo zusätzlich `https://spielhafen-demo-jh.fly.dev/auth/google/callback`).
   - Authorized JavaScript origins bleiben leer (wir leiten serverseitig weiter).
6. `flyctl secrets set GOOGLE_CLIENT_ID=….apps.googleusercontent.com GOOGLE_CLIENT_SECRET=GOCSPX-…`
7. Testen: abmelden, /login → „Continue with Google“. Ein bestehender Account mit derselben (bei Google bestätigten) Adresse
   wird verknüpft, sonst entsteht ein neuer. Im Konto unter Sign-in steht „Google connected“ mit „Disconnect“.

Die Adresse in der Weiterleitung kommt aus `BASE_URL`/`APP_ORIGIN`; sie muss exakt mit der eingetragenen Redirect-URI übereinstimmen.
Fehlt nur einer der beiden Werte, startet der Server nicht und sagt, was fehlt.

## 5. Backups außer Haus

1. ☐ Cloudflare R2 (10 GB gratis): Bucket `hostjam-backups`, API-Token mit Schreibrecht auf diesen Bucket.
2. `flyctl secrets set BACKUP_S3_BUCKET=hostjam-backups BACKUP_S3_ENDPOINT=https://<konto>.r2.cloudflarestorage.com BACKUP_S3_REGION=auto BACKUP_S3_ACCESS_KEY_ID=… BACKUP_S3_SECRET_ACCESS_KEY=…`
3. Im Admin unter Overview → Backups „Back up now“, danach liegt eine Datei im Bucket. Details: [backups.md](backups.md).

## 6. Bezahlung (Pro)

Schritte in [bezahlung.md](bezahlung.md): Stripe-Konto, Produkt „Hostjam Pro“ (9 $/Monat, 79 $/Jahr), Webhook auf
`https://hostjam.io/api/billing/webhook`, dann `BILLING=1` und die `STRIPE_*`-Secrets. Erst Testschlüssel, dann live.

## 7. Überwachung

- ☐ Uptime-Check (z. B. Better Stack oder UptimeRobot, beide gratis) auf `https://hostjam.io/health` alle 1–3 Minuten, Alarm per Mail/Handy. `/health` antwortet 503, wenn Datenbank oder Platte nicht stimmen.
- Logs: `flyctl logs` (JSON, eine Zeile pro Ereignis). Ein Log-Dienst ist für die Beta nicht nötig.

## 8. Vor dem Ankündigen

- ☐ Rechtsseiten: Angaben als Secrets setzen, dann verschwinden alle gelben Platzhalter und der „Draft“-Hinweis:
  ```
  flyctl secrets set \
    LEGAL_NAME="Vorname Nachname" \
    LEGAL_ADDRESS="c/o Impressum-Service|Straße 1|12345 Stadt|Germany" \
    LEGAL_EMAIL=hello@hostjam.io LEGAL_DSA_EMAIL=abuse@hostjam.io LEGAL_PHONE="+49 …" \
    LEGAL_MIN_AGE=13 \
    LEGAL_AUTHORITY="<Datenschutzbehörde deines Bundeslands>" LEGAL_AUTHORITY_URL=https://… \
    LEGAL_EFFECTIVE_DATE=2027-01-15
  ```
  Optional: `LEGAL_VAT_ID` (sobald es eine USt-IdNr. gibt), `LEGAL_REGISTER`. Danach `/legal/imprint` usw. ansehen und die Texte prüfen lassen (Anwalt oder Generator), Änderungen in `lib/legal.js`.
  Die E-Mail-Adressen müssen ankommen: bei Namecheap E-Mail-Weiterleitung für hello@ und abuse@ einrichten (gratis).
- Einmal komplett durchspielen: Konto anlegen, Spiel aus claude.ai per Connector veröffentlichen (Connector-Adresse jetzt `https://hostjam.io/mcp`), auf dem Handy per QR-Code beitreten, Pro kaufen (Testmodus), Daten exportieren.
- Connector in Claude neu verbinden: alte Verbindungen zur fly.dev-Adresse funktionieren weiter, solange die alte Adresse auf dieselbe App zeigt; neue Nutzer nehmen `https://hostjam.io/mcp`.
- Optional, für später: `hostjam.gg` bei der [Public Suffix List](https://github.com/publicsuffix/list) eintragen lassen (Bearbeitung dauert Wochen). Nötig wird das erst, wenn Spiele je eigene Cookies setzen dürften; heute verhindert die Sandbox das.
