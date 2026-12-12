// Bezahlung des Pro-Abos (lib/billing.js): Stripe Checkout, Webhooks mit Signatur, Plan setzen und entziehen,
// Kündigung, Kundenportal, Abo-Ende beim Löschen des Accounts. Stripe selbst wird durch einen kleinen
// Fake-Server ersetzt (STRIPE_API_BASE), die Webhooks werden simuliert und echt signiert.
// Start: node test/bezahlung.js
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { verifySignature, signPayload, checkBillingEnv } = require("../lib/billing");
const { checkEnv } = require("../lib/config");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);
const H = { "x-requested-with": "app", "content-type": "application/json" };
const SECRET = "whsec_testsecret123";
const KEYS = { STRIPE_SECRET_KEY: "sk_test_abc123", STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_MONTHLY: "price_month1", STRIPE_PRICE_YEARLY: "price_year1" };

// ---------- 1. Bausteine ohne Server ----------
function units() {
  const raw = Buffer.from(JSON.stringify({ id: "evt_1", type: "x" }));
  const h = signPayload(raw, SECRET);
  assert.ok(verifySignature(raw, h, SECRET));
  assert.ok(!verifySignature(raw, h, "whsec_other"), "falsches Geheimnis");
  assert.ok(!verifySignature(Buffer.from(raw.toString() + " "), h, SECRET), "veränderter Text");
  assert.ok(!verifySignature(raw, signPayload(raw, SECRET, Math.floor(Date.now() / 1000) - 600), SECRET), "zu alt");
  assert.ok(!verifySignature(raw, "", SECRET) && !verifySignature(raw, "t=1,v0=aa", SECRET) && !verifySignature(raw, "garbage", SECRET));
  // mehrere v1-Signaturen (Stripe beim Wechsel des Geheimnisses): eine passende reicht
  const t = Math.floor(Date.now() / 1000);
  assert.ok(verifySignature(raw, `t=${t},v1=${"00".repeat(32)},${signPayload(raw, SECRET, t).split(",")[1]}`, SECRET));
  ok("Webhook-Signatur: echt, falsches Geheimnis, verändert, zu alt, kaputt, mehrere v1");

  const run = (env) => { const e = [], w = []; checkBillingEnv(env, e, w); return { e, w }; };
  assert.deepEqual(run({}), { e: [], w: [] });
  assert.match(run({ BILLING: "1" }).e.join(), /STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY/);
  assert.deepEqual(run({ BILLING: "1", ...KEYS }).e, []);
  assert.match(run({ BILLING: "1", ...KEYS, STRIPE_WEBHOOK_SECRET: "abc" }).e.join(), /whsec_/);
  assert.match(run({ BILLING: "1", ...KEYS, STRIPE_PRICE_YEARLY: "price_month1" }).e.join(), /gleich/);
  assert.match(run({ ...KEYS }).w.join(), /BILLING ist nicht 1/);
  assert.match(run({ BILLING: "1", ...KEYS, NODE_ENV: "production" }).w.join(), /Testschlüssel/);
  assert.match(run({ BILLING: "yes" }).e.join(), /0 oder 1/);
  assert.match(checkEnv({ BILLING: "1" }).errors.join(), /BILLING=1 braucht/);
  ok("Startprüfung: BILLING=1 braucht alle Stripe-Einstellungen, Formate geprüft, Hinweise bei Testschlüssel");
}

// ---------- Fake-Stripe ----------
function fakeStripe() {
  const subs = new Map(), calls = [];
  let failNext = 0;
  const srv = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const params = Object.fromEntries(new URLSearchParams(body));
      calls.push({ method: req.method, path: req.url, params, auth: req.headers.authorization, version: req.headers["stripe-version"] });
      const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (failNext > 0) { failNext--; return send(500, { error: { type: "api_error", message: "boom" } }); }
      if (req.method === "POST" && req.url === "/v1/checkout/sessions") return send(200, { id: "cs_test_1", url: "https://checkout.stripe.test/c/pay/cs_test_1" });
      if (req.method === "POST" && req.url === "/v1/billing_portal/sessions") return send(200, { id: "bps_1", url: "https://billing.stripe.test/p/session/" + params.customer });
      const m = req.url.match(/^\/v1\/subscriptions\/([\w]+)$/);
      if (m) {
        const s = subs.get(m[1]);
        if (!s) return send(404, { error: { type: "invalid_request_error", code: "resource_missing" } });
        if (req.method === "DELETE") { s.status = "canceled"; s.ended_at = Math.floor(Date.now() / 1000); }
        return send(200, s);
      }
      send(404, { error: { message: "unknown" } });
    });
  });
  return {
    subs, calls, failOnce: () => { failNext = 1; },
    sub(id, { user, customer = "cus_" + id, price = "price_month1", status = "active", cancel = false } = {}) {
      const end = Math.floor(Date.now() / 1000) + 30 * 86400;
      const s = { id, object: "subscription", customer, status, cancel_at_period_end: cancel, cancel_at: cancel ? end : null, ended_at: null,
        metadata: user ? { user_id: user } : {}, items: { data: [{ price: { id: price }, current_period_end: end }] } };
      subs.set(id, s); return s;
    },
    listen: () => new Promise((r) => srv.listen(0, () => r(srv.address().port))),
    close: () => srv.close(),
  };
}

