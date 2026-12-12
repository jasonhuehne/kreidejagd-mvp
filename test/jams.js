// Game Jams (lib/jams.js): Jam im Admin anlegen, Teilnahme über festen Tag nur während des Jams,
// Jam-Seiten, Ankündigungsleiste, Blog-Entwurf, Abzeichen auf Spielkarten.
// Start: node test/jams.js   (eigener Server, leerer Datenordner; SHOTS=1 für Screenshots)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { normTag, phase } = require("../lib/jams");

const PORT = require("./port")();
const APP = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const FIXTURE = fs.readFileSync(path.join(__dirname, "fixtures", "example-game-artifact.html"));
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;
const ok = (m) => console.log("✓", m);
const H = { "x-requested-with": "app", "content-type": "application/json" };
const HOUR = 3600 * 1000, DAY = 24 * HOUR;

const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: u.searchParams.get("token") }) }); };
async function login(email) {
  const { devLink } = await (await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
  return (await redeem(devLink)).headers.get("set-cookie").split(";")[0];
}
const as = (cookie) => ({ ...H, cookie });
const call = (cookie, p, body, method = "POST") => fetch(APP + p, { method: body ? method : "GET", headers: as(cookie), body: body ? JSON.stringify(body) : undefined })
  .then(async r => ({ ...(await r.json().catch(() => ({}))), status: r.status }));

(async () => {
  // ---------- Modul ----------
  assert.equal(normTag("#Winter  Jam"), "winter jam");
  assert.throws(() => normTag("x"), /2 to 20/);
  assert.throws(() => normTag("bad!tag"), /letters/);
  const now = Date.now();
  assert.equal(phase({ startsAt: now + 1000, endsAt: now + 2000 }, now), "upcoming");
  assert.equal(phase({ startsAt: now - 1000, endsAt: now + 2000 }, now), "open");
  assert.equal(phase({ startsAt: now - 2000, endsAt: now - 1000 }, now), "ended");
  // Neues Spiel mit Tags (Veröffentlichen per KI): games.publish ruft tagsChanged({ tags: [] }, …)
  const { createJams } = require("../lib/jams");
  const fake = [{ id: "j_1", status: "published", tag: "springjam", title: "Spring", startsAt: now + DAY, endsAt: now + 2 * DAY }, { id: "j_2", status: "published", tag: "openjam", title: "Open", startsAt: now - DAY, endsAt: now + DAY }];
  const mj = createJams({ store: { allJams: () => fake, allGames: () => [] }, slugify: (x) => x });
  assert.throws(() => mj.tagsChanged({ tags: [] }, ["springjam"], "public"), /once the jam opens/);
  assert.deepEqual(Object.keys(mj.tagsChanged({ tags: [] }, ["party", "openjam"], "public").jamEntries), ["j_2"]);
  assert.throws(() => mj.tagsChanged({ tags: [] }, ["openjam"], "unlisted"), /Only public/);
  ok("Modul: Tag-Regeln wie bei Spiel-Tags, Phasen upcoming/open/ended, Jam-Tag beim Veröffentlichen");

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jams-test-"));
  const env = { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" };
  delete env.RESEND_API_KEY;
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const boss = await login("jason@example.com");
    const dev = await login("dev@example.com");
    const key = (await (await fetch(APP + "/api/key", { method: "POST", headers: as(dev) })).json()).apiKey;
    const upload = async (title) => (await fetch(`${APP}/api/games?title=${encodeURIComponent(title)}`, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: FIXTURE })).json();
    const g1 = await upload("Jam Star"), g2 = await upload("Secret Star");
    const patch = (g, body) => call(dev, `/api/games/${g.id}`, body, "PATCH");

    // ---------- 1. Admin legt Jams an ----------
    assert.equal((await call(dev, "/api/admin/jams")).status, 403);
    let r = await call(boss, "/api/admin/jams", { title: "Winter Jam", tag: "#WinterJam", startsAt: now - HOUR, endsAt: now + 2 * DAY, summary: "Make a cozy game.", body: "## Theme\n\nSnow." });
    assert.equal(r.status, 201); const open = r.jam;
    assert.equal(open.tag, "winterjam"); assert.equal(open.slug, "winter-jam"); assert.equal(open.status, "draft"); assert.equal(open.phase, "open");
    assert.equal((await call(boss, "/api/admin/jams", { title: "Bad", tag: "badjam", startsAt: now, endsAt: now - 1 })).status, 400);
    const soon = (await call(boss, "/api/admin/jams", { title: "Spring Jam", tag: "springjam", startsAt: now + 2 * DAY, endsAt: now + 4 * DAY, status: "published" })).jam;
    const old = (await call(boss, "/api/admin/jams", { title: "Autumn Jam", tag: "autumnjam", startsAt: now - 10 * DAY, endsAt: now - 8 * DAY, status: "published" })).jam;
    assert.equal(soon.phase, "upcoming"); assert.equal(old.phase, "ended");
    // Entwurf: Tag ist noch frei, Seite noch nicht da
    assert.equal((await fetch(APP + "/jams/winter-jam")).status, 404);
    assert.equal((await patch(g1, { tags: ["winterjam"] })).status, 200);
    assert.equal((await call(dev, `/api/games/${g1.id}`)).jams.length, 0, "Entwurf: keine Teilnahme");
    assert.equal((await patch(g1, { tags: [] })).status, 200);
    r = await call(boss, `/api/admin/jams/${open.id}`, { status: "published" }, "PUT");
    assert.equal(r.status, 200); assert.equal(r.jam.status, "published");
    // Gleicher Tag, überlappender Zeitraum: abgelehnt
    assert.equal((await call(boss, "/api/admin/jams", { title: "Clash", tag: "winterjam", startsAt: now, endsAt: now + DAY, status: "published" })).status, 409);
    ok("Admin: Jam anlegen (Titel, Tag, Zeitraum, Regeln), Entwurf/Veröffentlichen, Überschneidung mit gleichem Tag abgelehnt, nur Admins");

    // ---------- 2. Teilnahme über den Tag ----------
    r = await patch(g1, { tags: ["Cozy", "#WinterJam"] });
    assert.equal(r.status, 200, r.error); assert.deepEqual(r.tags, ["cozy", "winterjam"]);
    assert.deepEqual(r.jams.map(j => j.slug), ["winter-jam"]);
    r = await patch(g2, { tags: ["springjam"] });
    assert.equal(r.status, 400); assert.match(r.error, /once the jam opens/);
    r = await patch(g2, { tags: ["autumnjam"] });
    assert.equal(r.status, 400); assert.match(r.error, /ended/);
    assert.equal((await patch(g2, { visibility: "unlisted" })).status, 200);
    r = await patch(g2, { tags: ["winterjam"] });
    assert.equal(r.status, 400); assert.match(r.error, /Only public games/);
    let pub = await (await fetch(APP + "/api/jams/winter-jam")).json();
    assert.deepEqual(pub.games.map(g => g.title), ["Jam Star"]);
    assert.equal((await (await fetch(APP + "/api/jams")).json()).jams.map(j => j.phase).join(), "open,upcoming,ended");
    const disc = (await (await fetch(APP + "/api/discover")).json()).games.find(g => g.id === g1.id);
    assert.equal(disc.jams[0].tag, "winterjam");
    // Tag entfernen = raus; wieder hinzufügen geht, solange offen
    assert.equal((await patch(g1, { tags: ["cozy"] })).jams.length, 0);
    assert.equal((await (await fetch(APP + "/api/jams/winter-jam")).json()).games.length, 0);
    assert.equal((await patch(g1, { tags: ["cozy", "winterjam"] })).jams.length, 1);
    // Andere Felder ändern lässt die Teilnahme in Ruhe
    assert.equal((await patch(g1, { title: "Jam Star 2" })).jams.length, 1);
    ok("Teilnahme: Tag während des Jams = automatisch dabei; vorher/nachher und bei nicht öffentlichen Spielen abgelehnt; Tag weg = raus");

    // Nach dem Ende: bestehende Teilnahme bleibt, neuer Tag geht nicht mehr
    assert.equal((await call(boss, `/api/admin/jams/${open.id}`, { tag: "otherjam" }, "PUT")).status, 409, "Tag nach Start mit Teilnehmern nicht änderbar");
    r = await call(boss, `/api/admin/jams/${open.id}`, { endsAt: Date.now() - 1000, startsAt: now - 2 * HOUR }, "PUT");
    assert.equal(r.status, 200); assert.equal(r.jam.phase, "ended"); assert.equal(r.jam.entries, 1);
    assert.equal((await (await fetch(APP + "/api/announcement")).json()).jam, null, "nach dem Ende kein Menüpunkt mehr");
    assert.equal((await (await fetch(APP + "/api/jams/winter-jam")).json()).games.length, 1);
    assert.equal((await patch(g2, { visibility: "public" })).status, 200);
    assert.match((await patch(g2, { tags: ["winterjam"] })).error, /ended/);
    r = await call(boss, `/api/admin/jams/${open.id}`, { endsAt: now + 2 * DAY }, "PUT"); // für die Browser-Tests wieder offen
    assert.equal(r.jam.phase, "open");
    ok("Zeitraum im Admin steuerbar: nach dem Ende bleiben Teilnehmer, neue werden abgelehnt; Tag nach Start fest");

    // ---------- 3. Seiten, Blog, Ankündigung ----------
    let html = await (await fetch(APP + "/jams")).text();
    assert.ok(html.includes("Winter Jam") && html.includes("Spring Jam") && html.includes("Past jams"));
    html = await (await fetch(APP + "/jams/winter-jam")).text();
    assert.ok(html.includes("How to join") && html.includes("winterjam") && html.includes(">Theme</h"));
    assert.ok((await (await fetch(APP + "/jams/autumn-jam")).text()).includes("has ended"));
    r = await call(boss, `/api/admin/jams/${open.id}/post`, {});
    assert.equal(r.status, 201); assert.equal(r.post.status, "draft"); assert.match(r.post.body, /winterjam/); assert.match(r.post.body, /\/jams\/winter-jam/);
    await call(boss, `/api/admin/posts/${r.post.id}`, { status: "published" }, "PUT");
    assert.ok((await (await fetch(APP + "/jams/winter-jam")).text()).includes("Read the announcement"));
    let an = await (await fetch(APP + "/api/announcement")).json();
    assert.equal(an.banner, null, "kein automatischer Jam in der Leiste (steht im Menü)");
    assert.deepEqual([an.jam.slug, an.jam.title], ["winter-jam", "Winter Jam"]);
    assert.equal((await call(boss, "/api/admin/announcement", { on: true, text: "", link: "" }, "PUT")).status, 400);
    assert.equal((await call(boss, "/api/admin/announcement", { on: true, text: "Hi", link: "javascript:alert(1)" }, "PUT")).status, 400);
    r = await call(boss, "/api/admin/announcement", { on: true, text: "New: game jams!", link: "/jams", linkText: "See jams" }, "PUT");
    assert.equal(r.banner.text, "New: game jams!");
    const audit = (await call(boss, "/api/admin/audit?category=content")).audit.map(e => e.action);
    assert.ok(audit.includes("jam-publish") && audit.includes("announce-on"));
    ok("Seiten /jams und /jams/<slug>, Blog-Entwurf aus dem Jam, Ankündigungsleiste (eigene vor Jam), Audit-Log");

    // ---------- 4. Browser ----------
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(APP + "/discover");
    await page.waitForSelector("#announce");
    assert.match(await page.textContent("#announce"), /New: game jams!/);
    await page.click('#announce button[aria-label="Close announcement"]');
    await page.reload(); await page.waitForSelector(".gcard");
    assert.equal(await page.$("#announce"), null, "geschlossen bleibt geschlossen");
    // Laufender Jam: eigener, bunter Menüpunkt mit Namen statt festem Reiter "Jams"
    assert.equal(await page.isVisible("#jamNow"), true);
    assert.equal((await page.textContent("#jamNow")).trim(), "Winter Jam");
    assert.equal(await page.getAttribute("#jamNow", "href"), "/jams/winter-jam");
    assert.equal(await page.$('nav.top .links a.link[href="/jams"]:not(#jamNow)'), null, "kein dauerhafter Reiter Jams");
    assert.equal(await page.textContent(`a.gcard[href*="${g1.id}"] .gtag.jam`).catch(() => null) || await page.textContent(".gcard .gtag.jam"), "winterjam");
    await page.goto(APP + "/jams/winter-jam");
    await page.waitForSelector("#jamEntries .gcard");
    assert.match(await page.textContent("#jamCount"), /\(1\)/);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "jam-seite.png"), fullPage: true });
    // Admin-Reiter
    const actx = await browser.newContext();
    await actx.addCookies([{ name: "sid", value: boss.split("=")[1], url: APP }]);
    const ap = await actx.newPage();
    ap.on("pageerror", (e) => errors.push(e.message));
    await ap.goto(APP + "/admin#jams");
    await ap.waitForSelector('#jamRows tr[data-jam="winter-jam"]');
    await ap.click('#jamRows tr[data-jam="winter-jam"] .act-edit');
    assert.equal(await ap.inputValue("#jamTag"), "winterjam");
    assert.ok(await ap.inputValue("#jamStart"));
    // Dashboard: Hinweis auf offenen Jam unter den Tags
    const dctx = await browser.newContext();
    await dctx.addCookies([{ name: "sid", value: dev.split("=")[1], url: APP }]);
    const dp = await dctx.newPage();
    dp.on("pageerror", (e) => errors.push(e.message));
    await dp.goto(`${APP}/games/${g2.id}/edit`);
    await dp.waitForSelector(".qe-jam a");
    await dp.click('.qe-jam button:has-text("Add “winterjam”")');
    assert.ok((await dp.textContent(".tagedit")).includes("winterjam"));
    assert.equal(errors.length, 0, errors.join("\n"));
    ok("Browser: Leiste schließbar, Jam-Abzeichen auf Discover, Jam-Seite mit Einträgen, Admin-Reiter Jams, Edit-Seite mit Jam-Hinweis");
  } finally {
    await browser.close();
    srv.kill();
  }
  console.log("Game Jams: alles grün");
})().catch((e) => { console.error(e); process.exit(1); });
