# Sicherungen und Wiederherstellung

Gesichert werden die Datenbank (`DATA_DIR/lobbly.db`, als konsistenter SQLite-Abzug), alle Spieldateien
(`DATA_DIR/games/`) und Titelbilder (`DATA_DIR/covers/`), zusammen als eine `.tar.gz`-Datei
`lobbly-<datum>T<zeit>Z.tar.gz`. Jede Sicherung wird gleich nach dem Anlegen probehalber entpackt und
geprüft (Datenbank intakt, Prüfsumme, jede Datei der aktuellen Spielversionen vorhanden).

## Einstellungen (Umgebung)

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `BACKUP` | in Produktion an, lokal aus | `1` = täglicher Zeitplan an, `0` = aus |
| `BACKUP_HOUR` | `3` | Stunde (UTC), ab der täglich gesichert wird; verpasste Sicherungen holt der Server nach |
| `BACKUP_DIR` | `DATA_DIR/backups` | Ordner für Sicherungen |
| `BACKUP_KEEP_LAST` / `_DAILY` / `_WEEKLY` / `_MONTHLY` | `3` / `7` / `4` / `6` | Aufbewahrung: die letzten N, dazu die neueste je Tag, Woche, Monat |
| `BACKUP_S3_BUCKET` | – | Bucket auf S3-kompatiblem Speicher (AWS, Cloudflare R2, Hetzner, Backblaze B2, MinIO). Gesetzt = jede Sicherung wird hochgeladen |
| `BACKUP_S3_ENDPOINT` | AWS der Region | z. B. `https://<konto>.r2.cloudflarestorage.com`, `https://fsn1.your-objectstorage.com` |
| `BACKUP_S3_REGION` | `us-east-1` (R2: `auto`) | Region für die Signatur |
| `BACKUP_S3_ACCESS_KEY_ID` / `BACKUP_S3_SECRET_ACCESS_KEY` | – | Zugang (als Secret setzen) |
| `BACKUP_S3_PREFIX` | `lobbly-backups/` | Ordner im Bucket |
| `BACKUP_LOCAL_KEEP` | `2` (nur mit S3) | Mit S3 bleiben lokal nur so viele, die volle Aufbewahrung gilt im Bucket |

Ohne S3 liegen die Sicherungen auf derselben Platte wie die Daten. Das schützt vor Bedienfehlern und
kaputten Updates, nicht vor dem Verlust der Platte. Für echte Nutzer deshalb `BACKUP_S3_*` setzen
(der Admin-Bereich weist darauf hin). Auf Fly macht Fly zusätzlich täglich Snapshots des Volumes.

## Bedienung

- Admin > Overview > **Backups**: letzter Stand, Fehler, „Back up now".
- `node scripts/backup.js` legt eine Sicherung an (auch bei laufendem Server). `--list` zeigt alle, lokal und S3.
- `node scripts/restore.js` prüft die neueste Sicherung und zeigt den Inhalt, ändert aber nichts.
- `node scripts/restore.js <quelle> --yes` stellt wieder her. `<quelle>` ist `latest`, der Name einer
  Sicherung (wird bei Bedarf aus S3 geladen) oder ein Pfad zu einer `.tar.gz`-Datei.
  - Server läuft nicht: wird sofort übernommen.
  - Server läuft: wird nur vorbereitet (`DATA_DIR/.restore-staging`) und beim nächsten Start übernommen.
  - Der bisherige Stand bleibt in `DATA_DIR/pre-restore-<zeit>/` und kann von Hand zurückgeholt werden.
    Diese Ordner danach von Hand löschen, sie zählen zum Platz auf dem Volume.
- Beschädigte oder unvollständige Sicherungen werden abgelehnt (`--force` nur im Notfall).

Auf Fly: `fly ssh console -C "node scripts/restore.js latest --yes"`, danach `fly machine restart`.

Wiederhergestellt wird der Stand zum Zeitpunkt der Sicherung: Accounts, Spiele, Kommentare und Protokoll
danach sind weg. Laufende Räume liegen nur im Speicher und sind nie Teil einer Sicherung.
