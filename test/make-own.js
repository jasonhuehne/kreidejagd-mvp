// "Make your own" (Beta-Optimierung 2026-12-12): Knopf im Spiel und auf der Spielseite führt zu /make mit fertigem Prompt.
// Ausblenden pro Spiel auf der Edit-Seite, nur mit Pro (Free sieht den Schalter ausgegraut mit Pro-Schloss).
// Start: node test/make-own.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };
const GAME = (t) => `<!doctype html><title>${t}</title><meta name="description" content="Guess the word before your friends do."><body><h1>${t}</h1><script>Multiplayer.join().then(r => Multiplayer.lobby(r));</script></body>`;

async function startServer(dataDir) {
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

(async () => {
  let srv, browser;
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "make-own-"));
    const s = createStore(dataDir);
    const t = Date.now() - 2 * 86400000;
    s.createUser({ id: "u_p", email: "pia@example.com", role: "user", plan: "pro", handle: "pia", createdAt: t });
    s.createUser({ id: "u_o", email: "otto@example.com", role: "user", plan: "free", handle: "otto", createdAt: t });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    const pia = await login("pia@example.com"), otto = await login("otto@example.com");
    const call = (h, method, p, body) => fetch(B + p, { method, headers: { ...h, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const upload = async (h, title, vis = "public") => { const r = await fetch(B + `/api/games?visibility=${vis}`, { method: "POST", headers: { ...h, "content-type": "text/html" }, body: GAME(title) }); assert.equal(r.status, 201); return r.json(); };
    const pg = await upload(pia, "Word Rush"), og = await upload(otto, "Otto Quiz");

    // ---------- Standard: überall sichtbar ----------
    const hostInfo = async (g) => JSON.parse((await (await fetch(g.url)).text()).match(/window\.HOST_INFO=(\{.*?\});<\/script>/)[1]);
    assert.equal((await hostInfo(og)).make, `${B}/make?game=${og.id}`);
    assert.equal((await (await fetch(B + `/api/page/game/${og.id}`)).json()).make, `${B}/make?game=${og.id}`);
    ok("Make your own im Spiel (HOST_INFO) und auf der Spielseite");

    // ---------- Ausblenden nur mit Pro ----------
    let r = await call(otto, "PATCH", `/api/games/${og.id}`, { hideBanner: true });
    assert.equal(r.status, 403, "Free darf nicht ausblenden");
    r = await call(pia, "PATCH", `/api/games/${pg.id}`, { hideBanner: true });
    assert.equal(r.status, 200);
    const pv = await r.json();
    assert.equal(pv.makeOwn, false); assert.equal(pv.banner, false); assert.equal(pv.hideBanner, true);
    const hi = await hostInfo(pg);
    assert.equal(hi.make, undefined, "im Spiel weg"); assert.equal(hi.page, undefined, "Like weg"); assert.equal(hi.banner, false);
    assert.ok(hi.report, "Report bleibt");
    assert.equal((await hostInfo(og)).banner, undefined, "Free: Banner da");
    assert.equal((await (await fetch(B + `/api/page/game/${pg.id}`)).json()).make, undefined, "auf der Spielseite weg");
    assert.equal((await call(otto, "PATCH", `/api/games/${og.id}`, { hideBanner: false })).status, 200, "Einblenden geht immer");
    // alter Feldname geht weiter (gleiche Bedeutung)
    assert.equal((await call(otto, "PATCH", `/api/games/${og.id}`, { hideMakeYourOwn: true })).status, 403);
    ok("Banner ausblenden: Free 403, Pro blendet im Spiel (Hosted with, Make your own, Like) und auf der Seite aus, Report bleibt");

    // ---------- /api/make: privat verrät keinen Link ----------
    const priv = await upload(pia, "Secret Game", "private");
    const pm = await (await fetch(B + `/api/make/${priv.id}`)).json();
    assert.equal(pm.url, null); assert.equal(pm.description, "");
    assert.equal((await fetch(B + "/api/make/nope00")).status, 404);
    ok("/api/make: privat ohne Link/Beschreibung, unbekannt 404");

    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const ctxFor = async (h) => { const c = await browser.newContext(); const [name, value] = h.cookie.split("="); await c.addCookies([{ name, value, url: B }]); return c; };
    const errors = [];

    // ---------- Seite /make mit Prompt ----------
    const anon = await (await browser.newContext()).newPage(); anon.on("pageerror", (e) => errors.push(e.message));
    await anon.goto(B + `/make?game=${og.id}`);
    await anon.waitForFunction(() => /Otto Quiz/.test(document.getElementById("prompt").value));
    const prompt = await anon.inputValue("#prompt");
    assert.ok(/multiplayer browser game like “Otto Quiz”/.test(prompt) && /Guess the word/.test(prompt), prompt);
    assert.ok((await anon.getAttribute("#openClaude", "href")).startsWith("https://claude.ai/new?q=Build%20me"));
    ok("/make baut den Prompt aus dem Spiel, Open in Claude/ChatGPT");

    // ---------- Leiste im Spiel ----------
    await anon.goto(og.url);
    await anon.waitForFunction(() => { const h = document.getElementById("__hostbar"); return h && !h.shadowRoot.querySelector(".make").hidden; });
    assert.equal(await anon.evaluate(() => document.getElementById("__hostbar").shadowRoot.querySelector(".make").href), `${B}/make?game=${og.id}`);
    await anon.goto(pg.url);
    await anon.waitForFunction(() => document.getElementById("__hostbar"));
    assert.ok(await anon.evaluate(() => document.getElementById("__hostbar").shadowRoot.querySelector(".make").hidden), "ausgeblendet");
    ok("Leiste: ✦ Host your own game (ausgeblendet bei Pro-Schalter)");

    // ---------- Kontrast (Jason 2026-12-19): dunkle Leiste auf dunklem Spiel, helle auf hellem, auch über einem Canvas ----------
    const themed = async (title, body) => {
      const r = await fetch(B + `/api/games?visibility=public&title=${encodeURIComponent(title)}`, { method: "POST", headers: { ...otto, "content-type": "text/html" }, body: `<!doctype html><title>${title}</title>${body}` });
      assert.equal(r.status, 201); const g = await r.json();
      await anon.goto(g.url); await anon.waitForFunction(() => document.getElementById("__hostbar"));
      await anon.waitForTimeout(150);
      return anon.evaluate(() => document.getElementById("__hostbar").shadowRoot.querySelector(".bar").classList.contains("dark"));
    };
    assert.equal(await themed("Dark Game", `<body style="margin:0;background:#101418"><h1 style="color:#fff">Night</h1></body>`), true, "dunkles Spiel → dunkle Leiste");
    assert.equal(await themed("Light Game", `<body style="margin:0;background:#fafafa"><h1>Day</h1></body>`), false, "helles Spiel → helle Leiste");
    assert.equal(await themed("Canvas Game", `<body style="margin:0;background:#fff"><canvas id="c" width="200" height="100" style="position:fixed;inset:0;width:100vw;height:100vh"></canvas><script>const x=document.getElementById("c").getContext("2d");x.fillStyle="#0a0a20";x.fillRect(0,0,200,100);</script></body>`), true, "dunkler Canvas → dunkle Leiste");
    ok("Leiste passt Schriftfarbe/Hintergrund an den Untergrund an");

    // ---------- Spielseite ----------
    await anon.goto(og.page);
    await anon.waitForSelector("#make:not([hidden])");
    await anon.goto(pg.page);
    await anon.waitForSelector("#play[href]");
    assert.ok(await anon.isHidden("#make"));
    // Angemeldete mit eigenem Spiel sehen den Hinweis nicht mehr (Jason 2026-12-19), Abgemeldete und Neue schon
    assert.equal((await (await call(otto, "GET", `/api/page/game/${og.id}`)).json()).viewer.newcomer, false);
    assert.equal((await (await fetch(B + `/api/page/game/${og.id}`)).json()).viewer.newcomer, true);
    const ov = await (await ctxFor(otto)).newPage();
    await ov.goto(og.page); await ov.waitForSelector("#play[href]");
    assert.ok(await ov.isHidden("#make"), "Ersteller mit Spielen sehen keinen Make-Hinweis");
    await ov.close();
    ok("Spielseite: Knopf nur wenn nicht ausgeblendet, und nur für Abgemeldete und Neue");

    // ---------- Edit-Seite: Free ausgegraut mit Pro-Schloss, Pro schaltet ----------
    const op = await (await ctxFor(otto)).newPage(); op.on("pageerror", (e) => errors.push(e.message));
    await op.goto(B + `/games/${og.id}/edit`);
    await op.waitForSelector("#banner #bannerOn");
    assert.ok(await op.isDisabled("#bannerOn") && await op.isChecked("#bannerOn"), "Free: an und gesperrt");
    assert.match(await op.textContent("#banner .pro-lock"), /Remove Hostjam banner/, "Pro-Schloss");
    const pp = await (await ctxFor(pia)).newPage(); pp.on("pageerror", (e) => errors.push(e.message));
    await pp.goto(B + `/games/${pg.id}/edit`);
    await pp.waitForSelector("#banner #bannerOn");
    assert.ok(await pp.isEnabled("#bannerOn") && !(await pp.isChecked("#bannerOn")), "Pro: aus, schaltbar");
    await pp.check("#bannerOn");
    await pp.waitForFunction(() => /is shown/.test(document.getElementById("toasts").textContent));
    assert.equal((await (await fetch(B + `/api/page/game/${pg.id}`)).json()).make, `${B}/make?game=${pg.id}`);
    ok("Edit-Seite: Free ausgegraut mit Pro-Schloss, Pro schaltet ein/aus");

    // ---------- Banner im Spiel: groß bei Free, ausgeblendet nur noch Report ----------
    const shadowText = (pg2) => pg2.evaluate(() => { const r = document.getElementById("__hostbar").shadowRoot; return { cls: r.querySelector(".bar").className, brand: !r.querySelector(".brand").hidden, text: r.querySelector(".bar").innerText }; });
    const gpFree = await anon.context().newPage(); await gpFree.goto(og.url); await gpFree.waitForSelector("#__hostbar");
    let bar = await shadowText(gpFree);
    assert.match(bar.cls, /banner/); assert.ok(bar.brand); assert.match(bar.text, /Hosted with Hostjam/);
    await call(pia, "PATCH", `/api/games/${pg.id}`, { hideBanner: true });
    const gpPro = await anon.context().newPage(); await gpPro.goto(pg.url); await gpPro.waitForSelector("#__hostbar");
    bar = await shadowText(gpPro);
    assert.doesNotMatch(bar.cls, /banner/); assert.ok(!bar.brand); assert.doesNotMatch(bar.text, /Hosted with|Host your own game|Like/); assert.match(bar.text, /Report/);
    ok("Spiel: Free großer Banner, Pro ausgeblendet = nur Report");

    assert.deepEqual(errors, [], "keine Skriptfehler");
    console.log("\nAlle Make-your-own-Tests bestanden.");
  } catch (e) {
    console.error("✗", e && e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
