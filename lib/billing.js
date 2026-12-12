// Bezahlung des Pro-Abos über Stripe Checkout mit Managed Payments (Stripe ist Händler und kümmert sich um
// Umsatzsteuer, Rechnungen, Erstattungen). Ohne Einstellungen ist alles aus: kein Kaufknopf, Webhook antwortet 404.
//
//   BILLING=1                 Kaufen und Abo verwalten einschalten (sonst "coming soon")
//   STRIPE_SECRET_KEY         sk_live_… oder sk_test_… (bzw. eingeschränkter Schlüssel rk_…)
//   STRIPE_WEBHOOK_SECRET     whsec_… des Webhook-Endpunkts <BASE_URL>/api/billing/webhook
//   STRIPE_PRICE_MONTHLY      price_… für 9 $/Monat
//   STRIPE_PRICE_YEARLY       price_… für 79 $/Jahr
//   STRIPE_MANAGED_PAYMENTS=0 nur falls Managed Payments (noch) nicht freigeschaltet ist; dann ist man selbst Händler
//
// Ablauf: /api/billing/checkout legt eine Checkout-Sitzung an (Nutzer-ID steht im Abo als metadata.user_id),
// Stripe schickt danach Webhooks. Bei jedem Abo-Ereignis holen wir das Abo frisch von Stripe: so ist die
// Reihenfolge der Webhooks egal und doppelte Zustellungen schaden nicht. Pro gibt es, solange das Abo
// active, trialing oder past_due ist (past_due = Zahlung fehlgeschlagen, Stripe versucht es erneut).
// Gekündigte Abos laufen bis zum Ende des bezahlten Zeitraums weiter (cancel_at_period_end).
"use strict";
const crypto = require("crypto");

const PRO_STATUSES = new Set(["active", "trialing", "past_due"]);
const API_VERSION = "2025-03-31.basil"; // Mindestversion für Managed Payments
const TOLERANCE_S = 300;                // Webhook-Signaturen älter als 5 Minuten gelten nicht (Schutz vor Wiederholung)

class BillingError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function billingConfig(env = process.env) {
  return {
    enabled: env.BILLING === "1",
    secretKey: env.STRIPE_SECRET_KEY || "",
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || "",
    prices: { monthly: env.STRIPE_PRICE_MONTHLY || "", yearly: env.STRIPE_PRICE_YEARLY || "" },
    managedPayments: env.STRIPE_MANAGED_PAYMENTS !== "0",
    apiBase: (env.STRIPE_API_BASE || "https://api.stripe.com").replace(/\/$/, ""), // nur Tests zeigen auf einen Fake-Server
  };
}

// Startprüfung (lib/config.js): Fehler und Warnungen auf Deutsch für den Betreiber
function checkBillingEnv(env, errors, warnings) {
  const c = billingConfig(env);
  const keys = { STRIPE_SECRET_KEY: c.secretKey, STRIPE_WEBHOOK_SECRET: c.webhookSecret, STRIPE_PRICE_MONTHLY: c.prices.monthly, STRIPE_PRICE_YEARLY: c.prices.yearly };
  if (env.BILLING !== undefined && env.BILLING !== "" && !["0", "1"].includes(env.BILLING)) errors.push(`BILLING="${env.BILLING}" muss 0 oder 1 sein.`);
  if (c.enabled) {
    const missing = Object.entries(keys).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) errors.push(`BILLING=1 braucht ${missing.join(", ")} (Stripe-Dashboard, siehe docs/bezahlung.md).`);
  }
  if (c.secretKey && !/^(sk|rk)_(live|test)_\w+$/.test(c.secretKey)) errors.push("STRIPE_SECRET_KEY sieht nicht wie ein Stripe-Schlüssel aus (sk_live_… oder sk_test_…).");
  if (c.webhookSecret && !/^whsec_\w+$/.test(c.webhookSecret)) errors.push("STRIPE_WEBHOOK_SECRET muss mit whsec_ beginnen.");
  for (const k of ["STRIPE_PRICE_MONTHLY", "STRIPE_PRICE_YEARLY"]) if (keys[k] && !/^price_\w+$/.test(keys[k])) errors.push(`${k} muss eine Preis-ID sein (price_…).`);
  if (c.prices.monthly && c.prices.monthly === c.prices.yearly) errors.push("STRIPE_PRICE_MONTHLY und STRIPE_PRICE_YEARLY sind gleich.");
  if (!c.enabled && c.secretKey) warnings.push("Stripe-Schlüssel sind gesetzt, aber BILLING ist nicht 1: Pro ist nicht kaufbar. Webhooks zu bestehenden Abos werden trotzdem verarbeitet.");
  if (c.enabled && env.NODE_ENV === "production" && /^(sk|rk)_test_/.test(c.secretKey)) warnings.push("STRIPE_SECRET_KEY ist ein Testschlüssel: Zahlungen sind nicht echt.");
  if (c.enabled && !c.managedPayments) warnings.push("STRIPE_MANAGED_PAYMENTS=0: Stripe ist nicht Händler, Umsatzsteuer und Rechnungen liegen dann bei dir.");
}

