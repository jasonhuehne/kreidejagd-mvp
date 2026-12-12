// Einspruch und Melde-Alarm: Ersteller erfahren per Mail und im Dashboard, warum ein Spiel offline ist, und können
// einmal pro Entscheidung Einspruch einlegen. Admins (ADMIN_EMAILS) bekommen Meldungen, Offline-Nahmen und Einsprüche per Mail.
// Start: node test/einspruch.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };

async function startServer(dataDir, env = {}) {
  for (let i = 0; ; i++) { // zufälliger Port kann belegt sein: dann mit neuem Port noch einmal
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

(async () => {
  let srv, browser;
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "einspruch-"));
    const s = createStore(dataDir);
    const old = Date.now() - 3 * 86400000;
    s.createUser({ id: "u_admin", email: "boss@example.com", role: "user", plan: "free", createdAt: old });
    s.createUser({ id: "u_o", email: "owner@example.com", role: "user", plan: "free", createdAt: old });
    for (let i = 0; i < 6; i++) s.createUser({ id: "u_r" + i, email: `r${i}@example.com`, role: "user", plan: "free", createdAt: old });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir, { ADMIN_EMAILS: "boss@example.com" }));
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { ...J, cookie: v.headers.get("set-cookie").split(";")[0] };
    };
    const ah = await login("boss@example.com"), oh = await login("owner@example.com");
    const mails = async (kind) => (await (await fetch(B + "/api/admin/mails" + (kind ? "?kind=" + kind : ""), { headers: ah })).json()).mails;
    const mine = async (id) => (await (await fetch(B + "/api/games", { headers: oh })).json()).games.find(g => g.id === id);
    const up = async (t) => (await (await fetch(B + "/api/games", { method: "POST", headers: { ...oh, "content-type": "text/html" }, body: `<!doctype html><title>${t}</title><p>${t}</p>` })).json()).id;

    // ---------- Meldungen: Admin-Mail, automatisch offline, Ersteller-Mail ----------
    const g1 = await up("Reported Game");
    const reporters = [];
    for (let i = 0; i < 5; i++) reporters.push(await login(`r${i}@example.com`));
    for (const rh of reporters) await fetch(`${B}/api/report/${g1}`, { method: "POST", headers: rh, body: JSON.stringify({ reason: "other", text: "bad" }) });
    let g = await mine(g1);
    assert.equal(g.status, "review");
    assert.equal(g.moderation.by, "reports");
    assert.equal(g.moderation.canAppeal, true);
    let m = await mails();
    assert.ok(m.some(x => x.kind === "admin-alert" && x.to === "boss@example.com" && /Game reported/.test(x.subject)), "Admin-Mail bei Meldungen");
    assert.ok(m.some(x => x.kind === "admin-alert" && /taken offline/.test(x.subject)), "Admin-Mail bei Offline");
    assert.ok(m.some(x => x.kind === "moderation" && x.to === "owner@example.com" && /offline for now/.test(x.subject)), "Ersteller-Mail bei Offline");
    ok("Meldungen: Admins per Mail alarmiert, Ersteller erfährt per Mail und im Dashboard, warum");

    // ---------- Einspruch ----------
    let r = await fetch(`${B}/api/games/${g1}/appeal`, { method: "POST", headers: oh, body: JSON.stringify({ text: "no" }) });
    assert.equal(r.status, 400, "zu kurz");
    r = await fetch(`${B}/api/games/${g1}/appeal`, { method: "POST", headers: oh, body: JSON.stringify({ text: "This is a quiz about history, nothing bad in it." }) });
    assert.equal(r.status, 200);
    g = await r.json();
    assert.equal(g.moderation.appeal.status, "open"); assert.equal(g.moderation.canAppeal, false);
    r = await fetch(`${B}/api/games/${g1}/appeal`, { method: "POST", headers: oh, body: JSON.stringify({ text: "Please look again, it is fine." }) });
    assert.equal(r.status, 409, "nur einmal pro Entscheidung");
    assert.ok((await mails("admin-alert")).some(x => /New appeal/.test(x.subject)), "Admin-Mail bei Einspruch");
    const notes = (await (await fetch(B + "/api/admin/notifications", { headers: ah })).json()).notifications;
    assert.ok(notes.some(n => n.kind === "appeal" && n.gameId === g1));
    const ag = (await (await fetch(B + "/api/admin/games", { headers: ah })).json()).games.find(x => x.id === g1);
    assert.equal(ag.appeal.status, "open"); assert.match(ag.appeal.text, /quiz about history/);
    // Admin nimmt an: online, Einspruch angenommen, Mail an Ersteller
    r = await fetch(`${B}/api/admin/games/${g1}`, { method: "POST", headers: ah, body: JSON.stringify({ action: "approve", note: "Sorry, all good." }) });
    assert.equal(r.status, 200);
    g = await mine(g1);
    assert.equal(g.status, "active"); assert.equal(g.moderation, undefined);
    assert.ok((await mails("moderation")).some(x => /appeal .* was accepted/.test(x.subject)));
    ok("Einspruch: einmal pro Entscheidung, Admin sieht ihn, Annahme bringt das Spiel zurück und informiert per Mail");

    // Sperre durch Admin mit Grund, Einspruch, Ablehnung
    const g2 = await up("Blocked Game");
    await fetch(`${B}/api/admin/games/${g2}`, { method: "POST", headers: ah, body: JSON.stringify({ action: "block", note: "Phishing form" }) });
    g = await mine(g2);
    assert.equal(g.moderation.by, "team"); assert.equal(g.moderation.note, "Phishing form");
    assert.ok((await mails("moderation")).some(x => x.to === "owner@example.com" && /was removed/.test(x.subject)));
    await fetch(`${B}/api/games/${g2}/appeal`, { method: "POST", headers: oh, body: JSON.stringify({ text: "The form is a fake shop in my game, it sends nothing." }) });
    await fetch(`${B}/api/admin/games/${g2}`, { method: "POST", headers: ah, body: JSON.stringify({ action: "block", note: "It asks for real passwords." }) });
    g = await mine(g2);
    assert.equal(g.status, "blocked"); assert.equal(g.moderation.appeal.status, "rejected"); assert.equal(g.moderation.canAppeal, false, "abgelehnt: kein zweiter Einspruch");
    assert.ok((await mails("moderation")).some(x => /was declined/.test(x.subject)));
    ok("Sperre: Grund an den Ersteller, Einspruch abgelehnt bleibt endgültig für diese Entscheidung");

    // Admin-Mails abschaltbar
    await fetch(B + "/api/admin/settings", { method: "PUT", headers: ah, body: JSON.stringify({ emailAdmins: false }) });
    const before = (await mails("admin-alert")).length;
    const g3 = await up("Third");
    for (const rh of reporters.slice(0, 4)) { await fetch(`${B}/api/report/${g3}`, { method: "POST", headers: rh, body: JSON.stringify({ reason: "other", text: "x" }) }); }
    assert.equal((await mails("admin-alert")).length, before, "keine Admin-Mail, wenn abgeschaltet");
    ok("Admin-Mails lassen sich unter Rules abschalten");

    // ---------- Dashboard ----------
    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const ctx = await browser.newContext();
    await ctx.addCookies([{ name: "sid", value: oh.cookie.split("=")[1], url: B }]);
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    const g4 = await up("Fourth");
    await fetch(`${B}/api/admin/games/${g4}`, { method: "POST", headers: ah, body: JSON.stringify({ action: "block", note: "Test reason" }) });
    await page.goto(B + "/dashboard");
    await page.waitForSelector("#games .game");
    const card = page.locator(".game", { has: page.locator(`a.link:has-text("${g4}")`) });
    assert.match(await card.textContent(), /Why it was removed[\s\S]*Test reason/);
    await card.getByRole("button", { name: "Appeal" }).click();
    await page.fill("#uiInput", "This is my own drawing, please check again.");
    await page.click("#uiOk");
    await page.waitForFunction(() => /You appealed/.test(document.body.textContent));
    assert.deepEqual(errors, []);
    ok("Dashboard: Grund sichtbar, Einspruch per Knopf, danach Status statt Knopf");
    console.log("\nAlle Einspruch-Tests bestanden.");
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