// Startet den Server. Ist der zufällige Port schon belegt (EADDRINUSE), neuer Versuch mit anderem Port;
// jeder andere Abbruch wird mit der Server-Ausgabe gemeldet (in CI sonst nicht sichtbar).
function start(env = {}) {
  const s = { out: () => "" };
  const once = () => {
    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "billing-test-"));
    const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    srv.stdout.on("data", (d) => { out += d; }); srv.stderr.on("data", (d) => { out += d; });
    Object.assign(s, { base: `http://localhost:${port}`, srv, out: () => out });
    return new Promise((res, rej) => {
      srv.stdout.on("data", () => out.includes("running") && res());
      srv.on("exit", (code) => rej(Object.assign(new Error(`exit ${code}\n${out.slice(-2000)}`), { code, out: () => out })));
    });
  };
  s.ready = (async () => {
    for (let i = 0; ; i++) {
      try { return await once(); }
      catch (e) { if (i >= 3 || !/EADDRINUSE/.test(e.out())) throw e; }
    }
  })();
  return s;
}

async function helpers(B) {
  const login = async (email) => {
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    return v.headers.get("set-cookie").split(";")[0];
  };
  const call = (cookie, p, method = "GET", body) => fetch(B + p, { method, headers: { ...H, cookie }, body: body ? JSON.stringify(body) : undefined });
  const me = async (cookie) => (await call(cookie, "/api/me")).json();
  const hook = async (event, { secret = SECRET, sig } = {}) => {
    const raw = JSON.stringify({ id: "evt_" + Math.random().toString(36).slice(2), object: "event", created: Math.floor(Date.now() / 1000), ...event });
    return fetch(B + "/api/billing/webhook", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig || signPayload(Buffer.from(raw), secret) }, body: raw });
  };
  return { login, call, me, hook };
}

// ---------- 2. Ausgeschaltet (Standard) ----------
async function off() {
  const s = start();
  await s.ready;
  try {
    const { login, call, me, hook } = await helpers(s.base);
    const c = await login("anna@example.com");
    const m = await me(c);
    assert.equal(m.billing.enabled, false); assert.equal(m.limits.billing.enabled, false); assert.equal(m.billing.subscription, null);
    assert.equal((await call(c, "/api/billing/checkout", "POST", { interval: "monthly" })).status, 404);
    assert.equal((await call(c, "/api/billing/portal", "POST")).status, 404);
    assert.equal((await hook({ type: "customer.subscription.updated", data: { object: { id: "sub_x" } } })).status, 404);
    const page = await (await fetch(s.base + "/account")).text();
    assert.match(page, /Get Pro · coming soon/);
    ok("Ohne Einstellungen: nichts kaufbar, Webhook 404, Kontoseite zeigt „coming soon“");
  } finally { s.srv.kill(); }
}