// Stripe-Signatur prüfen: Kopf "Stripe-Signature: t=<sekunden>,v1=<hex hmac-sha256 von "t.rohtext">"
function verifySignature(raw, header, secret, now = Date.now()) {
  if (!secret || !header) return false;
  const parts = String(header).split(",").map(s => s.trim().split("="));
  const t = Number((parts.find(([k]) => k === "t") || [])[1]);
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v || "");
  if (!Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - t) > TOLERANCE_S) return false;
  const want = crypto.createHmac("sha256", secret).update(`${t}.`).update(raw).digest();
  return sigs.some(s => { const b = Buffer.from(s, "hex"); return b.length === want.length && crypto.timingSafeEqual(b, want); });
}

// Für Tests und simulierte Webhooks: gültigen Signatur-Kopf bauen
function signPayload(raw, secret, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex")}`;
}

// Stripe erwartet Formular-Kodierung mit Klammern: a[b][0]=c
function form(obj, prefix = "", out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join("&");
}

function createBilling({ store, config = billingConfig(), audit = () => {}, log = { warn() {}, error() {}, info() {} }, fetchImpl = fetch }) {
  const c = config;
  const configured = !!(c.secretKey && c.webhookSecret); // Webhooks verarbeiten (auch wenn Kaufen aus ist)
  const enabled = !!(c.enabled && configured && c.prices.monthly && c.prices.yearly);
  const intervalOf = (priceId) => priceId === c.prices.monthly ? "monthly" : priceId === c.prices.yearly ? "yearly" : null;

  async function stripe(method, p, body) {
    let r;
    try {
      r = await fetchImpl(c.apiBase + p, {
        method,
        headers: { authorization: `Bearer ${c.secretKey}`, "stripe-version": API_VERSION, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        body: body ? form(body) : undefined, signal: AbortSignal.timeout(15000),
      });
    } catch (e) { throw new BillingError(502, "The payment service didn't answer. Please try again in a moment."); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      log.error("Stripe: Anfrage fehlgeschlagen", { status: r.status, path: p, stripeError: data.error && { type: data.error.type, code: data.error.code, message: data.error.message } });
      throw new BillingError(r.status === 404 ? 404 : 502, "The payment service reported an error. Please try again in a moment.");
    }
    return data;
  }

  // Abo → was wir speichern (nur das Nötige, keine Zahlungsdaten)
  function summarize(sub) {
    const item = (sub.items && sub.items.data && sub.items.data[0]) || {};
    const priceId = item.price && item.price.id;
    const periodEnd = item.current_period_end || sub.current_period_end || null; // ab API 2025-03-31 am Abo-Posten
    return {
      provider: "stripe", customerId: sub.customer, subscriptionId: sub.id, status: sub.status, interval: intervalOf(priceId), priceId: priceId || null,
      cancelAtPeriodEnd: !!(sub.cancel_at_period_end || sub.cancel_at), periodEnd: periodEnd ? periodEnd * 1000 : null,
      cancelAt: sub.cancel_at ? sub.cancel_at * 1000 : null, endedAt: sub.ended_at ? sub.ended_at * 1000 : null, syncedAt: Date.now(),
    };
  }

  function userForSubscription(sub) {
    const id = sub.metadata && sub.metadata.user_id;
    return (id && store.userById(id)) || store.allUsers().find(u => u.billing && (u.billing.subscriptionId === sub.id || u.billing.customerId === sub.customer)) || null;
  }

  // Plan aus dem Abo ableiten und speichern. Von Hand vergebenes Pro (Admin) wird durch ein Abo-Ende nicht entzogen.
  function apply(user, sub, why) {
    const b = summarize(sub);
    if (!b.interval) { log.warn("Stripe: Abo mit unbekanntem Preis ignoriert", { subscription: sub.id, price: b.priceId }); return { ignored: "price" }; }
    // Ein Nutzer, mehrere Abos (z. B. doppelt gekauft): ein noch laufendes anderes Abo nicht durch ein beendetes überschreiben
    const prev = user.billing;
    if (prev && prev.subscriptionId && prev.subscriptionId !== b.subscriptionId && PRO_STATUSES.has(prev.status) && !PRO_STATUSES.has(b.status)) return { ignored: "other-active" };
    const pro = PRO_STATUSES.has(b.status);
    const patch = { billing: b };
    const was = user.plan || "free";
    if (pro) { patch.plan = "pro"; patch.planSource = "billing"; }
    else if (user.planSource === "billing" || (!user.planSource && prev && prev.subscriptionId)) { patch.plan = "free"; patch.planSource = null; }
    store.updateUser(user.id, patch);
    const now = patch.plan || was;
    if (now !== was || !prev || prev.status !== b.status || prev.cancelAtPeriodEnd !== b.cancelAtPeriodEnd || prev.interval !== b.interval)
      audit("billing", "billing-" + (now !== was ? (now === "pro" ? "upgrade" : "downgrade") : "update"), user.email,
        `${b.status}${b.cancelAtPeriodEnd ? " (ends " + new Date(b.periodEnd || b.cancelAt).toISOString().slice(0, 10) + ")" : ""} · ${b.interval} · ${why}`, { userId: user.id });
    return { plan: now, status: b.status };
  }

  async function syncSubscription(subId, why, userHint) {
    const sub = await stripe("GET", `/v1/subscriptions/${encodeURIComponent(subId)}`);
    const user = userHint || userForSubscription(sub);
    if (!user) { log.warn("Stripe: Abo ohne passenden Nutzer", { subscription: sub.id, customer: sub.customer }); return { ignored: "user" }; }
    return apply(user, sub, why);
  }

  // Webhook: Rohtext + Signatur-Kopf. Liefert { status, body } für die Antwort.
  async function webhook(raw, sigHeader) {
    if (!configured) return { status: 404, body: { error: "Billing is not set up." } };
    if (!verifySignature(raw, sigHeader, c.webhookSecret)) return { status: 400, body: { error: "Invalid signature." } };
    let ev; try { ev = JSON.parse(raw.toString("utf8")); } catch { return { status: 400, body: { error: "Invalid JSON." } }; }
    const obj = (ev.data && ev.data.object) || {};
    try {
      if (ev.type === "checkout.session.completed" && obj.mode === "subscription" && obj.subscription) {
        const user = (obj.client_reference_id && store.userById(obj.client_reference_id)) || null;
        if (user && obj.customer && !(user.billing && user.billing.customerId)) store.updateUser(user.id, { billing: { ...(user.billing || {}), provider: "stripe", customerId: obj.customer } });
        return { status: 200, body: { ok: true, ...(await syncSubscription(obj.subscription, ev.type, user)) } };
      }
      if (/^customer\.subscription\.(created|updated|deleted|paused|resumed|pending_update_applied|pending_update_expired)$/.test(ev.type) && obj.id) {
        return { status: 200, body: { ok: true, ...(await syncSubscription(obj.id, ev.type)) } };
      }
      return { status: 200, body: { ok: true, ignored: "event" } }; // andere Ereignisse brauchen wir nicht
    } catch (e) {
      if (e instanceof BillingError && e.status === 404) return { status: 200, body: { ok: true, ignored: "gone" } };
      log.error("Stripe-Webhook: Verarbeitung fehlgeschlagen, Stripe versucht es erneut", { type: ev.type, err: { message: e.message } });
      return { status: 500, body: { error: "Try again." } }; // Stripe wiederholt fehlgeschlagene Webhooks bis zu 3 Tage
    }
  }

  // Bezahlseite öffnen. interval: "monthly" | "yearly". Liefert die Stripe-Adresse für die Weiterleitung.
  async function checkout(user, interval, appUrl) {
    if (!enabled) throw new BillingError(404, "Pro can't be bought yet.");
    const price = c.prices[interval];
    if (!price) throw new BillingError(400, "Pick monthly or yearly.");
    if (user.billing && PRO_STATUSES.has(user.billing.status)) throw new BillingError(409, "You already have Pro. Manage your subscription on your account page.");
    const s = await stripe("POST", "/v1/checkout/sessions", {
      mode: "subscription",
      line_items: { 0: { price, quantity: 1 } },
      ...(c.managedPayments ? { managed_payments: { enabled: true } } : {}),
      client_reference_id: user.id,
      ...(user.billing && user.billing.customerId ? { customer: user.billing.customerId } : { customer_email: user.email }),
      subscription_data: { metadata: { user_id: user.id } },
      metadata: { user_id: user.id },
      success_url: `${appUrl}/account?checkout=done#plan`,
      cancel_url: `${appUrl}/account?checkout=cancelled#plan`,
    });
    audit(user.email, "billing-checkout", user.email, interval, { userId: user.id });
    return { url: s.url };
  }

  // Stripe-Kundenportal: Zahlungsart ändern, kündigen, Rechnungen
  async function portal(user, appUrl) {
    if (!configured) throw new BillingError(404, "Billing is not set up.");
    const cid = user.billing && user.billing.customerId;
    if (!cid) throw new BillingError(404, "You don't have a subscription yet.");
    const s = await stripe("POST", "/v1/billing_portal/sessions", { customer: cid, return_url: `${appUrl}/account#plan` });
    return { url: s.url };
  }

  // Account löschen: laufendes Abo sofort beenden, damit nicht weiter abgebucht wird
  async function cancelForDeletion(user) {
    const b = user.billing;
    if (!b || !b.subscriptionId || !PRO_STATUSES.has(b.status)) return { cancelled: false };
    if (!configured) throw new BillingError(409, "Your Pro subscription is still running. Please cancel it first, then delete your account.");
    try { await stripe("DELETE", `/v1/subscriptions/${encodeURIComponent(b.subscriptionId)}`); }
    catch (e) { if (!(e instanceof BillingError && e.status === 404)) throw new BillingError(502, "We couldn't cancel your Pro subscription right now, so your account wasn't deleted. Please try again in a moment."); }
    audit("billing", "billing-cancel", user.email, "account deleted", { userId: user.id });
    return { cancelled: true };
  }

  // Was das Konto über die Bezahlung zeigen darf (keine IDs)
  function infoFor(user) {
    const b = user && user.billing;
    const sub = b && b.subscriptionId ? { status: b.status, interval: b.interval, cancelAtPeriodEnd: !!b.cancelAtPeriodEnd, periodEnd: b.periodEnd || null } : null;
    return { enabled, canManage: configured && !!(b && b.customerId), subscription: sub, manual: user && user.plan === "pro" && user.planSource !== "billing" };
  }

  return { enabled, configured, webhook, checkout, portal, cancelForDeletion, infoFor, syncSubscription };
}

module.exports = { createBilling, billingConfig, checkBillingEnv, verifySignature, signPayload, BillingError, PRO_STATUSES };
