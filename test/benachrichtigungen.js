// Offizieller Account (Maskottchen, Abzeichen "Official", Starter-Katalog) und Benachrichtigungen für alle:
// Spielen und Erstellern folgen, Glocke in der Kopfzeile, Kommentare/Likes, Moderation, Systemupdates aus dem Admin.
// Start: node test/benachrichtigungen.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");

const ok = (m) => console.log("✓", m);

(async () => {
  let srv, browser;
  const errors = [];
  try {
    const port = require("./port")();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nt-"));
    srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", COMMENT_WAIT_MIN: "0", SITE_NAME: "Hostjam" }, stdio: ["ignore", "pipe", "inherit"] });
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
    const upload = async (H, html, vis = "public") => { const r = await fetch(B + "/api/games?visibility=" + vis, { method: "POST", headers: { ...H, "content-type": "text/html" }, body: html }); assert.equal(r.status, 201); return r.json(); };
    const game = (t) => `<!doctype html><html><head><title>${t}</title></head><body><h1>${t}</h1><script>Multiplayer.join()</script></body></html>`;
    const bell = async (H) => (await call(H, "GET", "/api/notifications")).body;

    const admin = await login("boss@example.com"); // erster Account = Admin (lokal)
    const official = await login("team@example.com");
    const creator = await login("creator@example.com");
    const fan = await login("fan@example.com");
    const other = await login("other@example.com");
    const anon = { "x-requested-with": "app" };
    for (const [H, h] of [[creator, "pixel_fox"], [fan, "mia"], [other, "otto"]]) assert.equal((await call(H, "PUT", "/api/profile", { handle: h })).status, 200);
    const ids = Object.fromEntries((await call(admin, "GET", "/api/admin/users")).body.users.map((u) => [u.email.split("@")[0], u.id]));

    // ---------- Offizieller Account ----------
    assert.equal((await call(fan, "PUT", "/api/profile", { handle: "Hostjam" })).status, 400, "Plattform-Name ist für normale Accounts reserviert");
    assert.equal((await call(fan, "POST", `/api/admin/users/${ids.team}`, { action: "official" })).status, 403);
    let r = await call(admin, "POST", `/api/admin/users/${ids.team}`, { action: "official" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call(admin, "POST", `/api/admin/users/${ids.fan}`, { action: "official" });
    assert.equal(r.status, 409, "nur ein offizieller Account");
    r = await call(anon, "GET", "/api/page/user/hostjam");
    assert.equal(r.body.handle, "Hostjam"); assert.equal(r.body.official, true);
    assert.equal(r.body.avatar, "/img/avatar-official.svg", "Maskottchen als Profilbild");
    assert.match(r.body.bio, /Party games/);
    assert.equal((await call(official, "GET", "/api/me")).body.official, true);
    // Starter-Katalog: Spiel des Admins zum offiziellen Account schieben, fremde Spiele nie
    const starter = await upload(admin, game("Party Quiz"));
    const foreign = await upload(other, game("Otto Game"));
    assert.equal((await call(admin, "POST", `/api/admin/games/${foreign.id}`, { action: "to-official" })).status, 403);
    r = await call(admin, "POST", `/api/admin/games/${starter.id}`, { action: "to-official" });
    assert.equal(r.status, 200); assert.equal(r.body.ownerOfficial, true);
    r = await call(anon, "GET", `/api/page/game/${starter.id}`);
    assert.equal(r.body.by, "Hostjam"); assert.equal(r.body.official, true);
    r = await call(anon, "GET", "/api/discover?sort=new");
    assert.equal(r.body.games.find((g) => g.id === starter.id).official, true);
    assert.ok(!r.body.games.find((g) => g.id === foreign.id).official);
    r = await call(admin, "GET", "/api/admin/official");
    assert.equal(r.body.official.handle, "Hostjam"); assert.equal(r.body.official.games.length, 1);
    ok("Offizieller Account: einer, Name Hostjam, Maskottchen, Abzeichen auf Profil/Spielseite/Discover, Starter-Spiele nur von Admins");

    // ---------- Folgen und Glocke ----------
    r = await call(fan, "POST", "/api/page/user/pixel_fox/follow", { on: true });
    assert.deepEqual(r.body, { following: true, followers: 1 });
    assert.equal((await call(anon, "POST", "/api/page/user/pixel_fox/follow", { on: true })).status, 401);
    assert.equal((await call(creator, "POST", "/api/page/user/pixel_fox/follow", { on: true })).status, 400, "sich selbst folgen geht nicht");
    let n = await bell(creator);
    assert.equal(n.notifications[0].kind, "follow"); assert.match(n.notifications[0].text, /mia started following you/);
    assert.equal((await call(creator, "GET", "/api/me")).body.unread, 1);

    const g1 = await upload(creator, game("Star Hunt"));
    n = await bell(fan);
    assert.equal(n.notifications[0].kind, "new-game"); assert.match(n.notifications[0].text, /pixel_fox published a new game: “Star Hunt”/);
    assert.equal(n.notifications[0].link, `/games/${g1.id}`);
    await upload(creator, game("Secret"), "unlisted");
    assert.equal((await bell(fan)).notifications.filter((x) => x.kind === "new-game").length, 1, "nicht gelistete Spiele melden nichts");

    r = await call(fan, "POST", `/api/page/game/${g1.id}/follow`, { on: true });
    assert.deepEqual(r.body, { following: true, followers: 1 });
    assert.equal((await call(creator, "POST", `/api/page/game/${g1.id}/follow`, { on: true })).status, 400, "eigenes Spiel");
    assert.equal((await call(fan, "GET", `/api/page/game/${g1.id}`)).body.following, true);
    const put = (H, id, t) => fetch(`${B}/api/games/${id}`, { method: "PUT", headers: { ...H, "content-type": "text/html" }, body: game(t) });
    assert.equal((await put(creator, g1.id, "Star Hunt")).status, 200);
    assert.equal((await put(creator, g1.id, "Star Hunt")).status, 200);
    n = await bell(fan);
    assert.equal(n.notifications.filter((x) => x.kind === "update").length, 1, "höchstens eine Update-Meldung pro Stunde");
    assert.match(n.notifications[0].text, /“Star Hunt” has a new version/);
    ok("Folgen: Ersteller (neue öffentliche Spiele) und Spiele (neue Versionen, gedrosselt), nicht sich selbst, ohne Konto 401");

    // ---------- Likes und Kommentare ----------
    await call(fan, "POST", `/api/page/game/${g1.id}/like`, { on: true });
    await call(fan, "POST", `/api/page/game/${g1.id}/like`, { on: false });
    await call(fan, "POST", `/api/page/game/${g1.id}/like`, { on: true });
    await call(other, "POST", `/api/page/game/${g1.id}/like`, { on: true });
    n = await bell(creator);
    const likes = n.notifications.filter((x) => x.kind === "like");
    assert.equal(likes.length, 1, "Likes zusammengefasst"); assert.match(likes[0].text, /otto and 1 other liked “Star Hunt”/);
    r = await call(fan, "POST", `/api/page/game/${g1.id}/comments`, { text: "So fun!" });
    assert.equal(r.status, 201);
    n = await bell(creator);
    assert.equal(n.notifications[0].kind, "comment"); assert.match(n.notifications[0].text, /mia commented on “Star Hunt”/); assert.equal(n.notifications[0].quote, "So fun!");
    assert.equal(n.notifications[0].link, `/games/${g1.id}#comments`);
    const cid = r.body.comments.find((c) => c.text === "So fun!").id;
    await call(creator, "POST", `/api/page/game/${g1.id}/comments`, { text: "Thanks!", parentId: cid });
    n = await bell(fan);
    assert.match(n.notifications[0].text, /pixel_fox replied to your comment on “Star Hunt”/);
    assert.ok(!(await bell(creator)).notifications.some((x) => /pixel_fox/.test(x.text)), "eigene Antwort meldet nichts");
    // Einstellungen: Likes aus
    r = await call(creator, "PUT", "/api/notifications/settings", { likes: false });
    assert.equal(r.body.notifyPrefs.likes, false);
    await call(creator, "POST", "/api/notifications/seen");
    await call(admin, "POST", `/api/page/game/${g1.id}/like`, { on: true });
    assert.equal((await call(creator, "GET", "/api/me")).body.unread, 0, "Likes abgeschaltet");
    ok("Likes (zusammengefasst, gleiche Person zählt einmal), Kommentare und Antworten, abschaltbar in den Einstellungen");

    // ---------- Systemupdate und Moderation ----------
    assert.equal((await call(admin, "POST", "/api/admin/broadcasts", { title: "", text: "x" })).status, 400);
    assert.equal((await call(admin, "POST", "/api/admin/broadcasts", { title: "Hi", link: "javascript:alert(1)" })).status, 400);
    r = await call(admin, "POST", "/api/admin/broadcasts", { title: "New: follow games", text: "Click Follow on any game page.", link: "/discover" });
    assert.equal(r.status, 201);
    for (const H of [creator, fan, other]) {
      const b = await bell(H);
      assert.equal(b.notifications[0].kind, "system"); assert.equal(b.notifications[0].text, "New: follow games"); assert.equal(b.notifications[0].link, "/discover");
    }
    assert.ok((await call(creator, "GET", "/api/me")).body.unread >= 1, "Systemupdates auch bei abgeschalteten Likes");
    await call(admin, "POST", `/api/admin/games/${g1.id}`, { action: "block", note: "test" });
    n = await bell(creator);
    assert.equal(n.notifications[0].kind, "moderation"); assert.match(n.notifications[0].text, /was removed by our team/);
    assert.equal(n.notifications[0].link, `/games/${g1.id}/edit`);
    assert.ok(!(await bell(fan)).notifications.some((x) => x.kind === "update" || x.kind === "new-game"), "gesperrte Spiele verschwinden aus der Glocke der Follower");
    await call(admin, "POST", `/api/admin/games/${g1.id}`, { action: "approve" });
    assert.match((await bell(creator)).notifications[0].text, /online again/);
    ok("Systemupdates an alle (Admin), Moderation an den Ersteller, gesperrte Spiele aus fremden Glocken entfernt");

    // ---------- Konto: Folgen-Liste, Export, Löschen ----------
    r = await call(fan, "GET", "/api/following");
    assert.deepEqual(r.body.users.map((u) => u.handle), ["pixel_fox"]); assert.equal(r.body.games[0].id, g1.id);
    r = await call(fan, "DELETE", "/api/following", { game: g1.id });
    assert.equal(r.body.games.length, 0);
    const before = (await call(anon, "GET", "/api/page/user/pixel_fox")).body.followers;
    assert.equal(before, 1);
    const ex = await fetch(B + "/api/me/export", { headers: fan });
    assert.equal(ex.status, 200);
    r = await call(fan, "POST", "/api/me/delete", { confirm: "fan@example.com" });
    if (r.status === 200) assert.equal((await call(anon, "GET", "/api/page/user/pixel_fox")).body.followers, 0, "gelöschter Account folgt niemandem mehr");
    ok(`Konto: Liste "You follow" mit Entfolgen, Datenexport, Löschen räumt Follows ab (Löschen ${r.status})`);

    // ---------- Browser: Glocke ----------
    browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await ctx.addCookies([{ name: other.cookie.split("=")[0], value: other.cookie.split("=").slice(1).join("="), url: B }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(B + "/discover");
    await page.waitForSelector("#bell:not([hidden]) .bell-n:not([hidden])");
    await page.click("#bell");
    await page.waitForSelector("#bellPanel .nt");
    const items = await page.$$eval("#bellPanel .nt", (l) => l.map((x) => x.textContent));
    assert.ok(items.some((t) => /New: follow games/.test(t)) && items.some((t) => /Official/.test(t)), items.join(" | "));
    await page.waitForSelector("#bell .bell-n[hidden]", { state: "attached" });
    await page.keyboard.press("Escape");
    assert.equal(await page.$("#bellPanel"), null);
    await page.goto(B + "/u/hostjam");
    await page.waitForSelector("#officialNote");
    assert.match(await page.textContent("#name"), /Official/);
    assert.match(await page.textContent("h2.games"), /Starter games/);
    await page.click("#follow");
    await page.waitForSelector("#follow.on");
    await page.goto(`${B}/games/${starter.id}`);
    await page.waitForSelector("#by .official-badge");
    await page.goto(B + "/discover");
    await page.waitForSelector(".gcard .thumb .official-badge");
    await page.goto(B + "/account#notifications");
    await page.waitForSelector("#following .follow-list li");
    assert.match(await page.textContent("#following"), /Hostjam/);
    assert.equal(errors.length, 0, errors.join("\n"));
    ok("Browser: Glocke mit Zähler, Liste, als gelesen markiert, Esc schließt; offizielles Profil mit Hinweis, Starter games, Folgen; Abzeichen auf Spielseite und Karte; Konto-Liste");
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
