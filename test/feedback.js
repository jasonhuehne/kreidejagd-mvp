// Feedback/Support (lib/feedback.js) und Fehlerübersicht (lib/errorlog.js) für die Beta:
// "Feedback" in Kopf- und Fußzeile, mit oder ohne Konto; Admin > Feedback mit Antwort per Mail, erledigt, löschen;
// Admin > Overview > Errors zeigt gruppierte Serverfehler. Konto löschen nimmt das Feedback mit.
// Start: node test/feedback.js   (eigener Server, leerer Datenordner; SHOTS=1 für Screenshots)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { createFeedback } = require("../lib/feedback");
const { createErrorLog, normPath } = require("../lib/errorlog");

const PORT = require("./port")();
const APP = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;
const ok = (m) => console.log("✓", m);
const H = { "x-requested-with": "app", "content-type": "application/json" };

const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: u.searchParams.get("token") }) }); };
async function login(email) {
  const { devLink } = await (await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
  return (await redeem(devLink)).headers.get("set-cookie").split(";")[0];
}
const call = (cookie, p, body, method = "POST") => fetch(APP + p, { method: body ? method : "GET", headers: { ...H, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined })
  .then(async r => ({ ...(await r.json().catch(() => ({}))), status: r.status }));

// Einfaches Fach wie store.bucket
function fakeStore(users = {}) {
  const m = {};
  return { userById: (id) => users[id] || null, bucket: () => ({ get: (k) => m[k] || null, put: (k, v) => (m[k] = v), update: (k, p) => (m[k] ? Object.assign(m[k], p) : null),
    del: (k) => delete m[k], values: () => Object.values(m) }) };
}

(async () => {
  // ---------- Module ----------
  let t = 1000;
  const fb = createFeedback({ store: fakeStore({ u1: { id: "u1", email: "a@example.com", handle: "ann" } }), now: () => t++ });
  assert.throws(() => fb.submit(null, { text: "  " }), /few words/);
  assert.throws(() => fb.submit(null, { text: "x".repeat(2001) }), /under 2000/);
  assert.throws(() => fb.submit(null, { text: "Hello there", email: "nope" }), /email/);
  const a = fb.submit(null, { text: "Love it", kind: "idea", email: " Bob@Example.com ", page: "/dashboard?x=1#y" });
  assert.equal(a.email, "bob@example.com"); assert.equal(a.page, "/dashboard"); assert.equal(a.userId, null);
  const b = fb.submit({ id: "u1", email: "a@example.com" }, { text: "Upload broke", kind: "weird", email: "ignored@example.com", page: "javascript:alert(1)" });
  assert.equal(b.kind, "other", "unbekannte Art = other"); assert.equal(b.email, "a@example.com", "Konto-Adresse statt Eingabe"); assert.equal(b.page, "");
  assert.equal(fb.openCount(), 2);
  fb.setStatus(a.id, "done");
  assert.deepEqual(fb.list({ status: "new" }).map(f => f.id), [b.id]);
  assert.equal(fb.list({ status: "all" })[0].handle, "ann", "neueste zuerst, mit Profilname");
  fb.addReply(b.id, { by: "admin@example.com", subject: "Re" });
  assert.equal(fb.get(b.id).status, "done", "Antwort = erledigt");
  ok("Feedback-Modul: Prüfungen, Konto-Adresse, Seite ohne Query, Status, Antwort markiert erledigt");

  t = Date.now();
  const el = createErrorLog({ now: () => t });
  const fakeLog = { error: () => {}, fatal: () => {} };
  el.wrap(fakeLog);
  fakeLog.error("Server error", { err: new Error("boom"), method: "GET", path: "/api/games/ab12cd34/source" });
  fakeLog.error("Server error", { err: new Error("boom"), method: "GET", path: "/api/games/zz99yy88/source" });
  fakeLog.fatal("Crash", new Error("bad"));
  t += 25 * 3600 * 1000;
  fakeLog.error("Late", {});
  const s = el.summary();
  assert.equal(s.total, 4); assert.equal(s.last24h, 1); assert.equal(s.fatal24h, 0);
  const grp = s.groups.find(g => g.msg === "Server error");
  assert.equal(grp.count, 2, "gleicher Fehler, andere ID = eine Gruppe"); assert.equal(grp.path, "/api/games/:id/source");
  assert.equal(normPath("/api/admin/feedback/f_0a1b2c3d4e5f"), "/api/admin/feedback/:id");
  assert.equal(normPath("/dashboard"), "/dashboard");
  ok("Fehlerliste: Logger umhüllt, Gruppierung ohne IDs, Zählung 24 h");

  // ---------- Server ----------
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "feedback-test-"));
  const env = { ...process.env, BETA_MODE: "1", PORT, DATA_DIR: dataDir, QUIET: "1" };
  delete env.RESEND_API_KEY;
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  srv.stderr.on("data", () => {}); // Fehler-Logs dieses Tests nicht ausgeben
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const boss = await login("jason@example.com"); // erster Account = Admin (lokal)
    const mia = await login("mia@example.com");

    assert.equal((await fetch(APP + "/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 403, "CSRF-Schutz");
    assert.equal((await call(null, "/api/feedback", { text: "hi there", email: "x" })).status, 400);
    { const x = await call(null, "/api/feedback", { text: "Blocked by mistake?", kind: "question", email: "anon@example.com", page: "/login" }); assert.equal(x.status, 201, JSON.stringify(x)); }
    assert.equal((await call(mia, "/api/feedback", { text: "The lobby button is hard to find", kind: "bug", page: "/dashboard" })).status, 201);
    assert.equal((await call(mia, "/api/admin/feedback")).status, 403, "nur Admins");
    let list = (await call(boss, "/api/admin/feedback")).feedback;
    assert.equal(list.length, 2);
    const mine = list.find(f => f.email === "mia@example.com");
    assert.ok(mine.hasAccount && mine.kind === "bug");
    const anon = list.find(f => f.email === "anon@example.com");
    assert.equal(anon.hasAccount, false);
    assert.equal((await call(boss, "/api/admin/overview")).counts.feedback, 2);
    assert.ok((await call(boss, "/api/admin/notifications")).notifications.some(n => /Something broke from mia@example.com/.test(n.text)), "Benachrichtigung im Admin");
    // Antwort nur an Konten, geht als Mail raus und markiert erledigt
    assert.equal((await call(boss, `/api/admin/feedback/${anon.id}`, { action: "reply", subject: "Hi", body: "Hello" })).status, 400);
    let r = await call(boss, `/api/admin/feedback/${mine.id}`, { action: "reply", subject: "Re: your feedback", body: "Thanks, fixed!" });
    assert.equal(r.status, 200, JSON.stringify(r));
    list = (await call(boss, "/api/admin/feedback?status=all")).feedback;
    assert.equal(list.find(f => f.id === mine.id).status, "done");
    assert.equal(list.find(f => f.id === mine.id).replies.length, 1);
    assert.ok((await call(boss, "/api/admin/mails")).mails.some(m => m.to === "mia@example.com" && m.subject === "Re: your feedback"), "Mail im Verlauf");
    assert.equal((await call(boss, `/api/admin/feedback/${anon.id}`, { action: "done" })).status, 200);
    assert.equal((await call(boss, `/api/admin/feedback/${anon.id}`, { action: "reopen" })).status, 200);
    assert.equal((await call(boss, "/api/admin/feedback")).feedback.length, 1, "nur neue");
    assert.equal((await call(boss, `/api/admin/feedback/${anon.id}`, { action: "delete" })).status, 200);
    assert.equal((await call(boss, `/api/admin/feedback/${anon.id}`, { action: "done" })).status, 404);
    // Datenexport enthält das eigene Feedback; Konto löschen nimmt es mit
    assert.equal((await call(mia, "/api/me/delete", { confirm: "mia@example.com" })).status, 200);
    assert.equal((await call(boss, "/api/admin/feedback?status=all")).feedback.length, 0, "Feedback des gelöschten Kontos weg");
    ok("API: mit/ohne Konto, CSRF, nur Admins, Benachrichtigung, Antwort per Mail (nur Konten) = erledigt, löschen, Konto löschen nimmt Feedback mit");

    const errs = await call(boss, "/api/admin/errors");
    assert.equal(typeof errs.last24h, "number"); assert.ok(Array.isArray(errs.groups));
    assert.equal((await call(mia, "/api/admin/errors")).status, 401);
    ok("API: Fehlerliste nur für Admins");

    // ---------- Browser: Feedback aus der Kopfzeile, ohne Konto ----------
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(APP + "/discover");
    await page.click('header.site [data-feedback]');
    await page.waitForSelector("dialog.fb-dlg[open]");
    assert.ok(await page.$("#fbEmail"), "ohne Konto: E-Mail-Feld");
    await page.click('.fb-kind:has-text("Something broke")');
    await page.fill("#fbText", "Discover filters reset when I go back");
    await page.fill("#fbEmail", "visitor@example.com");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "feedback-dialog.png") });
    await page.click("#fbSend");
    await page.waitForSelector("dialog.fb-dlg", { state: "detached" });
    await page.waitForSelector('.toast:has-text("Thanks")');
    // Link mit #feedback öffnet direkt
    await page.goto(APP + "/blog#feedback");
    await page.waitForSelector("dialog.fb-dlg[open]");
    await page.keyboard.press("Escape");
    ok("Browser: Feedback aus der Kopfzeile, Art wählen, senden, Danke-Hinweis; #feedback öffnet direkt");

    // ---------- Admin: Reiter Feedback, Fehlerkarte ----------
    const actx = await browser.newContext();
    await actx.addCookies([{ name: "sid", value: boss.split("=")[1], url: APP }]);
    const ap = await actx.newPage();
    ap.on("pageerror", (e) => errors.push(e.message));
    await ap.goto(APP + "/admin");
    await ap.waitForSelector("#errorsText:not(:empty)");
    await ap.waitForSelector("#nFeedback:not([hidden])");
    assert.equal(await ap.textContent("#nFeedback"), "1");
    await ap.click('#tabs button[data-tab="feedback"]');
    await ap.waitForSelector('#feedback tr:has-text("Discover filters reset")');
    const row = '#feedback tr:has-text("Discover filters reset")';
    assert.match(await ap.textContent(row), /visitor@example\.com/);
    assert.match(await ap.textContent(row), /Something broke/);
    assert.match(await ap.textContent(row), /\/discover/);
    assert.equal(await ap.$(row + " .act-reply"), null, "ohne Konto keine Antwort per Mail");
    if (SHOTS) await ap.screenshot({ path: path.join(SHOTS, "feedback-admin.png"), fullPage: true });
    await ap.click(row + " .act-done");
    await ap.waitForSelector('#feedback td:has-text("No new feedback")');
    // Beta-Modus (Standard): Pro nicht in Übersicht und Kontoliste, Pro schenken nur im Verlauf
    await ap.click('#tabs button[data-tab="overview"]');
    await ap.waitForSelector("#metrics .metric");
    assert.ok(!/Pro accounts/.test(await ap.textContent("#metrics")), "keine Kennzahl Pro accounts");
    await ap.click('#tabs button[data-tab="users"]');
    await ap.waitForSelector('#users tr[data-user="jason@example.com"]');
    assert.ok(!/Make Pro|Free/.test(await ap.textContent("#users")), "keine Pro-Knöpfe in der Kontoliste");
    assert.deepEqual(await ap.$$eval("#userFilter option", os => os.map(o => o.value)).then(v => v.filter(x => x === "pro" || x === "free")), []);
    await ap.click('#users tr[data-user="jason@example.com"] .act-history');
    await ap.waitForSelector("#histMeta .act-plan");
    assert.equal(await ap.textContent("#histMeta .act-plan"), "Make Pro");
    await ap.click("#histMeta .act-plan");
    await ap.waitForSelector('#histMeta .act-plan:has-text("Make Free")');
    assert.equal(errors.length, 0, errors.join("\n"));
    ok("Admin: Zähler am Reiter, Liste mit Absender/Art/Seite, erledigt; Fehlerkarte; Beta ohne Pro in Übersicht/Kontoliste, Pro schenken im Verlauf");
  } finally {
    await browser.close();
    srv.kill();
  }
  console.log("Feedback: alles grün");
})().catch((e) => { console.error(e); process.exit(1); });
