// Profilbild (lib/avatar.js, Konto > Profile & account): eigenes quadratisches Bild statt Pixel-Avatar, im Browser
// zugeschnitten (public/cropper.js). Sichtbar auf Profil, Spielseite und in Kommentaren; Typ/Größe prüft der Server;
// gesperrte Accounts zeigen kein Bild; das Team entfernt Bilder im Admin; Konto löschen entfernt das Bild.
// Dazu die Galerie der Spielseite (lib/media.js): Bilder/Videos nur auf der Edit-Seite, Beschreibung neben den Angaben.
// Start: node test/profilbild.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");
const { COMMUNITY } = require("../lib/limits");

const ok = (m) => console.log("✓", m);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function startServer(dataDir) {
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", COMMENT_WAIT_MIN: "0", SCREENSHOTS: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

(async () => {
  let srv, browser;
  const errors = [];
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "profilbild-"));
    const s = createStore(dataDir);
    const t = Date.now() - 2 * 86400000;
    s.createUser({ id: "u_mia", email: "mia@example.com", role: "user", plan: "free", handle: "mia_fox", createdAt: t });
    s.createUser({ id: "u_ben", email: "ben@example.com", role: "user", plan: "free", handle: "ben", createdAt: t });
    s.createUser({ id: "u_neu", email: "neu@example.com", role: "user", plan: "free", createdAt: t });
    s.createUser({ id: "u_boss", email: "boss@example.com", role: "admin", plan: "free", handle: "boss", createdAt: t });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const J = { "x-requested-with": "app", "content-type": "application/json" };
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const mia = await login("mia@example.com"), ben = await login("ben@example.com"), boss = await login("boss@example.com");
    const put = (h, body, type = "image/png") => fetch(B + "/api/me/avatar", { method: "PUT", headers: { ...h, "content-type": type }, body });
    const get = async (h, p) => (await fetch(B + p, { headers: h || {} })).json();

    // ---------- API ----------
    assert.equal((await get(mia, "/api/me")).avatar, null, "Standard: Pixel-Avatar");
    assert.equal((await put(mia, "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "image/svg+xml")).status, 400, "kein SVG");
    assert.equal((await put(mia, Buffer.alloc(COMMUNITY.avatarMaxBytes + 10, 1))).status, 413, "zu groß");
    assert.equal((await fetch(B + "/api/me/avatar", { method: "PUT", headers: { authorization: "Bearer x", "content-type": "image/png" }, body: PNG })).status, 401, "ohne Login");
    let r = await put(mia, PNG);
    assert.equal(r.status, 200);
    const url = (await r.json()).avatar;
    assert.match(url, /^\/avatars\/mia_fox\/a-[a-z0-9]+\.png$/, "Adresse über den Benutzernamen, keine Account-ID");
    r = await fetch(B + url);
    assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "image/png");
    assert.match(r.headers.get("content-security-policy"), /sandbox/);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await fetch(B + url.replace(/a-[a-z0-9]+/, "a-zzz"))).status, 404, "nur das aktuelle Bild");
    assert.equal((await fetch(B + "/avatars/ben/" + url.split("/").pop())).status, 404, "nicht unter fremdem Namen");
    assert.equal((await get(null, "/api/page/user/mia_fox")).avatar, url, "Profil zeigt das Bild");
    assert.equal((await put(await login("neu@example.com"), PNG)).status, 200, "Upload ohne Benutzernamen geht …");
    ok("Upload: nur PNG/JPEG/WebP bis " + COMMUNITY.avatarMaxBytes / 1024 + " KB, Adresse über Benutzernamen, sandbox + nosniff, nur aktuelles Bild");

    // Spielseite (Ersteller) und Kommentare
    r = await fetch(B + "/api/games?visibility=public&title=Pic%20Test", { method: "POST", headers: { ...mia, "content-type": "text/html" }, body: "<!doctype html><title>x</title><h1>x</h1>" });
    const game = await r.json();
    assert.equal((await get(null, `/api/page/game/${game.id}`)).byAvatar, url, "Spielseite: Bild des Erstellers");
    r = await fetch(B + `/api/page/game/${game.id}/comments`, { method: "POST", headers: { ...mia, "content-type": "application/json" }, body: JSON.stringify({ text: "Have fun!" }) });
    assert.equal(r.status, 201, await r.clone().text());
    await fetch(B + `/api/page/game/${game.id}/comments`, { method: "POST", headers: { ...ben, "content-type": "application/json" }, body: JSON.stringify({ text: "Nice" }) });
    const cs = (await get(null, `/api/page/game/${game.id}/comments`)).comments;
    assert.equal(cs.find(c => c.author === "mia_fox").authorAvatar, url);
    assert.equal(cs.find(c => c.author === "ben").authorAvatar, null, "ohne Bild: Pixel-Avatar");
    ok("Bild auf Profil, Spielseite (Ersteller) und an Kommentaren; ohne Bild null");

    // Neuer Benutzername: neue Adresse, alte geht nicht mehr
    r = await fetch(B + "/api/profile", { method: "PUT", headers: { ...mia, "content-type": "application/json" }, body: JSON.stringify({ handle: "mia_cat" }) });
    const url2 = (await r.json()).avatar;
    assert.equal(url2, url.replace("mia_fox", "mia_cat"));
    assert.equal((await fetch(B + url)).status, 404); assert.equal((await fetch(B + url2)).status, 200);

    // Admin: sehen und entfernen; gesperrt = kein Bild
    const users = (await get(boss, "/api/admin/users")).users;
    const um = users.find(u => u.email === "mia@example.com");
    assert.equal(um.avatar, "/api/admin/users/u_mia/avatar");
    assert.equal((await fetch(B + um.avatar, { headers: boss })).status, 200);
    assert.equal((await fetch(B + um.avatar, { headers: ben })).status, 403, "nur Admin");
    await fetch(B + "/api/admin/users/u_mia", { method: "POST", headers: { ...boss, "content-type": "application/json" }, body: JSON.stringify({ action: "block", note: "test" }) });
    assert.equal((await fetch(B + url2)).status, 404, "gesperrt: Bild weg");
    assert.equal((await fetch(B + um.avatar, { headers: boss })).status, 200, "Admin sieht es weiter");
    await fetch(B + "/api/admin/users/u_mia", { method: "POST", headers: { ...boss, "content-type": "application/json" }, body: JSON.stringify({ action: "unblock" }) });
    Object.assign(mia, await login("mia@example.com")); // Sperren meldet alle Geräte ab
    assert.equal((await fetch(B + url2)).status, 200);
    r = await fetch(B + "/api/admin/users/u_mia", { method: "POST", headers: { ...boss, "content-type": "application/json" }, body: JSON.stringify({ action: "remove-avatar", note: "not ok" }) });
    assert.equal(r.status, 200);
    assert.equal((await fetch(B + url2)).status, 404);
    assert.equal(fs.existsSync(path.join(dataDir, "avatars", "u_mia")), false, "Datei weg");
    assert.ok((await get(boss, "/api/admin/audit")).audit.some(e => e.action === "user-avatar-remove"), "im Audit-Log");
    ok("Neuer Benutzername = neue Adresse; gesperrt zeigt kein Bild; Admin sieht und entfernt Bilder (Audit)");

    // Zurück zum Pixel-Avatar und Konto löschen
    await put(ben, PNG);
    assert.ok(fs.readdirSync(path.join(dataDir, "avatars", "u_ben")).length === 1);
    r = await fetch(B + "/api/me/avatar", { method: "DELETE", headers: ben });
    assert.equal((await r.json()).avatar, null);
    assert.equal((await get(ben, "/api/me")).avatar, null);
    await put(ben, PNG);
    r = await fetch(B + "/api/me/delete", { method: "POST", headers: { ...ben, "content-type": "application/json" }, body: JSON.stringify({ confirm: "ben@example.com" }) });
    assert.equal(r.status, 200);
    assert.equal(fs.existsSync(path.join(dataDir, "avatars", "u_ben")), false, "Konto löschen entfernt das Bild");
    ok("Use pixel avatar entfernt das Bild; Konto löschen auch");

    // ---------- Browser: Konto > Profil, quadratisch zuschneiden ----------
    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const ctx = await browser.newContext();
    await ctx.addCookies([{ name: mia.cookie.split("=")[0], value: mia.cookie.split("=").slice(1).join("="), url: B }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(B + "/account");
    await page.waitForSelector("#picture #picUp", { state: "attached" });
    assert.equal(await page.locator("#picReset").count(), 0, "ohne Bild kein Zurück-Knopf");
    // Hochformat: oben grün, unten rot
    const tall = Buffer.from((await page.evaluate(() => {
      const c = document.createElement("canvas"); c.width = 600; c.height = 1200;
      const x = c.getContext("2d"); x.fillStyle = "#0b0"; x.fillRect(0, 0, 600, 600); x.fillStyle = "#d00"; x.fillRect(0, 600, 600, 600);
      return c.toDataURL("image/png");
    })).split(",")[1], "base64");
    await page.setInputFiles("#picUp", { name: "me.png", mimeType: "image/png", buffer: tall });
    const stage = page.locator("dialog.crop-dlg .crop-stage");
    await stage.waitFor();
    const box = await stage.boundingBox();
    assert.ok(Math.abs(box.width - box.height) < 2, "quadratischer Rahmen");
    assert.equal(await page.textContent("dialog.crop-dlg h3"), "Crop your profile picture");
    assert.deepEqual(await page.$$eval("dialog.crop-dlg figcaption", (l) => l.map(x => x.textContent)), ["Profile", "Comments"]);
    for (let i = 0; i < 20; i++) await page.keyboard.press("Shift+ArrowUp"); // Ausschnitt ganz nach oben → grün
    await page.click("dialog.crop-dlg >> text=Save picture");
    await page.waitForFunction(() => /Profile picture saved/.test(document.getElementById("toasts").textContent));
    const me = await get(mia, "/api/me");
    assert.match(me.avatar, /^\/avatars\/mia_cat\/a-/);
    const dims = await page.evaluate((src) => new Promise((res) => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext("2d"); x.drawImage(i, 0, 0); res([i.naturalWidth, i.naturalHeight, Array.from(x.getImageData(5, 5, 1, 1).data)]); }; i.src = src; }), me.avatar);
    assert.ok(dims[0] === dims[1] && dims[0] <= 512, "quadratisch, höchstens 512: " + dims);
    assert.ok(dims[2][1] > 150 && dims[2][0] < 60, "gewählter Ausschnitt (grün): " + JSON.stringify(dims));
    assert.equal(await page.getAttribute("#picture img.avatar", "src"), me.avatar);
    assert.equal(await page.getAttribute("#accAvatar img", "src"), me.avatar);
    await page.click("#picReset");
    await page.waitForFunction(() => /pixel avatar/.test(document.getElementById("toasts").textContent));
    assert.equal((await get(mia, "/api/me")).avatar, null);
    await page.setInputFiles("#picUp", { name: "me.png", mimeType: "image/png", buffer: tall });
    await page.click("dialog.crop-dlg >> text=Save picture");
    await page.waitForFunction(() => document.querySelectorAll("#picture #picReset").length === 1);
    const pic = (await get(mia, "/api/me")).avatar;
    await page.reload();
    await page.waitForFunction((src) => document.querySelectorAll(`img.avatar[src="${src}"]`).length >= 3, pic); // Kopfzeile, Kontokopf, Zeile Picture
    ok("Browser: Konto → Upload picture → quadratischer Zuschneide-Dialog, Bild gespeichert und angezeigt, Use pixel avatar");

    // Profilseite und Spielseite zeigen das Bild, ohne Login
    const anon = await (await browser.newContext()).newPage();
    anon.on("pageerror", (e) => errors.push(e.message));
    await anon.goto(B + "/u/mia_cat");
    await anon.waitForSelector(".prof img.avatar.pic");
    assert.equal(await anon.getAttribute(".prof img.avatar", "src"), pic);
    await anon.goto(B + `/games/${game.id}`);
    await anon.waitForSelector(`img.avatar[src="${pic}"]`);
    // Kaputtes Bild (z. B. gerade entfernt) → Pixel-Avatar
    const fallback = await anon.evaluate(() => new Promise((res) => { const i = UI.avatar("x_y", 32, "/avatars/x_y/a-gone.png"); document.body.append(i); setTimeout(() => res(i.src.startsWith("data:") && !i.classList.contains("pic")), 800); }));
    assert.ok(fallback, "Rückfall auf Pixel-Avatar");
    ok("Profil- und Spielseite zeigen das Bild; fehlendes Bild fällt auf den Pixel-Avatar zurück");

    // ---------- Galerie der Spielseite (lib/media.js) ----------
    const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(2000, 7)]);
    const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(100, 7)]);
    const mput = (h, body, id = game.id) => fetch(B + `/api/games/${id}/media`, { method: "PUT", headers: { ...h, "content-type": "application/octet-stream" }, body });
    assert.deepEqual((await get(null, `/api/page/game/${game.id}`)).media, [], "ohne Uploads leer");
    assert.equal((await mput(await login("neu@example.com"), PNG)).status, 404, "nur der Ersteller lädt hoch");
    assert.equal((await mput(mia, "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")).status, 400, "kein SVG");
    assert.equal((await mput(mia, HEIC)).status, 400, "kein HEIC");
    assert.equal((await mput(mia, Buffer.concat([PNG, Buffer.alloc(COMMUNITY.mediaImageMaxBytes)]))).status, 413, "Bild zu groß");
    r = await mput(mia, PNG); assert.equal(r.status, 200, await r.clone().text());
    r = await mput(mia, MP4); assert.equal(r.status, 200);
    let gm = (await r.json()).media;
    assert.deepEqual(gm.map(m => m.kind), ["image", "video"]);
    assert.match(gm[1].url, new RegExp(`^/media/${game.id}/m-[a-z0-9]+\\.mp4$`));
    r = await fetch(B + gm[1].url, { headers: { range: "bytes=4-11" } });
    assert.equal(r.status, 206); assert.equal(r.headers.get("content-type"), "video/mp4"); assert.equal(await r.text(), "ftypisom");
    assert.equal(r.headers.get("content-range"), `bytes 4-11/${MP4.length}`);
    r = await fetch(B + gm[0].url); assert.equal(r.status, 200); assert.match(r.headers.get("content-security-policy"), /sandbox/);
    assert.equal((await fetch(B + `/media/${game.id}/m-zzz.png`)).status, 404, "nur Dateien aus der Liste");
    assert.equal((await get(null, `/api/page/game/${game.id}`)).media.length, 2, "Spielseite zeigt beide");
    r = await fetch(B + `/api/games/${game.id}/media`, { method: "PATCH", headers: { ...mia, "content-type": "application/json" }, body: JSON.stringify({ order: [gm[1].id, gm[0].id] }) });
    assert.deepEqual((await r.json()).media.map(m => m.kind), ["video", "image"], "Reihenfolge");
    assert.equal((await fetch(B + `/api/games/${game.id}/media`, { method: "PATCH", headers: { ...mia, "content-type": "application/json" }, body: JSON.stringify({ order: [gm[0].id] }) })).status, 400);
    for (let i = 2; i < COMMUNITY.mediaMax; i++) assert.equal((await mput(mia, PNG)).status, 200);
    assert.equal((await mput(mia, PNG)).status, 400, "höchstens " + COMMUNITY.mediaMax);
    ok(`Galerie-API: nur Ersteller, PNG/JPEG/WebP bis ${COMMUNITY.mediaImageMaxBytes / 1048576} MB, MP4/WebM bis ${COMMUNITY.mediaVideoMaxBytes / 1048576} MB, höchstens ${COMMUNITY.mediaMax}, Range für Videos, Reihenfolge`);

    // Browser: Spielseite (Beschreibung neben den Angaben, Galerie mit Lightbox), Edit-Seite, Admin entfernt
    await fetch(B + `/api/games/${game.id}`, { method: "PATCH", headers: { ...mia, "content-type": "application/json" }, body: JSON.stringify({ description: "A short game about pictures." }) });
    const gp = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    gp.on("pageerror", (e) => errors.push(e.message));
    await gp.goto(B + `/games/${game.id}`);
    await gp.waitForSelector("#gal .tile");
    assert.equal(await gp.locator("#gal .tile").count(), COMMUNITY.mediaMax);
    const [cv, ds, sd] = await Promise.all(["#cover", "#desc", ".gp > .side"].map(s => gp.locator(s).boundingBox()));
    assert.ok(Math.abs(ds.x - cv.x) < 2 && ds.y >= cv.y + cv.height && ds.y < sd.y + sd.height, "Beschreibung unter dem Titelbild, neben den Angaben: " + JSON.stringify({ cv, ds, sd }));
    assert.equal(await gp.locator("#gal .rm").count(), 0, "Besucher sehen kein Entfernen");
    await gp.click("#gal .cell:nth-child(2) .tile");
    await gp.waitForSelector("dialog.lightbox[open] .stage img");
    await gp.keyboard.press("ArrowLeft");
    await gp.waitForSelector("dialog.lightbox .stage video");
    await gp.keyboard.press("Escape");
    await gp.waitForFunction(() => !document.querySelector("dialog.lightbox"));
    ok("Spielseite: Beschreibung unter dem Titelbild neben den Angaben, Galerie mit Lightbox (Pfeiltasten, Esc)");

    // Edit-Seite: Abschnitt Pictures & videos, Entfernen
    await page.goto(B + `/games/${game.id}/edit#media`);
    await page.waitForSelector("#mediaList .med", { timeout: 8000 }).catch(async (e) => { console.log(errors, await page.evaluate(() => document.body.innerText.slice(0, 1500))); throw e; });
    assert.match(await page.textContent("#mediaCount"), new RegExp(`^${COMMUNITY.mediaMax} of ${COMMUNITY.mediaMax}`));
    await page.click("#mediaList .med:first-child .mrm");
    await page.waitForFunction((n) => document.querySelectorAll("#mediaList .med").length === n, COMMUNITY.mediaMax - 1);
    await page.setInputFiles("#mediaUp", { name: "shot.png", mimeType: "image/png", buffer: tall });
    await page.waitForFunction((n) => document.querySelectorAll("#mediaList .med").length === n, COMMUNITY.mediaMax);
    ok("Edit-Seite: Pictures & videos hochladen und entfernen");
    // Edit-Seite: Beschreibung links unter dem Titelbild (wie auf der Spielseite), gespeichert mit "Save changes"
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => scrollTo(0, 0));
    const [ec, ed, es] = await Promise.all(["#coverZone", "#descSlot textarea", ".gp > .side"].map(s => page.locator(s).boundingBox()));
    assert.ok(Math.abs(ed.x - ec.x) < 2 && ed.y >= ec.y + ec.height && ed.x + ed.width < es.x, "Beschreibung unter dem Titelbild: " + JSON.stringify({ ec, ed, es }));
    assert.equal(await page.locator("#qe textarea").count(), 0, "nicht doppelt im Formular");
    await page.fill("#descSlot textarea", "New words for the page.");
    assert.equal(await page.isVisible("#descSlot .qe-unsaved"), true, "Hinweis: noch nicht gespeichert");
    await page.click("#qe >> text=Save changes");
    await page.waitForFunction(() => /Saved/.test(document.getElementById("toasts").textContent));
    assert.equal((await get(null, `/api/page/game/${game.id}`)).description, "New words for the page.");
    ok("Edit-Seite: Beschreibung links unter dem Titelbild, Save changes speichert sie");

    // Admin entfernt auf der Spielseite (Audit), Spiel löschen entfernt den Ordner; ohne Uploads kein Bereich
    const adm = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await adm.addCookies([{ name: boss.cookie.split("=")[0], value: boss.cookie.split("=").slice(1).join("="), url: B }]);
    const ap = await adm.newPage();
    ap.on("pageerror", (e) => errors.push(e.message));
    await ap.goto(B + `/games/${game.id}`);
    await ap.click("#gal .cell:first-child .rm");
    await ap.click("dialog.ui-dlg #uiOk");
    await ap.waitForFunction((n) => document.querySelectorAll("#gal .tile").length === n, COMMUNITY.mediaMax - 1);
    assert.ok((await get(boss, "/api/admin/audit")).audit.some(e => e.action === "game-media-remove"), "im Audit-Log");
    const g2 = await (await fetch(B + "/api/games?visibility=public&title=No%20Pics", { method: "POST", headers: { ...mia, "content-type": "text/html" }, body: "<!doctype html><title>y</title>" })).json();
    await gp.goto(B + `/games/${g2.id}`);
    await gp.waitForSelector("#title:not(:empty)");
    await gp.waitForFunction(() => document.getElementById("title").textContent !== "…");
    assert.equal(await gp.isVisible("#gallery"), false, "ohne Uploads kein Galerie-Bereich");
    await fetch(B + `/api/games/${game.id}`, { method: "DELETE", headers: mia });
    assert.equal(fs.existsSync(path.join(dataDir, "media", game.id)), false, "Spiel löschen entfernt die Galerie");
    ok("Admin entfernt einzelne Dateien (Audit); ohne Uploads kein Bereich; Spiel löschen räumt auf");

    assert.deepEqual(errors, [], "keine JavaScript-Fehler");
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
