# Online-Demo einrichten (Fly.io + Resend), ohne Terminal

Danach läuft die Plattform unter `https://<dein-app-name>.fly.dev`, und in claude.ai reicht der Satz „Stell das Spiel online“.
Dauer: etwa 20 Minuten. Alles passiert im Browser.

**Kosten:** Fly.io etwa 2,40 $ im Monat (kleinste Maschine 2,19 $ + 1 GB Speicher 0,15 $). Mit hinterlegter Karte enthält
der Free-Plan 5 $ Nutzung pro Monat, die Demo sollte also nichts kosten. Resend ist kostenlos (3.000 Mails im Monat).
Stand Dezember 2026, bitte bei der Anmeldung prüfen.

## 1. Fly.io (Server)

1. Auf [fly.io](https://fly.io) ein Konto anlegen und unter **Billing** eine Kreditkarte hinterlegen.
2. Oben links die Organisation auswählen (meist „Personal“) und links auf **Tokens** klicken.
3. **Create token** wählen, als Namen `github-deploy` eingeben und eine Laufzeit (z. B. 1 Jahr). Den Token kopieren, er wird nur einmal angezeigt.

## 2. Resend (Login-Mails)

1. Auf [resend.com](https://resend.com) mit **der E-Mail-Adresse anmelden, mit der du dich später auf der Plattform einloggen willst**.
2. Links **API Keys** → **Create API Key**, Berechtigung „Sending access“. Den Schlüssel (`re_…`) kopieren.

Ohne eigene Domain verschickt Resend nur an deine eigene Adresse. Für die Demo reicht das. Sobald es eine Domain gibt,
bestätigt man sie bei Resend und trägt `MAIL_FROM` ein (z. B. `Spielhafen <login@deine-domain.com>`), dann kann sich jeder anmelden.

## 3. Werte im GitHub-Repo eintragen

Im Repo **Settings → Secrets and variables → Actions**:

Reiter **Secrets** → **New repository secret**:

| Name | Wert |
| --- | --- |
| `FLY_API_TOKEN` | der Token aus Schritt 1 |
| `RESEND_API_KEY` | der Schlüssel aus Schritt 2 |

Reiter **Variables** → **New repository variable**:

| Name | Wert |
| --- | --- |
| `ADMIN_EMAILS` | deine E-Mail-Adresse (wird Admin) |
| `FLY_APP` | ein Name, den es bei Fly noch nicht gibt, z. B. `spielhafen-demo-jh`. Er wird Teil der Adresse. |

## 4. Online stellen

Im Repo **Actions** → links **Deploy to Fly.io** → **Run workflow** → **Run workflow**.
Nach etwa 3 Minuten steht unten in der Zusammenfassung „Online: https://….fly.dev“.

Ab dann geht jede Änderung auf `main` automatisch online, sobald die Tests grün sind.

## 5. In claude.ai verbinden

1. In claude.ai **Settings → Connectors → Add custom connector**.
2. Name: `Spielhafen`, URL: `https://<dein-app-name>.fly.dev/mcp` → **Add**.
3. Beim Connector auf **Connect** klicken. Es öffnet sich unsere Seite: E-Mail eingeben, Link in der Mail öffnen, **Sign in**, dann **Allow**.
4. Neuer Chat, Connector über **+ → Connectors** einschalten und schreiben:
   „Bau mir ein kleines Multiplayer-Partyspiel für 2 bis 6 Leute und stell es online.“
   Claude holt sich die Bauanleitung, baut das Spiel und antwortet mit dem Link.

Im Free-Plan von Claude ist genau ein eigener Connector erlaubt. Verbundene Apps siehst und trennst du im Dashboard unter „Connect your AI“.

## Wenn etwas nicht klappt

- **Keine Mail:** Bei Fly im Dashboard der App unter **Logs** nachsehen. Ohne `RESEND_API_KEY` steht der Login-Link dort.
- **Name schon vergeben:** `FLY_APP` ändern und den Workflow neu starten.
- **Notbremse:** Im Admin-Bereich den Notschalter umlegen, oder bei Fly die Maschine stoppen.
