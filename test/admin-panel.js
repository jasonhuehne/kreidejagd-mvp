// Test fürs Admin-Panel: Audit-Log (Kategorien, Filter, Sortierung, CSV, Verlauf je Account/Spiel),
// Mail an einzelne Nutzer, Newsletter mit Zustimmung und Abmeldelink, Service-Hinweise, Blog.
// Start: node test/admin-panel.js   (eigener Server, leerer Datenordner; SHOTS=1 für Screenshots)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const PORT = require("./port")();
const APP = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const FIXTURE = fs.readFileSync(path.join(__dirname, "fixtures", "example-game-artifact.html"));
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;
const ok = (m) => console.log("✓", m);
const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });
const H = { "x-requested-with": "app", "content-type": "application/json" };

const redeem = (link) => { const u = new URL(link); return fetch(u.origin + "/auth/verify", { method: "POST", headers: H, body: JSON.stringify({ token: u.searchParams.get("token") }) }); };
async function login(email) {
  const { devLink } = await (await fetch(APP + "/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
  const c = (await redeem(devLink)).headers.get("set-cookie");
  return c.split(";")[0];
}
const as = (cookie) => ({ ...H, cookie });
const adm = (cookie, p, body, method = "POST") => fetch(APP + "/api/admin/" + p, { method: body ? method : "GET", headers: as(cookie), body: body ? JSON.stringify(body) : undefined })
  .then(async r => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const wait = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-panel-test-"));
  const env = { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" };
  delete env.RESEND_API_KEY;
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  srv.stdout.on("data", (d) => { out += d; });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const boss = await login("jason@example.com");
    const dev = await login("dev@example.com");
    const anna = await login("anna@example.com");
    const users = (await adm(boss, "users")).users;
    const devId = users.find(u => u.email === "dev@example.com").id, annaId = users.find(u => u.email === "anna@example.com").id;

    // ---------- 1. Audit-Log ----------
    const key = (await (await fetch(APP + "/api/key", { method: "POST", headers: as(dev) })).json()).apiKey;
    const game = await (await fetch(`${APP}/api/games?visibility=public&title=Star%20Hunt`, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: FIXTURE })).json();
    assert.equal((await fetch(`${APP}/api/games/${game.id}`, { method: "PUT", headers: { authorization: "Bearer " + key, "content-type": "text/html" }, body: FIXTURE })).status, 200);
    assert.equal((await fetch(`${APP}/api/games/${game.id}`, { method: "PATCH", headers: as(dev), body: JSON.stringify({ title: "Star Hunt 2", visibility: "unlisted" }) })).status, 200);
    assert.equal((await adm(boss, `users/${devId}`, { action: "plan", plan: "pro" })).status, 200);

    let a = await adm(boss, "audit?category=accounts");
    assert.equal(a.audit.filter(e => e.action === "account-create").length, 3);
    assert.ok(a.audit.some(e => e.action === "login") && a.audit.some(e => e.action === "api-key"));
    a = await adm(boss, "audit?category=games&sort=asc");
    assert.deepEqual(a.audit.map(e => e.action), ["game-upload", "game-update", "game-title", "game-visibility"]);
    assert.ok(a.audit.every(e => e.gameId === game.id && e.userId === devId));
    a = await adm(boss, "audit?category=billing");
    assert.equal(a.audit.length, 1); assert.equal(a.audit[0].action, "user-plan");
    a = await adm(boss, "audit?q=anna@example.com");
    assert.ok(a.total >= 2 && a.audit.every(e => JSON.stringify(e).includes("anna@example.com")));
    a = await adm(boss, `audit?from=${Date.now() + 60000}`);
    assert.equal(a.total, 0);
    const desc = (await adm(boss, "audit")).audit;
    assert.ok(desc[0].at >= desc[desc.length - 1].at);
    const csv = await (await fetch(APP + "/api/admin/audit.csv?category=games", { headers: as(boss) })).text();
    assert.match(csv.split("\n")[0], /^time,category,actor,action,target,detail$/);
    assert.equal(csv.trim().split("\n").length, 5);
    assert.equal((await fetch(APP + "/api/admin/audit.csv", { headers: as(anna) })).status, 403);
    ok("Audit-Log: Accounts, Uploads, Änderungen, Planwechsel; filterbar nach Kategorie, Text, Zeit; sortierbar; CSV nur für Admins");

    const hu = await adm(boss, `users/${devId}/history`);
    assert.equal(hu.games.length, 1);
    assert.ok(hu.audit.some(e => e.action === "game-upload") && hu.audit.some(e => e.action === "user-plan") && hu.audit.some(e => e.action === "account-create"));
    const hg = await adm(boss, `games/${game.id}/history`);
    assert.equal(hg.game.title, "Star Hunt 2");
    assert.ok(hg.audit.length >= 4);
    ok("Verlauf je Account (Spiele, Einträge, Mails) und je Spiel");

    // ---------- 2. Newsletter-Zustimmung ----------
    assert.equal((await (await fetch(APP + "/api/me", { headers: as(anna) })).json()).newsletter, false);
    assert.equal((await fetch(APP + "/api/me/email", { method: "PUT", headers: as(anna), body: JSON.stringify({ newsletter: true }) })).status, 200);
    let camps = await adm(boss, "campaigns");
    assert.equal(camps.audience.newsletter.all, 1);
    assert.equal(camps.audience.notice.all, 3);
    assert.equal(camps.audience.notice.pro, 1);
    ok("Newsletter nur mit Zustimmung (1 von 3), Service-Hinweise an alle, Gruppen nach Plan");

    // ---------- 3. Mail an eine Person ----------
    const dm = await adm(boss, `users/${devId}/mail`, { subject: "About your game", body: "Hi! **Nice** game. [Docs](/developers)" });
    assert.equal(dm.mail.status, "logged");
    assert.equal((await adm(boss, `users/${devId}/mail`, { subject: "", body: "x" })).status, 400);
    assert.ok((await adm(boss, `users/${devId}/history`)).mails.some(m => m.subject === "About your game"));
    assert.ok((await adm(boss, "audit?category=mail")).audit.some(e => e.action === "mail-direct" && e.userId === devId));
    const pv = await adm(boss, "mail/preview", { kind: "direct", subject: "x", body: "Hi [x](javascript:alert(1)) <script>bad()</script>" });
    assert.ok(!pv.html.includes("<script>bad") && !pv.html.includes('href="javascript'));
    ok("Mail an eine Person: verschickt/protokolliert, im Verlauf, sichere Vorschau");

    // ---------- 4. Rundmail: Newsletter mit Abmeldelink ----------
    const c = (await adm(boss, "campaigns", { kind: "newsletter", segment: "all", subject: "December update", body: "# What's new\n\n- Blog\n- Newsletter" })).campaign;
    assert.equal(c.status, "draft");
    assert.equal((await adm(boss, `campaigns/${c.id}/test`, {})).to, "jason@example.com");
    const sent = await adm(boss, `campaigns/${c.id}/send`, {});
    assert.equal(sent.campaign.recipients, 1);
    await wait(300);
    camps = await adm(boss, "campaigns");
    assert.equal(camps.campaigns.find(x => x.id === c.id).status, "sent");
    assert.equal((await adm(boss, `campaigns/${c.id}/send`, {})).status, 409);
    const nl = (await adm(boss, "mails?kind=newsletter")).mails;
    assert.deepEqual(nl.map(m => m.to), ["anna@example.com"]);
    const unsub = out.match(/abmelden: <([^>]+)>/)[1];
    assert.ok(unsub.includes(annaId));
    assert.equal((await fetch(unsub.replace(/t=[^&]+/, "t=wrong"), { method: "POST" })).status, 400);
    assert.match(await (await fetch(unsub)).text(), /Unsubscribe from updates/);
    assert.equal((await fetch(unsub, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" })).status, 200);
    assert.equal((await (await fetch(APP + "/api/me", { headers: as(anna) })).json()).newsletter, false);
    assert.equal((await adm(boss, "campaigns")).audience.newsletter.all, 0);
    ok("Newsletter: Entwurf, Test an mich, Versand nur an Zustimmende, Ein-Klick-Abmeldung, falscher Link abgewiesen");

    const n = (await adm(boss, "campaigns", { kind: "notice", segment: "all", subject: "Maintenance on Sunday", body: "Short downtime." })).campaign;
    assert.equal((await adm(boss, `campaigns/${n.id}/send`, {})).campaign.recipients, 3);
    ok("Service-Hinweis geht an alle 3 Accounts");

    // ---------- 5. Blog ----------
    let post = (await adm(boss, "posts", { title: "Hello, world!", body: "First post.\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))" })).post;
    assert.equal(post.slug, "hello-world");
    assert.equal((await fetch(APP + "/blog/hello-world")).status, 404);
    post = (await adm(boss, `posts/${post.id}`, { status: "published" }, "PUT")).post;
    const page = await (await fetch(APP + "/blog/hello-world")).text();
    assert.match(page, /<h1>Hello, world!<\/h1>/);
    assert.ok(!page.includes("<script>alert") && !page.includes('href="javascript'));
    assert.match(page, /og:title/);
    assert.match(await (await fetch(APP + "/blog")).text(), /Hello, world!/);
    assert.match(await (await fetch(APP + "/blog/rss.xml")).text(), /<item><title>Hello, world!<\/title>/);
    assert.equal((await adm(boss, "posts", { title: "Hello world" })).post.slug, "hello-world-2");
    const fromPost = (await adm(boss, `posts/${post.id}/newsletter`, {})).campaign;
    assert.ok(fromPost.body.includes("/blog/hello-world") && fromPost.status === "draft");
    assert.match(await (await fetch(APP + "/")).text(), /href="\/blog"/);
    ok("Blog: Entwurf unsichtbar, veröffentlicht mit Vorschau-Daten, sicher gerendert, Liste, RSS, eindeutige Adressen, als Newsletter übernehmen, im Header");

    // Tags, Cover-Upload, .md-Import, SEO (Jason 2026-12-14)
    const PNG = fs.readFileSync(path.join(ROOT, "public", "img", "blog", "cover.png"));
    const up = (body, type) => fetch(APP + "/api/admin/blog/media", { method: "POST", headers: { ...as(boss), "content-type": type }, body }).then(async r => ({ status: r.status, ...(await r.json()) }));
    const media = await up(PNG, "image/png");
    assert.equal(media.status, 201); assert.match(media.url, /^\/blog-media\/[a-f0-9]{16}\.png$/);
    assert.equal((await up(Buffer.from("<svg onload=alert(1)></svg>"), "image/svg+xml")).status, 400);
    assert.equal((await fetch(APP + "/api/admin/blog/media", { method: "POST", headers: { ...as(dev), "content-type": "image/png" }, body: PNG })).status, 403);
    const mr = await fetch(APP + media.url);
    assert.equal(mr.status, 200); assert.equal(mr.headers.get("content-type"), "image/png"); assert.match(mr.headers.get("cache-control"), /immutable/);
    assert.equal((await fetch(APP + "/blog-media/../lobbly.db")).status, 404);
    const imp = (await adm(boss, "posts/import", { markdown: "---\ntitle: \"Party games: a guide\"\nslug: party-guide\ndescription: How to make a party game.\ntags: [Party Games, Quiz]\ncover: cover.png\ncover_alt: A TV and phones\nseo_title: Party game guide\n---\n\n## Intro\n\n![Phones](phones.png)\n\nText." })).fields;
    assert.deepEqual(imp.tags, ["party-games", "quiz"]);
    assert.equal(imp.title, "Party games: a guide"); assert.equal(imp.slug, "party-guide"); assert.equal(imp.excerpt, "How to make a party game.");
    assert.equal(imp.cover, "cover.png"); assert.equal(imp.coverAlt, "A TV and phones"); assert.equal(imp.seoTitle, "Party game guide");
    assert.ok(imp.body.startsWith("## Intro"));
    const h1 = (await adm(boss, "posts/import", { markdown: "# Just a heading\n\nBody" })).fields;
    assert.equal(h1.title, "Just a heading"); assert.equal(h1.body, "Body\n");
    let tp = (await adm(boss, "posts", { ...imp, cover: media.url, tags: "Party Games, quiz, party games", status: "published", body: imp.body + "\n\n[Make a game](/make)" })).post;
    assert.deepEqual(tp.tags, ["party-games", "quiz"]);
    await adm(boss, `posts/${post.id}`, { tags: "quiz" }, "PUT");
    const tpage = await (await fetch(APP + "/blog/party-guide")).text();
    assert.match(tpage, /<title>Party game guide – /); assert.match(tpage, /property="og:title" content="Party games: a guide"/);
    assert.match(tpage, /name="twitter:card" content="summary_large_image"/); assert.match(tpage, new RegExp(`property="og:image" content="http[^"]+${media.url}"`));
    assert.match(tpage, /property="og:image:alt" content="A TV and phones"/); assert.match(tpage, /property="article:tag" content="party games"/);
    assert.match(tpage, /"keywords":"party games, quiz"/); assert.match(tpage, /"@type":"BreadcrumbList"/); assert.match(tpage, /min read/);
    assert.match(tpage, /class="cover" src="\/blog-media\/[a-f0-9]+\.png" alt="A TV and phones"/); assert.match(tpage, /href="\/blog\/tag\/quiz"/);
    assert.match(tpage, /Keep reading[\s\S]*Hello, world!/);
    const tagPage = await fetch(APP + "/blog/tag/quiz");
    assert.equal(tagPage.status, 200);
    const tagHtml = await tagPage.text();
    assert.ok(tagHtml.includes("Party games: a guide") && tagHtml.includes("Hello, world!") && !tagHtml.includes('content="noindex"'));
    assert.match(await (await fetch(APP + "/blog/tag/party-games")).text(), /name="robots" content="noindex"/);
    assert.equal((await fetch(APP + "/blog/tag/nothing-here")).status, 404);
    const sm = await (await fetch(APP + "/sitemap.xml")).text();
    assert.ok(sm.includes("/blog/tag/quiz</loc>") && !sm.includes("/blog/tag/party-games</loc>"));
    assert.match(await (await fetch(APP + "/blog/rss.xml")).text(), /<category>quiz<\/category>/);
    assert.match(await (await fetch(APP + "/blog")).text(), /href="\/blog\/tag\/party-games"/);
    // Langer Artikel (über 64 KB) wird gespeichert
    const long = await adm(boss, "posts", { title: "Long one", body: "word ".repeat(16000) });
    assert.equal(long.status, 201); assert.equal(long.post.body.length, 80000);
    ok("Blog: Tags, Tag-Seiten (noindex bei einem Artikel), Bilder-Upload nur Raster, .md-Import, SEO-Titel, Cover mit Alt-Text, Open Graph/Twitter, JSON-LD, Sitemap, RSS, verwandte Artikel, lange Artikel");

    // ---------- 6. Oberfläche ----------
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    await ctx.addCookies([{ name: "sid", value: boss.split("=")[1], url: APP }]);
    const pg = await ctx.newPage();
    pg.on("pageerror", (e) => errors.push(e.message));
    await pg.goto(APP + "/admin#audit");
    await pg.waitForSelector("#audit tr td");
    await pg.click('#auditCats .chip[data-cat="games"]');
    await pg.waitForFunction(() => document.querySelectorAll("#audit tr").length === 4);
    await shot(pg, "admin-1-audit.png");
    await pg.click('#auditCats .chip[data-cat=""]');
    ok("Audit-Tab: Kategorie-Filter");

    await pg.click('#tabs button[data-tab="users"]');
    await pg.waitForSelector('#users tr[data-user="dev@example.com"]');
    await pg.click('table[data-sortable="users"] th[data-sort="email"]');
    await pg.waitForFunction(() => document.querySelector("#users tr").dataset.user === "jason@example.com");
    await pg.click('table[data-sortable="users"] th[data-sort="email"]');
    await pg.waitForFunction(() => document.querySelector("#users tr").dataset.user === "anna@example.com");
    ok("Accounts nach Spalte sortierbar");
    await pg.click('#users tr[data-user="dev@example.com"] .act-history');
    await pg.waitForSelector("#historyDlg[open] #histBody table");
    assert.match(await pg.textContent("#histBody"), /Star Hunt 2/);
    await shot(pg, "admin-2-verlauf.png");
    await pg.click("#historyDlg [data-close]");
    await pg.click('#users tr[data-user="dev@example.com"] .act-mail');
    await pg.fill("#dmSubject", "Hello from the UI");
    await pg.fill("#dmBody", "Thanks for your **game**!");
    await pg.click("#dmPreview");
    await pg.waitForFunction(() => document.getElementById("dmPrev").srcdoc.includes("<strong>game</strong>"));
    await pg.click("#dmSend");
    await pg.waitForSelector(".toast >> text=dev@example.com");
    ok("Verlauf-Dialog und Mail-Dialog im Browser");

    await pg.click('#tabs button[data-tab="mail"]');
    await pg.waitForSelector("#campaigns tr[data-camp]");
    await pg.fill("#campSubject", "January news");
    await pg.fill("#campBody", "# Happy new year\n\nWe shipped **lots** of things.");
    await pg.waitForFunction(() => document.getElementById("campPreview").srcdoc.includes("Happy new year"));
    await pg.waitForTimeout(400);
    await shot(pg, "admin-3-mail.png");
    await pg.click("#campSave");
    await pg.waitForFunction(() => [...document.querySelectorAll("#campaigns td")].some(td => td.textContent === "January news"));
    ok("Mail-Tab: Entwurf mit Live-Vorschau gespeichert");

    await pg.click('#tabs button[data-tab="blog"]');
    await pg.click("#postNew");
    await pg.fill("#postTitle", "How to make a game with AI");
    await pg.fill("#postBody", "## Step one\n\nAsk your AI for a game.\n\n> Tip: keep it small.");
    await pg.waitForFunction(() => document.getElementById("postPreview").innerHTML.includes("Step one"));
    await shot(pg, "admin-4-blog.png");
    await pg.click("#postPublish");
    await pg.waitForSelector('#posts tr[data-post="how-to-make-a-game-with-ai"]');
    assert.equal((await fetch(APP + "/blog/how-to-make-a-game-with-ai")).status, 200);
    ok("Blog-Tab: Artikel schreiben, Vorschau, veröffentlichen");

    // .md mit Bildern importieren: Bilder werden hochgeladen, Verweise umgestellt, nicht verwendetes Bild wird Cover
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blog-import-"));
    fs.writeFileSync(path.join(tmp, "guide.md"), "---\ntitle: Imported guide\ntags: ai, tips\n---\n\n## One\n\n![A shot](img/shot.png)\n");
    fs.copyFileSync(path.join(ROOT, "public", "img", "blog", "cover.png"), path.join(tmp, "shot.png"));
    fs.copyFileSync(path.join(ROOT, "screenshots", fs.readdirSync(path.join(ROOT, "screenshots")).find(f => f.endsWith(".png"))), path.join(tmp, "my-cover.png"));
    await pg.setInputFiles("#postImport", [path.join(tmp, "guide.md"), path.join(tmp, "shot.png"), path.join(tmp, "my-cover.png")]);
    await pg.waitForFunction(() => document.getElementById("postTitle").value === "Imported guide");
    assert.equal(await pg.inputValue("#postTags"), "ai, tips");
    assert.match(await pg.inputValue("#postBody"), /!\[A shot\]\(\/blog-media\/[a-f0-9]{16}\.png\)/);
    assert.match(await pg.inputValue("#postCover"), /^\/blog-media\/[a-f0-9]{16}\.png$/);
    assert.equal(await pg.inputValue("#postCoverAlt"), "my cover");
    await pg.waitForFunction(() => document.getElementById("postSeoChecks").children.length > 5);
    await shot(pg, "admin-7-blog-import.png");
    await pg.click("#postSave");
    await pg.waitForSelector('#posts tr[data-post="imported-guide"]');
    ok("Blog-Tab: .md mit Bildern importieren, Cover und Bilder hochgeladen, SEO-Hinweise, als Entwurf gespeichert");

    const pub = await ctx.newPage();
    pub.on("pageerror", (e) => errors.push(e.message));
    await pub.goto(APP + "/blog/how-to-make-a-game-with-ai");
    await shot(pub, "admin-5-blog-artikel.png");
    await pub.goto(APP + "/blog");
    await shot(pub, "admin-6-blog-liste.png");

    // Dashboard: Newsletter-Schalter
    const actx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    await actx.addCookies([{ name: "sid", value: anna.split("=")[1], url: APP }]);
    const dash = await actx.newPage();
    dash.on("pageerror", (e) => errors.push(e.message));
    await dash.goto(APP + "/account#email");
    await dash.waitForSelector("#newsletter");
    await dash.waitForTimeout(300);
    assert.equal(await dash.isChecked("#newsletter"), false);
    await dash.check("#newsletter");
    await dash.waitForSelector(".toast");
    assert.equal((await (await fetch(APP + "/api/me", { headers: as(anna) })).json()).newsletter, true);
    ok("Dashboard: Newsletter einschalten");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e.message, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})();
