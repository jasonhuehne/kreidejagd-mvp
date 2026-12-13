// Ankündigungs-Banner (lib/announcements.js): im Admin anlegen (Text, Link, Zeitraum, an/aus, Stil),
// Anzeige direkt unter der Navigation auf allen Seiten, wegklickbar, bleibt weg bis zur nächsten Ankündigung.
// Start: node test/ankuendigungen.js   (eigener Server, leerer Datenordner; SHOTS=1 für Screenshots)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { createAnnouncements, phase } = require("../lib/announcements");

const PORT = require("./port")();
const APP = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;
const ok = (m) => console.log("✓", m);
const H = { "x-requested-with": "app", "content-type": "application/json" };
const HOUR = 3600 * 1000;

const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: u.searchParams.get("token") }) }); };
async function login(email) {
  const { devLink } = await (await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
  return (await redeem(devLink)).headers.get("set-cookie").split(";")[0];
}
const call = (cookie, p, body, method = "POST") => fetch(APP + p, { method: body ? method : "GET", headers: { ...H, cookie }, body: body ? JSON.stringify(body) : undefined })
  .then(async r => ({ ...(await r.json().catch(() => ({}))), status: r.status }));
// Seite laden und warten, bis ui.js die Ankündigungen geholt (und ggf. gezeigt) hat
async function visit(page, url, reload = false) {
  const got = page.waitForResponse((r) => r.url().endsWith("/api/announcement"));
  if (reload) await page.reload(); else await page.goto(url);
  await got; await page.waitForTimeout(150);
}
const pub = async () => (await fetch(APP + "/api/announcement")).json();

(async () => {
  // ---------- Modul ----------
  const now = Date.now();
  assert.equal(phase({ on: false }, now), "off");
  assert.equal(phase({ on: true }, now), "live");
  assert.equal(phase({ on: true, startsAt: now + 1000 }, now), "scheduled");
  assert.equal(phase({ on: true, endsAt: now - 1 }, now), "ended");
  // Alte Einzel-Ankündigung (settings.announcement) wird mit gleicher ID übernommen
  let settings = { announcement: { on: true, text: "Old news", link: "/jams", linkText: "See", at: 123 } };
  const fakeStore = { getSettings: () => settings, updateSettings: (p) => { settings = { ...settings, ...p }; return settings; } };
  const m = createAnnouncements({ store: fakeStore });
  assert.equal(settings.announcement, null);
  assert.deepEqual(m.active().map(a => [a.id, a.text, a.link]), [["a123", "Old news", "/jams"]]);
  const admin = { email: "a@example.com" };
  assert.throws(() => m.create(admin, { text: "  " }), /text first/);
  assert.throws(() => m.create(admin, { text: "x", link: "javascript:alert(1)" }), /https:\/\/ or \//);
  assert.throws(() => m.create(admin, { text: "x", link: "//evil.example" }), /https:\/\/ or \//);
  assert.throws(() => m.create(admin, { text: "x", style: "rainbow" }), /style/);
  assert.throws(() => m.create(admin, { text: "x", startsAt: now + 2000, endsAt: now + 1000 }), /after the start/);
  const later = m.create(admin, { text: "Later", startsAt: now + HOUR });
  assert.equal(m.list().find(a => a.id === later.id).phase, "scheduled");
  assert.equal(m.active(now + 2 * HOUR)[0].id, later.id, "neueste (nach Start) zuerst");
  ok("Modul: Phasen off/scheduled/live/ended, Prüfungen (Text, Link, Stil, Zeitraum), Übernahme der alten Ankündigung");

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ann-test-"));
  const env = { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" };
  delete env.RESEND_API_KEY;
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const boss = await login("jason@example.com"); // erster Account = Admin (lokal)
    const dev = await login("dev@example.com");

    // ---------- API ----------
    assert.equal((await call(dev, "/api/admin/announcements")).status, 403, "nur Admins");
    assert.deepEqual((await pub()).banners, []);
    let r = await call(boss, "/api/admin/announcements", { text: "New: game jams!", link: "/jams", linkText: "See jams", style: "jam" });
    assert.equal(r.status, 201);
    const first = r.announcement;
    r = await call(boss, "/api/admin/announcements", { text: "Maintenance tonight", style: "warning", startsAt: Date.now() + HOUR, endsAt: Date.now() + 2 * HOUR });
    const sched = r.announcement;
    r = await call(boss, "/api/admin/announcements", { text: "Draft news", on: false });
    const off = r.announcement;
    r = await call(boss, "/api/admin/announcements", { text: "Already over", startsAt: Date.now() - 2 * HOUR, endsAt: Date.now() - HOUR });
    let p = await pub();
    assert.deepEqual(p.banners.map(b => b.id), [first.id], "nur aktive: nicht geplant, nicht aus, nicht vorbei");
    assert.equal(p.banner.id, first.id);
    assert.equal(p.banner.style, "jam");
    const list = (await call(boss, "/api/admin/announcements")).announcements;
    assert.deepEqual(Object.fromEntries(list.map(a => [a.text, a.phase])), { "New: game jams!": "live", "Maintenance tonight": "scheduled", "Draft news": "off", "Already over": "ended" });
    assert.equal((await call(boss, `/api/admin/announcements/${first.id}`, { text: "" }, "PUT")).status, 400);
    assert.equal((await call(boss, "/api/admin/announcements/an_nope", { on: true }, "PUT")).status, 404);
    // Korrektur behält die ID (Weggeklicktes bleibt weg)
    r = await call(boss, `/api/admin/announcements/${first.id}`, { text: "New: game jams are here!" }, "PUT");
    assert.equal(r.announcement.id, first.id); assert.equal(r.announcement.link, "/jams", "nicht gesendete Felder bleiben");
    const audit = (await call(boss, "/api/admin/audit?category=content")).audit.map(e => e.action);
    assert.ok(audit.includes("announce-create") && audit.includes("announce-edit"));
    ok("API: nur Admins, aktive Banner öffentlich, geplant/aus/vorbei unsichtbar, Bearbeiten behält ID, Audit-Log");

    // ---------- Browser: Banner direkt unter der Navigation, wegklicken ----------
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(APP + "/discover");
    await page.waitForSelector("#announce");
    assert.match(await page.textContent("#announce"), /New: game jams are here!/);
    assert.ok(await page.$("#announce.announce-jam .jam-dot"), "bunter Stil wie der Jam-Hinweis");
    assert.equal(await page.evaluate(() => document.querySelector("header.site").nextElementSibling.id), "announce", "direkt unter der Navigation");
    assert.equal(await page.getAttribute("#announce .announce-link", "href"), "/jams");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "ankuendigung.png") });
    await page.click('#announce button[aria-label="Close announcement"]');
    assert.equal(await page.$("#announce"), null);
    await visit(page, APP + "/blog");
    assert.equal(await page.$("#announce"), null, "weggeklickt bleibt weg, auch auf anderen Seiten");
    // Neue Ankündigung kommt wieder durch
    await call(boss, `/api/admin/announcements/${off.id}`, { on: true }, "PUT");
    await page.goto(APP + "/"); await page.waitForSelector("#announce");
    assert.match(await page.textContent("#announce"), /Draft news/);
    assert.ok(await page.$("#announce.announce-news"), "Standardstil grün");
    await page.click('#announce button[aria-label="Close announcement"]');
    await visit(page, null, true);
    assert.equal(await page.$("#announce"), null, "beide geschlossen");
    // Alter Speicherwert (eine ID als Text, PR 56) wird verstanden
    await page.evaluate((id) => localStorage.setItem("ui-banner-closed", id), off.id);
    await page.reload(); await page.waitForSelector("#announce");
    assert.match(await page.textContent("#announce"), /game jams/);
    ok("Browser: Banner unter der Navigation, Stil, wegklicken bleibt über Seiten, neue Ankündigung erscheint wieder");

    // ---------- Admin-Reiter ----------
    const actx = await browser.newContext();
    await actx.addCookies([{ name: "sid", value: boss.split("=")[1], url: APP }]);
    const ap = await actx.newPage();
    ap.on("pageerror", (e) => errors.push(e.message));
    await ap.goto(APP + "/admin#announcements");
    await ap.waitForSelector(`#annRows tr[data-ann="${sched.id}"]`);
    assert.equal(await ap.$("#announce"), null, "kein Banner im Admin");
    assert.match(await ap.textContent(`#annRows tr[data-ann="${sched.id}"]`), /Scheduled/);
    await ap.click("#annNew");
    await ap.fill("#annText", "Hello from the admin");
    await ap.fill("#annLink", "https://example.com/news");
    await ap.selectOption("#annStyle", "warning");
    assert.match(await ap.textContent("#annPreview"), /Hello from the admin.*Learn more →/);
    assert.ok(await ap.$("#annPreview .announce-warning"));
    await ap.click("#annSave");
    await ap.waitForSelector('#annRows tr:has-text("Hello from the admin")');
    assert.match(await ap.textContent('#annRows tr:has-text("Hello from the admin")'), /Live/);
    assert.equal((await pub()).banner.text, "Hello from the admin");
    if (SHOTS) await ap.screenshot({ path: path.join(SHOTS, "ankuendigung-admin.png"), fullPage: true });
    await ap.click('#annRows tr:has-text("Hello from the admin") button:has-text("Turn off")');
    await ap.waitForSelector('#annRows tr:has-text("Hello from the admin") button:has-text("Turn on")');
    assert.notEqual((await pub()).banner.text, "Hello from the admin");
    // Bearbeiten: Zeitraum setzen
    await ap.click(`#annRows tr[data-ann="${first.id}"] .act-edit`);
    assert.equal(await ap.inputValue("#annText"), "New: game jams are here!");
    assert.equal(await ap.inputValue("#annStyle"), "jam");
    assert.equal(errors.length, 0, errors.join("\n"));
    ok("Admin: Reiter Announcements mit Liste, Status, Vorschau, Anlegen, Aus-/Einschalten, Bearbeiten");
  } finally {
    await browser.close();
    srv.kill();
  }
  console.log("Ankündigungen: alles grün");
})().catch((e) => { console.error(e); process.exit(1); });
