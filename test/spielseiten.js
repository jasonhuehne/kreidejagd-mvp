// Spielseiten: eigene Seite pro Spiel (Titelbild, Beschreibung, Likes, Kommentare), öffentliche Profile,
// Moderation durch Ersteller und Admin, Melden, Jugendschutz-Regeln, Discover verlinkt auf die Seiten.
// Start: node test/spielseiten.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { createStore } = require("../lib/store");
const { createCommunity } = require("../lib/community");
const { COMMUNITY } = require("../lib/limits");

const ok = (m) => console.log("✓", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// kleinstes gültiges PNG (1×1)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

(async () => {
  let srv, browser;
  const errors = [];
  try {
    // ---------- lib/community.js direkt: Wartezeit für neue Accounts, Benutzernamen ----------
    {
      const store = createStore(fs.mkdtempSync(path.join(os.tmpdir(), "cm-")));
      let t = 1_000_000_000;
      const c = createCommunity({ store, now: () => t, siteName: "Hostjam" });
      const owner = store.createUser({ id: "o", email: "o@x", createdAt: t, handle: "owner" });
      const kid = store.createUser({ id: "k", email: "k@x", createdAt: t });
      store.putGame({ id: "g1", ownerId: "o", title: "G", visibility: "public", createdAt: t, updatedAt: t });
      const game = store.gameById("g1");
      assert.throws(() => c.addComment(kid, game, { text: "hi" }), /username/);
      assert.throws(() => c.updateProfile(kid, { handle: "ab" }), /3 to 20/);
      assert.throws(() => c.updateProfile(kid, { handle: "admin" }), /reserved/);
      assert.throws(() => c.updateProfile(kid, { handle: "hostjam_fan" }), /reserved/);
      assert.throws(() => c.updateProfile(kid, { handle: "Wichser99" }), /isn't allowed/);
      assert.throws(() => c.updateProfile(kid, { handle: "OWNER" }), /taken/);
      assert.throws(() => c.updateProfile(kid, { handle: "mia.fox" }), /letters, numbers/);
      assert.throws(() => c.updateProfile(kid, { handle: "mia", bio: "see www.evil.com" }), /Links/);
      c.updateProfile(kid, { handle: "Mia_Fox", bio: "I like puzzles" });
      assert.equal(store.userByHandle("mia_fox").id, "k");
      if (COMMUNITY.newAccountWaitMs > 0) {
        assert.throws(() => c.addComment(store.userById("k"), game, { text: "hi" }), /short wait/);
        t += COMMUNITY.newAccountWaitMs + 1;
      }
      assert.ok(c.addComment(store.userById("k"), game, { text: "hi" }).id);
      assert.equal(c.publicUser(store.userById("k")).email, undefined, "Profil ohne E-Mail");
      ok("Profil: Benutzername geprüft (Länge, Zeichen, reserviert, Wortfilter, eindeutig), Bio ohne Links, neue Accounts warten kurz");
    }

    // ---------- Server ----------
    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", COMMENT_WAIT_MIN: "0" }, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
    const B = `http://localhost:${port}`;
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const call = async (H, method, p, body) => {
      const r = await fetch(B + p, { method, headers: { ...H, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    const admin = await login("boss@example.com");          // erster Account = Admin (lokal)
    const creator = await login("creator@example.com");
    const fan = await login("fan@example.com");
    const kid = await login("kid@example.com");
    const reader = await login("reader@example.com");
    const anon = { "x-requested-with": "app" };

    const html = `<!doctype html><html><head><title>Star Hunt</title><meta name="description" content="Catch stars."></head>
      <body style="background:#123;color:#fff"><h1>STAR HUNT</h1><p>Press start</p><script>Multiplayer.join().then(r => window.room = r);</script></body></html>`;
    let r = await fetch(B + "/api/games?visibility=public", { method: "POST", headers: { ...creator, "content-type": "text/html" }, body: html });
    const game = await r.json();
    assert.equal(r.status, 201);
    assert.equal(game.page, `${B}/games/${game.id}`);
    assert.equal(game.description, "Catch stars.");

    // Beschreibung von Hand, mit Wortfilter und ohne Links; bleibt bei neuer Version
    r = await call(creator, "PATCH", `/api/games/${game.id}`, { description: "Visit https://evil.example" });
    assert.equal(r.status, 400); assert.match(r.body.error, /Links/);
    r = await call(creator, "PATCH", `/api/games/${game.id}`, { description: "Du Hurensohn" });
    assert.equal(r.status, 400);
    r = await call(creator, "PATCH", `/api/games/${game.id}`, { description: "Catch falling stars with friends.\nFirst to 10 wins!" });
    assert.equal(r.status, 200); assert.equal(r.body.description, "Catch falling stars with friends.\nFirst to 10 wins!");
    await fetch(`${B}/api/games/${game.id}`, { method: "PUT", headers: { ...creator, "content-type": "text/html" }, body: html.replace("Press start", "Press START") });
    r = await call(anon, "GET", `/api/page/game/${game.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.description, "Catch falling stars with friends.\nFirst to 10 wins!", "eigene Beschreibung bleibt bei Update");
    assert.equal(r.body.type, "multiplayer"); assert.ok(r.body.typeReason);
    assert.equal(r.body.by, null, "noch kein Benutzername");
    assert.ok(!JSON.stringify(r.body).includes("creator@example.com"), "keine E-Mail auf der Spielseite");
    ok("Beschreibung: von Hand setzbar, Links und Beleidigungen abgelehnt, bleibt bei neuen Versionen; Seite zeigt keine E-Mail");

    // Titelbild: eigenes Bild (nur PNG/JPEG/WebP), zurück zum Muster, automatischer Screenshot
    r = await fetch(`${B}/api/games/${game.id}/cover`, { method: "PUT", headers: { ...creator, "content-type": "image/svg+xml" }, body: "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>" });
    assert.equal(r.status, 400, "SVG abgelehnt");
    r = await fetch(`${B}/api/games/${game.id}/cover`, { method: "PUT", headers: { ...creator, "content-type": "image/png" }, body: Buffer.alloc(COMMUNITY.coverMaxBytes + 10, 1) });
    assert.equal(r.status, 413);
    r = await fetch(`${B}/api/games/${game.id}/cover`, { method: "PUT", headers: { ...creator, "content-type": "image/png" }, body: PNG });
    let v = await r.json();
    assert.equal(r.status, 200); assert.equal(v.coverSource, "upload"); assert.match(v.cover, /^\/covers\/[a-z0-9]+\/upload-[a-z0-9]+\.png$/);
    r = await fetch(B + v.cover);
    assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "image/png"); assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    r = await fetch(`${B}/api/games/${game.id}/cover`, { method: "PUT", headers: { ...fan, "content-type": "image/png" }, body: PNG });
    assert.equal(r.status, 404, "fremdes Spiel: kein Titelbild ändern");
    const views0 = (await call(creator, "GET", `/api/games/${game.id}`)).body.views;
    r = await call(creator, "POST", `/api/games/${game.id}/cover/capture`);
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.coverSource, "auto"); assert.match(r.body.cover, /auto-.*\.jpg$/);
    assert.equal((await fetch(B + r.body.cover)).headers.get("content-type"), "image/jpeg");
    assert.equal((await call(creator, "GET", `/api/games/${game.id}`)).body.views, views0, "Screenshot zählt nicht als Spielaufruf");
    r = await call(creator, "DELETE", `/api/games/${game.id}/cover`);
    assert.equal(r.body.cover, null);
    // neue Version ohne eigenes Bild: Screenshot kommt von selbst
    await fetch(`${B}/api/games/${game.id}`, { method: "PUT", headers: { ...creator, "content-type": "text/html" }, body: html.replace("Press START", "Tap to start") });
    for (let i = 0; i < 40 && !(await call(creator, "GET", `/api/games/${game.id}`)).body.cover; i++) await sleep(250);
    assert.equal((await call(creator, "GET", `/api/games/${game.id}`)).body.coverSource, "auto");
    ok("Titelbild: eigenes PNG/JPEG/WebP bis 1 MB (kein SVG), Screenshot vom Startbildschirm auf Knopfdruck und nach neuer Version, zurück zum Muster");

    // Likes: nur mit Account, einer pro Account
    r = await call(anon, "POST", `/api/page/game/${game.id}/like`, { on: true });
    assert.equal(r.status, 401);
    r = await call(fan, "POST", `/api/page/game/${game.id}/like`, { on: true });
    assert.deepEqual(r.body, { likes: 1, liked: true });
    r = await call(fan, "POST", `/api/page/game/${game.id}/like`, { on: true });
    assert.equal(r.body.likes, 1, "doppelt liken zählt nicht doppelt");
    r = await call(admin, "POST", `/api/page/game/${game.id}/like`, { on: true });
    assert.equal(r.body.likes, 2);
    r = await call(admin, "POST", `/api/page/game/${game.id}/like`, { on: false });
    assert.equal(r.body.likes, 1);
    ok("Likes: nur angemeldet, einer pro Account, zurücknehmen geht");

    // Kommentare: Account + Benutzername nötig, Filter, keine Links, Antworten eine Ebene
    r = await call(anon, "POST", `/api/page/game/${game.id}/comments`, { text: "hi" });
    assert.equal(r.status, 401);
    r = await call(fan, "POST", `/api/page/game/${game.id}/comments`, { text: "hi" });
    assert.equal(r.status, 409); assert.match(r.body.error, /username/);
    assert.equal((await call(fan, "PUT", "/api/profile", { handle: "pixel_fan", bio: "Puzzle games!" })).status, 200);
    assert.equal((await call(creator, "PUT", "/api/profile", { handle: "pixel_fan" })).status, 409);
    assert.equal((await call(creator, "PUT", "/api/profile", { handle: "star_maker" })).status, 200);
    assert.equal((await call(admin, "PUT", "/api/profile", { handle: "boss" })).status, 200);
    r = await call(fan, "POST", `/api/page/game/${game.id}/comments`, { text: "you are a f.u.c.k.e.r" });
    assert.equal(r.status, 400); assert.match(r.body.error, /friendly/);
    r = await call(fan, "POST", `/api/page/game/${game.id}/comments`, { text: "add me on discord.gg/abc" });
    assert.equal(r.status, 400); assert.match(r.body.error, /Links/);
    r = await call(fan, "POST", `/api/page/game/${game.id}/comments`, { text: "x".repeat(COMMUNITY.commentMaxChars + 1) });
    assert.equal(r.status, 400);
    r = await call(fan, "POST", `/api/page/game/${game.id}/comments`, { text: "Love the stars!" });
    assert.equal(r.status, 201);
    const first = r.body.comments[0];
    assert.equal(first.author, "pixel_fan"); assert.equal(first.mine, true); assert.equal(first.canHide, false);
    r = await call(creator, "POST", `/api/page/game/${game.id}/comments`, { text: "Thanks!", parentId: first.id });
    const reply = r.body.comments.find(c => c.parentId === first.id);
    assert.ok(reply && reply.creator, "Antwort des Erstellers mit Creator-Kennzeichen");
    r = await call(fan, "POST", `/api/page/game/${game.id}/comments`, { text: "Yay", parentId: reply.id });
    assert.equal(r.body.comments.find(c => c.text === "Yay").parentId, first.id, "Antwort auf Antwort bleibt eine Ebene");
    r = await call(fan, "POST", `/api/page/game/${game.id}/comments`, { text: "Third in a minute" });
    assert.equal(r.status, 429, "Tempolimit");
    r = await call(anon, "GET", `/api/page/game/${game.id}/comments`);
    assert.equal(r.body.comments.length, 3); assert.equal(r.body.total, 3);
    assert.ok(r.body.comments.every(c => !c.canDelete && !c.canHide && c.reports === undefined));
    assert.ok(!JSON.stringify(r.body).includes("@example.com"));
    ok("Kommentare: Account und Benutzername nötig, Wortfilter (auch f.u.c.k), keine Links, Länge, eine Antwortebene, Tempolimit");

    // Ersteller moderiert: ausblenden, wieder zeigen, löschen; Kommentare ausschalten
    r = await call(fan, "POST", `/api/comments/${first.id}`, { action: "hide" });
    assert.equal(r.status, 403, "Fan darf nicht ausblenden");
    r = await call(creator, "POST", `/api/comments/${first.id}`, { action: "hide" });
    assert.equal(r.status, 200);
    r = await call(anon, "GET", `/api/page/game/${game.id}/comments`);
    assert.ok(!r.body.comments.some(c => c.id === first.id), "ausgeblendet: öffentlich weg");
    r = await call(fan, "GET", `/api/page/game/${game.id}/comments`);
    assert.equal(r.body.comments.find(c => c.id === first.id).status, "hidden", "Autor sieht seinen ausgeblendeten Kommentar");
    await call(creator, "POST", `/api/comments/${first.id}`, { action: "show" });
    const yay = r.body.comments.find(c => c.text === "Yay");
    await call(creator, "POST", `/api/comments/${yay.id}`, { action: "delete" });
    r = await call(anon, "GET", `/api/page/game/${game.id}/comments`);
    assert.equal(r.body.comments.length, 2);
    assert.equal((await call(creator, "PATCH", `/api/games/${game.id}`, { commentsOff: true })).status, 200);
    await call(kid, "PUT", "/api/profile", { handle: "kid_one" });
    r = await call(kid, "POST", `/api/page/game/${game.id}/comments`, { text: "Hello?" });
    assert.equal(r.status, 403); assert.match(r.body.error, /turned off/);
    await call(creator, "PATCH", `/api/games/${game.id}`, { commentsOff: false });
    ok("Ersteller: Kommentare ausblenden, wieder zeigen, löschen, ganz ausschalten");

    // Melden (auch ohne Account): ab 3 Meldungen ausgeblendet, Admin sieht und entscheidet
    for (const H of [anon, fan, admin]) {
      r = await call(H, "POST", `/api/comments/${reply.id}/report`, { reason: "hate" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    assert.equal(r.body.hidden, true);
    r = await call(anon, "GET", `/api/page/game/${game.id}/comments`);
    assert.ok(!r.body.comments.some(c => c.id === reply.id));
    r = await call(admin, "GET", "/api/admin/comments");
    const flagged = r.body.comments.find(c => c.id === reply.id);
    assert.ok(flagged && flagged.reports === 3 && flagged.status === "hidden" && flagged.authorEmail === "creator@example.com");
    assert.equal((await call(creator, "GET", "/api/admin/comments")).status, 403);
    assert.equal((await call(admin, "GET", "/api/admin/overview")).body.counts.reportedComments, 1);
    await call(admin, "POST", `/api/admin/comments/${reply.id}`, { action: "dismiss" });
    r = await call(anon, "GET", `/api/page/game/${game.id}/comments`);
    assert.ok(r.body.comments.some(c => c.id === reply.id), "Meldungen abgewiesen: wieder sichtbar");
    ok("Melden: auch ohne Account, ab 3 Meldungen ausgeblendet, Admin-Reiter Comments mit Abweisen/Ausblenden/Löschen");

    // Profil: öffentlich, ohne E-Mail, nur öffentliche Spiele; Discover verlinkt auf die Spielseite
    r = await call(anon, "GET", "/api/page/user/STAR_MAKER");
    assert.equal(r.status, 200); assert.equal(r.body.handle, "star_maker");
    assert.equal(r.body.games.length, 1); assert.equal(r.body.games[0].page, game.page);
    assert.ok(!JSON.stringify(r.body).includes("@"));
    r = await call(anon, "GET", "/api/discover");
    const d = r.body.games.find(g => g.id === game.id);
    assert.equal(d.page, game.page); assert.equal(d.by, "star_maker"); assert.equal(d.likes, 1); assert.ok(d.cover);
    // Link-only: keine öffentliche Seite, Ersteller sieht sie mit Hinweis
    await call(creator, "PATCH", `/api/games/${game.id}`, { visibility: "unlisted" });
    assert.equal((await call(anon, "GET", `/api/page/game/${game.id}`)).status, 404);
    r = await call(creator, "GET", `/api/page/game/${game.id}`);
    assert.equal(r.status, 200); assert.equal(r.body.notice, "unlisted");
    assert.equal((await call(anon, "GET", "/api/page/user/star_maker")).body.games.length, 0);
    await call(creator, "PATCH", `/api/games/${game.id}`, { visibility: "public" });
    ok("Profil öffentlich ohne E-Mail; Discover zeigt Seite, Ersteller, Likes, Titelbild; Link-only-Spiele haben keine öffentliche Seite");

    // ---------- Browser: Spielseite, Like, Kommentar, Profil ----------
    browser = await chromium.launch();
    const ctx = await browser.newContext();
    await call(reader, "PUT", "/api/profile", { handle: "reader" });
    await ctx.addCookies([{ name: reader.cookie.split("=")[0], value: reader.cookie.split("=").slice(1).join("="), url: B }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(B + "/discover");
    await page.click(`a.gcard[href="${game.page}"]`);
    await page.waitForURL(/\/games\//);
    await page.waitForSelector("#title:not(:text('…'))");
    assert.equal(await page.textContent("#title"), "Star Hunt");
    assert.match(await page.textContent("#by"), /star_maker/);
    assert.equal(await page.getAttribute("#play", "href"), game.url);
    assert.match(await page.textContent("#desc"), /First to 10 wins/);
    assert.equal(await page.textContent("#likes"), "1");
    assert.equal(await page.getAttribute("#like", "aria-pressed"), "false");
    await page.click("#like");
    await page.waitForSelector(".toast:has-text('Liked')");
    assert.equal(await page.textContent("#likes"), "2");
    assert.equal(await page.getAttribute("#like", "aria-pressed"), "true");
    await page.waitForSelector(".cmt");
    await page.screenshot({ path: path.join(dataDir, "page.png") });
    await page.fill("#composeArea textarea", "Played it with my sister, so fun!");
    await page.click("#composeArea button[type=submit]");
    await page.waitForSelector(".cmt:has-text('my sister')");
    assert.ok(await page.isVisible(".toast:has-text('Comment posted')"));
    // Melden-Dialog
    await page.click(`#${reply.id} button:has-text('Report')`);
    await page.selectOption("#reason", "scam");
    await page.click("#sendReport");
    await page.waitForSelector(".toast:has-text('Thanks')");
    // Profil
    await page.click("#by a");
    await page.waitForURL(/\/u\/star_maker/);
    await page.waitForSelector(".gcard");
    assert.match(await page.textContent("h1"), /star_maker/);
    // Ohne Account: Spielseite lesbar, Like führt zur Anmeldung
    const p2 = await (await browser.newContext()).newPage();
    p2.on("pageerror", (e) => errors.push(e.message));
    await p2.goto(game.page);
    await p2.waitForSelector(".cmt");
    await p2.click("#like");
    await p2.waitForSelector(".toast:has-text('Sign in')");
    assert.ok(await p2.isVisible("#composeArea a[href^='/login?next=']"));
    // Konto-Seite: Profil (eigene Seite, im Kopf über den Namen erreichbar)
    await page.goto(B + "/account");
    await page.waitForSelector("#profCard dl.kv");
    assert.match(await page.textContent("#profCard"), /reader/);
    await page.click("#editBtn");
    assert.equal(await page.inputValue("#profHandle"), "reader");
    assert.equal(await page.getAttribute("#who", "href"), "/account");
    // Ersteller (Free): Details zeigen nur, was geht; Pro-Funktionen einheitlich gesperrt
    const cctx = await browser.newContext();
    await cctx.addCookies([{ name: creator.cookie.split("=")[0], value: creator.cookie.split("=").slice(1).join("="), url: B }]);
    const cp = await cctx.newPage();
    cp.on("pageerror", (e) => errors.push(e.message));
    await cp.goto(B + "/dashboard");
    await cp.waitForSelector(`.game[data-id="${game.id}"]`);
    const card = `.game[data-id="${game.id}"]`;
    await cp.click(`${card} details.more > summary`);
    await cp.waitForSelector(`${card} .morebox select.vis`);
    assert.ok(await cp.locator(`${card} select.vis option[value=private][disabled]`).count(), "Pro-Hinweis direkt im Sichtbarkeits-Menü");
    assert.equal(await cp.getAttribute(`${card} a.edit`, "href"), `/games/${game.id}/edit`, "Edit führt zur Edit-Seite");
    // Edit-Seite: Pro-Funktionen einheitlich gesperrt, nur Genutztes
    await cp.goto(`${B}/games/${game.id}/edit`);
    await cp.waitForSelector("#link");
    assert.equal(await cp.locator("#link .pro-lock").count(), 1, "Free: eigene Adresse nur als Pro-Schloss");
    assert.equal(await cp.locator("#leaderboard").count(), 0, "keine Bestenliste, wenn nicht genutzt");

    assert.deepEqual(errors, []);
    ok("Browser: Discover → Spielseite, Like mit Rückmeldung, Kommentar posten, melden, Profil; ohne Account lesen und zur Anmeldung");

    // Spiel löschen räumt Kommentare, Likes und Titelbild mit ab
    const cover = (await call(creator, "GET", `/api/games/${game.id}`)).body.cover;
    await call(creator, "DELETE", `/api/games/${game.id}`);
    assert.equal((await fetch(B + cover)).status, 404);
    assert.equal((await call(admin, "GET", "/api/admin/comments")).body.comments.length, 0);
    ok("Spiel löschen entfernt Seite, Kommentare, Likes und Titelbild");
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})().catch((e) => { console.error(e); process.exit(1); });