// ---------- 3. Eingeschaltet mit Fake-Stripe ----------
async function on() {
  const fake = fakeStripe();
  const fport = await fake.listen();
  const s = start({ BILLING: "1", ...KEYS, STRIPE_API_BASE: `http://127.0.0.1:${fport}` });
  await s.ready;
  try {
    const { login, call, me, hook } = await helpers(s.base);
    const admin = await login("boss@example.com"); // erster Account = Admin (lokal)
    const c = await login("mia@example.com");
    const mia = await me(c);
    assert.equal(mia.billing.enabled, true); assert.equal(mia.limits.billing.enabled, true); assert.equal(mia.limits.plan, "free");
    const uid = (await (await call(admin, "/api/admin/users")).json()).users.find(u => u.email === "mia@example.com").id;

    // Checkout
    assert.equal((await call(c, "/api/billing/checkout", "POST", { interval: "weekly" })).status, 400);
    const co = await call(c, "/api/billing/checkout", "POST", { interval: "yearly" });
    assert.equal(co.status, 200);
    assert.equal((await co.json()).url, "https://checkout.stripe.test/c/pay/cs_test_1");
    const cs = fake.calls.find(x => x.path === "/v1/checkout/sessions");
    assert.equal(cs.auth, "Bearer sk_test_abc123"); assert.equal(cs.version, "2025-03-31.basil");
    assert.equal(cs.params.mode, "subscription");
    assert.equal(cs.params["line_items[0][price]"], "price_year1"); assert.equal(cs.params["line_items[0][quantity]"], "1");
    assert.equal(cs.params["managed_payments[enabled]"], "true");
    assert.equal(cs.params.client_reference_id, uid);
    assert.equal(cs.params["subscription_data[metadata][user_id]"], uid);
    assert.equal(cs.params.customer_email, "mia@example.com");
    assert.match(cs.params.success_url, /\/account\?checkout=done#plan$/);
    // Nicht per API-Schlüssel (z. B. aus dem Chat), nicht ohne eigenen Header
    const key = (await (await call(c, "/api/key", "POST")).json()).apiKey;
    assert.equal((await fetch(s.base + "/api/billing/checkout", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: "{}" })).status, 403);
    assert.equal((await fetch(s.base + "/api/billing/checkout", { method: "POST", headers: { cookie: c, "content-type": "application/json" }, body: "{}" })).status, 403);
    ok("Checkout: Stripe-Sitzung mit Preis, Managed Payments, Nutzer-ID im Abo, Rückkehr zur Kontoseite; nur im Browser");

    // Webhooks: falsche Signatur
    fake.sub("sub_1", { user: uid, customer: "cus_mia", price: "price_year1" });
    const done = { type: "checkout.session.completed", data: { object: { id: "cs_test_1", object: "checkout.session", mode: "subscription", client_reference_id: uid, customer: "cus_mia", subscription: "sub_1" } } };
    assert.equal((await hook(done, { secret: "whsec_wrong" })).status, 400);
    assert.equal((await hook(done, { sig: "t=1,v1=abc" })).status, 400);
    assert.equal((await me(c)).limits.plan, "free");
    ok("Webhook mit falscher oder alter Signatur: 400, nichts geändert");

    // Bezahlt: Pro
    let r = await hook(done);
    assert.equal(r.status, 200); assert.equal((await r.json()).plan, "pro");
    let m = await me(c);
    assert.equal(m.limits.plan, "pro"); assert.equal(m.limits.maxPlayersPerRoom, 32);
    assert.equal(m.billing.subscription.status, "active"); assert.equal(m.billing.subscription.interval, "yearly");
    assert.ok(m.billing.subscription.periodEnd > Date.now() + 29 * 86400000); assert.equal(m.billing.canManage, true); assert.equal(m.billing.manual, false);
    assert.ok(!JSON.stringify(m.billing).includes("cus_mia") && !JSON.stringify(m.billing).includes("sub_1"), "keine Stripe-IDs im Browser");
    // Doppelt zugestellt: bleibt gleich
    assert.equal((await hook(done)).status, 200); assert.equal((await me(c)).limits.plan, "pro");
    // Nochmal kaufen geht nicht
    assert.equal((await call(c, "/api/billing/checkout", "POST", { interval: "monthly" })).status, 409);
    ok("checkout.session.completed: Abo frisch von Stripe geholt, Pro aktiv (32 Spieler), doppelte Zustellung harmlos");

    // Kundenportal
    r = await call(c, "/api/billing/portal", "POST");
    assert.equal(r.status, 200); assert.equal((await r.json()).url, "https://billing.stripe.test/p/session/cus_mia");
    assert.match(fake.calls.find(x => x.path === "/v1/billing_portal/sessions").params.return_url, /\/account#plan$/);
    ok("Kundenportal-Link für „Manage subscription“");

    // Gekündigt zum Periodenende: bleibt Pro bis dahin
    fake.subs.get("sub_1").cancel_at_period_end = true;
    const upd = { type: "customer.subscription.updated", data: { object: { id: "sub_1", object: "subscription", status: "active" } } };
    assert.equal((await hook(upd)).status, 200);
    m = await me(c);
    assert.equal(m.limits.plan, "pro"); assert.equal(m.billing.subscription.cancelAtPeriodEnd, true);
    // Zahlung fehlgeschlagen (past_due): Pro bleibt, Hinweis
    fake.subs.get("sub_1").cancel_at_period_end = false; fake.subs.get("sub_1").status = "past_due";
    await hook(upd);
    m = await me(c);
    assert.equal(m.limits.plan, "pro"); assert.equal(m.billing.subscription.status, "past_due");
    ok("Kündigung zum Periodenende und fehlgeschlagene Zahlung: Pro bleibt, Status sichtbar");

    // Webhooks in falscher Reihenfolge: ein altes "created"-Ereignis ändert nichts, weil der aktuelle Stand geholt wird
    fake.subs.get("sub_1").status = "canceled"; fake.subs.get("sub_1").ended_at = Math.floor(Date.now() / 1000);
    await hook({ type: "customer.subscription.deleted", data: { object: { id: "sub_1", status: "canceled" } } });
    await hook({ type: "customer.subscription.created", data: { object: { id: "sub_1", status: "active" } } });
    m = await me(c);
    assert.equal(m.limits.plan, "free"); assert.equal(m.limits.maxPlayersPerRoom, 8); assert.equal(m.billing.subscription.status, "canceled");
    ok("Abo beendet: zurück auf Free; spätes altes Ereignis macht es nicht wieder Pro");

    // Stripe nicht erreichbar: 500, damit Stripe es erneut schickt
    fake.sub("sub_2", { user: uid, customer: "cus_mia", price: "price_month1" });
    fake.failOnce();
    assert.equal((await hook({ type: "customer.subscription.created", data: { object: { id: "sub_2" } } })).status, 500);
    assert.equal((await me(c)).limits.plan, "free");
    assert.equal((await hook({ type: "customer.subscription.created", data: { object: { id: "sub_2" } } })).status, 200);
    m = await me(c);
    assert.equal(m.limits.plan, "pro"); assert.equal(m.billing.subscription.interval, "monthly");
    ok("Stripe kurz nicht erreichbar: Webhook 500, Wiederholung klappt, neues Monatsabo = Pro");

    // Fremde Preise und unbekannte Ereignisse werden ignoriert
    fake.sub("sub_other", { user: uid, price: "price_somethingelse", status: "canceled" });
    r = await hook({ type: "customer.subscription.updated", data: { object: { id: "sub_other" } } });
    assert.equal((await r.json()).ignored, "price");
    r = await hook({ type: "invoice.paid", data: { object: { id: "in_1" } } });
    assert.equal(r.status, 200); assert.equal((await r.json()).ignored, "event");
    r = await hook({ type: "customer.subscription.updated", data: { object: { id: "sub_gone" } } });
    assert.equal(r.status, 200);
    assert.equal((await me(c)).limits.plan, "pro");
    ok("Fremde Produkte, unbekannte Ereignisse und gelöschte Abos ändern nichts");

    // Von Hand vergebenes Pro (Admin) bleibt, auch wenn ein Abo endet
    const c2 = await login("leo@example.com");
    const uid2 = (await (await call(admin, "/api/admin/users")).json()).users.find(u => u.email === "leo@example.com").id;
    assert.equal((await call(admin, `/api/admin/users/${uid2}`, "POST", { action: "plan", plan: "pro", note: "Demo" })).status, 200);
    fake.sub("sub_leo", { user: uid2, status: "canceled" });
    await hook({ type: "customer.subscription.deleted", data: { object: { id: "sub_leo" } } });
    m = await me(c2);
    assert.equal(m.limits.plan, "pro"); assert.equal(m.billing.manual, true);
    ok("Vom Admin vergebenes Pro bleibt bei einem Abo-Ende");

    // Protokoll und Admin-Ansicht
    const audit = JSON.stringify(await (await call(admin, "/api/admin/audit?limit=500")).json());
    assert.ok(audit.includes("billing-upgrade") && audit.includes("billing-downgrade") && audit.includes("billing-checkout"));
    const hist = await (await call(admin, `/api/admin/users/${uid}/history`)).json();
    assert.equal(hist.user.paid.interval, "monthly"); assert.equal(hist.user.paid.status, "active");
    ok("Protokoll (Kategorie Billing) und Admin-Verlauf zeigen das Abo");

    // Account löschen beendet das laufende Abo bei Stripe
    fake.failOnce();
    r = await call(c, "/api/me/delete", "POST", { confirm: "mia@example.com" });
    assert.equal(r.status, 502, "Abo nicht beendet: Account bleibt");
    assert.equal((await call(c, "/api/me")).status, 200);
    r = await call(c, "/api/me/delete", "POST", { confirm: "mia@example.com" });
    assert.equal(r.status, 200);
    assert.ok(fake.calls.some(x => x.method === "DELETE" && x.path === "/v1/subscriptions/sub_2"));
    assert.equal(fake.subs.get("sub_2").status, "canceled");
    ok("Account löschen beendet das Abo sofort; klappt das nicht, bleibt der Account");
  } finally { s.srv.kill(); fake.close(); }
}

// ---------- 4. BILLING=1 ohne Schlüssel: Start abgebrochen ----------
async function misconfigured() {
  const s = start({ BILLING: "1" });
  const e = await s.ready.then(() => null, (x) => x);
  assert.ok(e && e.code === 1, "Start muss abbrechen");
  assert.match(s.out(), /BILLING=1 braucht STRIPE_SECRET_KEY/);
  ok("BILLING=1 ohne Stripe-Schlüssel: Server startet nicht und nennt, was fehlt");
}

(async () => {
  units();
  await off();
  await on();
  await misconfigured();
  console.log("Bezahlung: alle Tests bestanden");
})().catch((e) => { console.error(e); process.exit(1); });
