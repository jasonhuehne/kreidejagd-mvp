// Kontoseite (alles am Account an einem Ort): E-Mail ändern per Bestätigungslink, Profil-Darstellung
// (Farbe, Spiele ausblenden/anheften), Nutzung im Konto statt im Dashboard, Profilseite ohne eigenen Editor.
// Start: node test/kontoseite.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };

async function startServer(dataDir) {
  // Zufälliger Port kann belegt sein: dann mit neuem Port noch einmal versuchen
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}`, port };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

(async () => {
  let srv, browser;
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kontoseite-"));
    const s = createStore(dataDir);
    s.createUser({ id: "u_a", email: "anna@example.com", role: "user", plan: "free", handle: "anna_games", createdAt: Date.now() - 86400000 });
    s.createUser({ id: "u_b", email: "ben@example.com", role: "user", plan: "free", createdAt: Date.now() });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const ah = await login("anna@example.com");
    const post = (h, p, body, method = "POST") => fetch(B + p, { method, headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body) });

    // ---------- E-Mail ändern ----------
    let r = await post(ah, "/api/me/email-change", { email: "ben@example.com" });
    assert.equal(r.status, 409, "Adresse gehört schon jemandem");
    r = await post(ah, "/api/me/email-change", { email: "anna@example.com" }); assert.equal(r.status, 400, "gleiche Adresse");
    r = await post(ah, "/api/me/email-change", { email: "kaputt" }); assert.equal(r.status, 400);
    r = await post(ah, "/api/me/email-change", { email: "Anna.New@Example.com" });
    assert.equal(r.status, 200);
    const { devLink, sentTo } = await r.json();
    assert.equal(sentTo, "anna.new@example.com");
    assert.equal((await (await fetch(B + "/api/me", { headers: ah })).json()).email, "anna@example.com", "erst der Klick ändert die Adresse");
    const token = new URL(devLink).searchParams.get("token");
    r = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token }) });
    assert.equal(r.status, 200);
    assert.match((await r.json()).next, /^\/account\?email=changed#account$/);
    assert.equal((await (await fetch(B + "/api/me", { headers: ah })).json()).email, "anna.new@example.com");
    r = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token }) });
    assert.equal(r.status, 410, "Link nur einmal");
    // Login mit neuer Adresse landet im selben Account, alte Adresse = neuer leerer Account
    const nh = await login("anna.new@example.com");
    assert.equal((await (await fetch(B + "/api/me", { headers: nh })).json()).id, "u_a");
    // Zwischen Anfrage und Klick vergibt jemand die Adresse: Klick schlägt fehl
    r = await post(nh, "/api/me/email-change", { email: "race@example.com" });
    const raceTok = new URL((await r.json()).devLink).searchParams.get("token");
    await login("race@example.com");
    r = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: raceTok }) });
    assert.equal(r.status, 409);
    r = await fetch(B + "/api/me/email-change", { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: "{}" });
    assert.equal(r.status, 401);
    ok("E-Mail ändern: Link an neue Adresse, erst Klick ändert, einmalig, belegte Adressen abgewiesen");

    // ---------- Profil-Darstellung ----------
    const up = async (title) => (await (await fetch(B + "/api/games?visibility=public", { method: "POST", headers: { ...nh, "content-type": "text/html" }, body: `<!doctype html><title>${title}</title><p>${title}</p>` })).json()).id;
    const g1 = await up("One"), g2 = await up("Two"), g3 = await up("Three");
    r = await post(nh, "/api/profile", { hiddenGames: [g2, "fremd"], pinnedGame: g3 }, "PUT");
    assert.equal(r.status, 200);
    const look = await r.json();
    assert.deepEqual(look.hiddenGames, [g2], "fremde IDs fliegen raus"); assert.equal(look.pinnedGame, g3); assert.equal(look.accent, undefined, "keine Profilfarbe (Jason)");
    const prof = await (await fetch(B + "/api/page/user/anna_games")).json();
    assert.deepEqual(prof.games.map(g => g.id), [g3, g1], "ausgeblendet weg, angeheftet zuerst");
    assert.equal(prof.games[0].pinned, true);
    const bh = await login("ben@example.com");
    r = await post(bh, "/api/profile", { handle: "ben_b", pinnedGame: g1 }, "PUT"); assert.equal(r.status, 404, "fremdes Spiel anheften");
    ok("Profil-Darstellung: Spiele ausblenden und anheften, nur eigene Spiele");

    // ---------- Oberfläche ----------
    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const ctx = await browser.newContext();
    await ctx.addCookies([{ name: "sid", value: nh.cookie.split("=")[1], url: B }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(B + "/account");
    await page.waitForSelector("#usageBox .m");
    // Ansicht: alle Daten oben, keine Eingabefelder, bis man "Edit" drückt
    assert.equal(await page.textContent("#emailAddr"), "anna.new@example.com");
    assert.match(await page.textContent("#profCard"), /anna_games[\s\S]*Member since[\s\S]*Account ID/);
    assert.equal(await page.locator("#profCard input:not([type=file]), #profCard textarea").count(), 0, "Ansicht ohne Felder (Bild-Upload ist ein Knopf)");
    assert.match(await page.textContent("#usageBox"), /Games\s*3 of/);
    assert.doesNotMatch(await page.textContent("#usageBox"), /Fullest game|Lobbies/, "nur Werte, die sich ändern");
    assert.equal(await page.locator("#accents").count(), 0, "keine Profilfarbe");
    assert.equal(await page.locator("#pgames, #planTable").count(), 0, "keine Profil-Spieleliste, keine Vorteils-Tabelle");
    for (const id of ["profile", "plan", "email", "devices", "data"]) assert.ok(await page.locator("section#" + id).count(), id);
    assert.equal(await page.locator("section#plan #usage").count(), 1, "Plan und Nutzung zusammen");
    // Seitenleiste: Klick markiert genau den angeklickten Punkt, auch nach dem Scrollen (Jason 2026-12-12)
    for (const name of ["Emails", "Devices", "Plan & usage", "Emails"]) {
      await page.click(`.acc nav a:text-is("${name}")`);
      await page.waitForTimeout(1100);
      assert.equal(await page.textContent(".acc nav a.on"), name, "markiert: " + name);
      assert.equal(await page.getAttribute(".acc nav a.on", "aria-current"), "true");
    }
    await page.evaluate(() => scrollTo(0, 0));
    // Hinweise stehen rechts neben dem Wert (gleiche Zeile)
    const pos = await page.evaluate(() => { const dd = document.querySelector("#emailAddr").closest("dd"), h = dd.nextElementSibling;
      const a = dd.getBoundingClientRect(), b = h.getBoundingClientRect(); return { right: b.left >= a.right, sameRow: Math.abs(a.top - b.top) < 2 }; });
    assert.deepEqual(pos, { right: true, sameRow: true });
    await page.click("#comparePlans");
    await page.waitForSelector("#plansDlg[open] table.plantable");
    await page.keyboard.press("Escape");
    // Bearbeiten: Zustandswechsel, Speichern, wieder Ansicht
    await page.click("#editBtn");
    assert.equal(await page.isHidden("#editBtn"), true);
    await page.fill("#profBio", "I make quiz games");
    await page.fill("#profEmail", "third@example.com");
    await page.click("#profCard button[type=submit]");
    await page.waitForFunction(() => !document.querySelector("#profCard form"));
    assert.match(await page.textContent("#profCard"), /I make quiz games[\s\S]*Waiting for you to confirm third@example.com/);
    assert.equal(await page.isVisible("#editBtn"), true);
    // Abbrechen verwirft Änderungen
    await page.click("#editBtn");
    await page.fill("#profBio", "nope");
    await page.click("#profCard button:has-text('Cancel')");
    assert.match(await page.textContent("#profCard"), /I make quiz games/);
    await page.goto(B + "/dashboard");
    await page.waitForSelector("#games .game");
    assert.equal(await page.locator("#mGames, #mStorage").count(), 0, "Nutzung nicht doppelt im Dashboard");
    assert.ok(await page.locator(`a[href="/account#plan"]`).count() >= 1, "Weg zu Plan & Nutzung");
    assert.equal(await page.locator("#usageTip").count(), 1, "Nutzung als Info beim Überfahren");
    assert.match(await page.textContent("#usageTip"), /Get Boost with Pro/); assert.doesNotMatch(await page.textContent("#usageTip"), /null/);
    assert.match(await page.textContent("#planTerm"), /^Pro: .*\$9\/month/, "Free: Anreiz für Pro");
    await page.click("#comparePlans");
    await page.waitForSelector("#plansDlg[open]");
    assert.deepEqual(await page.locator("#plansDlg tr:first-child + tr td").allTextContents(), ["Price", "Free", "$9/month"], "Preis nur in der Pro-Spalte");
    await page.keyboard.press("Escape");
    await page.goto(B + "/u/anna_games");
    await page.waitForSelector("h1#name");
    assert.equal(await page.locator('a[href="/account#profile"]').count(), 1, "Bearbeiten nur über das Konto");
    assert.equal(await page.locator("#editHandle").count(), 0);
    assert.match(await page.textContent(".ggrid"), /Pinned/);
    assert.doesNotMatch(await page.textContent("#root"), /\bnull\b|\bundefined\b/);
    // Kopfzeile sieht auf der Profilseite aus wie überall (Seiten-CSS darf die Navigation nicht umstylen)
    const navLook = () => page.evaluate(() => { const l = document.querySelector("nav.top .links"), a = l.querySelector("a.link"), s = getComputedStyle(a);
      return { gap: getComputedStyle(l).gap, margin: getComputedStyle(l).marginTop, border: s.borderTopWidth, pad: s.padding, top: Math.round(l.getBoundingClientRect().top) }; });
    const onProfile = await navLook();
    await page.goto(B + "/discover"); await page.waitForSelector("nav.top .links a.link");
    assert.deepEqual(onProfile, await navLook(), "Navigation auf /u/ wie auf /discover");
    await page.goto(B + "/dashboard"); await page.waitForSelector("nav.top .links a.link");
    assert.deepEqual(onProfile, await navLook(), "Navigation im Dashboard wie auf /discover");
    // Ohne Benutzername auf einer Spielseite: kein eigenes Formular, Link ins Konto und danach zurück
    const ch = await login("cara@example.com");
    const ctx2 = await browser.newContext();
    await ctx2.addCookies([{ name: "sid", value: ch.cookie.split("=")[1], url: B }]);
    const p2 = await ctx2.newPage();
    p2.on("pageerror", (e) => errors.push(e.message));
    await p2.goto(`${B}/games/${g1}`);
    await p2.waitForSelector('a[href^="/account?back="]');
    assert.equal(await p2.locator("#handle").count(), 0, "kein zweiter Ort für den Benutzernamen");
    await p2.click('a[href^="/account?back="]');
    await p2.waitForSelector("#profHandle");
    await p2.fill("#profHandle", "cara_c");
    await p2.click("#profCard button[type=submit]");
    await p2.waitForURL(new RegExp(`/games/${g1}#comments$`));
    // Profil ohne Text und ohne Links: beides weglassen, vor allem kein "null" (replaceChildren(null))
    await p2.goto(B + "/u/cara_c"); await p2.waitForSelector("h1#name");
    assert.doesNotMatch(await p2.textContent("#root"), /\bnull\b|\bundefined\b/, "kein null/undefined im leeren Profil");
    assert.equal(await p2.locator("#links").count(), 0);
    assert.equal(await p2.isVisible("#bio"), false);
    assert.deepEqual(errors, []);
    ok("Oberfläche: Konto mit allen Abschnitten, Nutzung nur im Konto, Profilseite verlinkt aufs Konto");
    console.log("\nAlle Kontoseiten-Tests bestanden.");
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
