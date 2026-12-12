# Bezahlung (Pro-Abo)

Pro kostet 9 $/Monat oder 79 $/Jahr. Bezahlt wird über **Stripe Checkout mit Managed Payments**: Stripe (bzw. Link) ist Händler gegenüber dem Kunden, berechnet und führt Umsatzsteuer/VAT ab, verschickt Rechnungen und Quittungen und kümmert sich um Erstattungen und Rückbuchungen. Wir speichern keine Zahlungsdaten, nur Status, Laufzeit und die Stripe-IDs von Kunde und Abo.

Lemon Squeezy war geplant, nimmt aber seit 16.11.2026 keine neuen Shops mehr an und stellt die Zahlungen am 31.03.2027 ein. Managed Payments ist der offizielle Nachfolger.

Ohne Einstellungen ist alles aus: Die Kontoseite zeigt „Get Pro · coming soon“, `/api/billing/*` antwortet 404. Pro lässt sich wie bisher im Admin von Hand vergeben.

## Einrichten (einmalig)

1. Stripe-Konto anlegen (Firmensitz in einem [unterstützten Land](https://docs.stripe.com/payments/managed-payments/eligibility), Deutschland geht).
2. **Settings → Managed Payments** einschalten (Stripe prüft das Konto).
3. **Product catalog → Add product** „Hostjam Pro“, Steuercode `txcd_10103000` (SaaS, personal use) oder ein anderer mit „Eligible for Managed Payments“. Zwei Preise anlegen: 9 USD monatlich, 79 USD jährlich. Die beiden `price_…`-IDs notieren.
4. **Settings → Billing → Customer portal** aktivieren: Kündigen erlauben, Zahlungsart ändern erlauben, Rechnungen anzeigen. Optional Wechsel monatlich ↔ jährlich mit beiden Preisen.
5. **Developers → Webhooks → Add endpoint**: `https://<BASE_URL>/api/billing/webhook`, Ereignisse:
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`. Das Signing secret `whsec_…` notieren.
6. **Developers → API keys**: Secret key `sk_…` (oder ein eingeschränkter Schlüssel mit Schreibrechten auf Checkout Sessions, Customer portal, Subscriptions).
7. Unter **Settings → Checkout** Links zu AGB und Datenschutz eintragen (`/legal/terms`, `/legal/privacy`).

Erst alles im **Testmodus** (Schlüssel `sk_test_…`, Testkarte `4242 4242 4242 4242`) durchspielen, dann dieselben Schritte im Live-Modus wiederholen (Live hat eigene Preise, Webhook und Schlüssel).

## Einstellungen

| Variable | Wert |
| --- | --- |
| `BILLING` | `1` schaltet Kaufen ein. Ohne oder `0`: aus. |
| `STRIPE_SECRET_KEY` | `sk_live_…` / `sk_test_…` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` |
| `STRIPE_PRICE_MONTHLY` | `price_…` (9 $/Monat) |
| `STRIPE_PRICE_YEARLY` | `price_…` (79 $/Jahr) |
| `STRIPE_MANAGED_PAYMENTS` | Standard an. `0` nur, falls Managed Payments noch nicht freigeschaltet ist: dann ist man selbst Händler und für Steuern zuständig. |

Auf Fly: `flyctl secrets set --app <app> BILLING=1 STRIPE_SECRET_KEY=… STRIPE_WEBHOOK_SECRET=… STRIPE_PRICE_MONTHLY=… STRIPE_PRICE_YEARLY=…`

Die Startprüfung bricht ab, wenn `BILLING=1` gesetzt ist und etwas fehlt, und warnt bei Testschlüssel in Produktion.

## Ablauf

- **Kaufen**: Kontoseite → „Get Pro · $9/month“ oder „Yearly · $79“ → Stripe-Bezahlseite → zurück zu `/account?checkout=done`. Die Seite wartet bis zu 30 s, bis der Webhook Pro freischaltet.
- **Webhook**: Signatur (`Stripe-Signature`, höchstens 5 Minuten alt) wird geprüft. Bei jedem Abo-Ereignis holen wir das Abo frisch von Stripe, damit Reihenfolge und doppelte Zustellung egal sind. Ist Stripe nicht erreichbar, antworten wir 500 und Stripe wiederholt.
- **Pro** gibt es bei Status `active`, `trialing` und `past_due` (Zahlung fehlgeschlagen, Stripe versucht es erneut; die Kontoseite zeigt einen Hinweis). Gekündigte Abos laufen bis zum Ende des bezahlten Zeitraums.
- **Verwalten**: „Manage subscription“ öffnet das Stripe-Kundenportal (kündigen, Zahlungsart, Rechnungen). Kunden können ihr Abo auch über link.com verwalten.
- **Account löschen** beendet ein laufendes Abo sofort. Gelingt das nicht, wird der Account nicht gelöscht.
- **Von Hand vergebenes Pro** (Admin) bleibt, auch wenn ein Abo endet.
- Im Admin-Protokoll stehen Kauf, Upgrade, Downgrade und Änderungen unter „Billing“; der Verlauf eines Accounts zeigt das Abo.

Tests: `node test/bezahlung.js` (Fake-Stripe, simulierte und echt signierte Webhooks).
