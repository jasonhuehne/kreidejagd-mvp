// Handyspiele: Viewport wird eingesetzt, Hostjam-Leiste schrumpft am Handy zur Plakette, fertige Bausteine
// sind touch-tauglich (16-px-Felder, Bestenliste eingeklappt), SDK-Helfer device / orientation / fullscreen,
// Sandbox erlaubt Ausrichtung festhalten. Anleitung und /developers erklären Handyspiele.
// Start: node test/handy.js
"use strict";
const { chromium, devices } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);

const GAME = (head) => `<!doctype html><html><head>${head}<title>Phone test</title></head><body style="margin:0;background:#1d2330;color:#eee">
<header>Top</header><button id="go">Go</button><script>
  window.ready = (async () => {
    window.room = await Multiplayer.join();
    window.chat = Multiplayer.chatBox(room);
    await Multiplayer.leaderboardBox("main", { ui: { leaderboard: { show: "always" } } });
    if (location.hash === "#land") Multiplayer.orientation("landscape");
    return true;
  })();
</script></body></html>`;

(async () => {
  const port = require("./port")();
  const B = `http://localhost:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "handy-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (x) => String(x).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "handy@example.com" }) })).json();
    const r = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const upload = async (html) => {
      const g = await (await fetch(B + "/api/games", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: html })).json();
      assert.equal(g.status, "active", JSON.stringify(g));
      return g;
    };

    // ---------- Viewport ----------
    const bare = await upload(GAME(""));
    const own = await upload(GAME(`<meta name="viewport" content="width=600">`));
    const res = await fetch(bare.url);
    const html = await res.text();
    assert.equal((html.match(/name="viewport"/g) || []).length, 1, "Viewport genau einmal");
    assert.ok(/<head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/.test(html), "Viewport im <head>, nicht im <header>");
    assert.ok(/<header>Top<\/header>/.test(html), "<header> bleibt unangetastet");
    assert.ok(res.headers.get("content-security-policy").includes("allow-orientation-lock"), "Sandbox erlaubt Ausrichtung festhalten");
    const ownHtml = await (await fetch(own.url)).text();
    assert.equal((ownHtml.match(/name="viewport"/g) || []).length, 1, "eigener Viewport bleibt, keiner dazu");
    assert.ok(ownHtml.includes('content="width=600"'));
    ok("Viewport: fehlt er, setzt die Plattform ihn ein (im <head>, nicht im <header>); ein eigener bleibt");

    // ---------- Handy hochkant ----------
    const phone = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
    phone.on("pageerror", (e) => errors.push("phone: " + e.message));
    await phone.goto(bare.url);
    await phone.evaluate(() => window.ready);
    assert.equal(await phone.evaluate(() => innerWidth), 390, "Handy-Breite statt 980-px-Desktopseite");
    const dev = await phone.evaluate(() => ({ ...Object.fromEntries(Object.keys(Multiplayer.device).map((k) => [k, Multiplayer.device[k]])) }));
    assert.equal(dev.touch, true); assert.equal(dev.phone, true); assert.equal(dev.ios, true); assert.equal(dev.landscape, false); assert.equal(dev.canVibrate, false);
    ok("Multiplayer.device erkennt Touch-Handy (iPhone, hochkant, ohne Vibration)");

    const bar = (p) => p.evaluate(() => {
      const r = document.getElementById("__hostbar").shadowRoot;
      const vis = (sel) => { const e = r.querySelector(sel); return !!e && getComputedStyle(e).display !== "none"; };
      const box = r.querySelector(".bar").getBoundingClientRect();
      return { compact: r.querySelector(".bar").classList.contains("compact"), brand: vis(".brand"), more: vis(".more"), report: vis(".report"), invite: vis(".invite"), fs: vis(".fs"), width: box.width };
    });
    let b = await bar(phone);
    assert.ok(b.compact && b.brand && b.more && !b.report && !b.invite, JSON.stringify(b));
    assert.ok(b.width < 170, "Plakette ist schmal: " + b.width);
    await phone.evaluate(() => document.getElementById("__hostbar").shadowRoot.querySelector(".more").click());
    b = await bar(phone);
    assert.ok(b.report && b.invite && b.fs, "aufgeklappt: Report, Einladen, Vollbild " + JSON.stringify(b));
    await phone.mouse.click(30, 300); // daneben tippen klappt zu
    b = await bar(phone);
    assert.ok(!b.report, "klappt beim Tippen daneben wieder zu");
    ok("Leiste am Handy: kleine Plakette (Hostjam + ⋯), Menü mit Report/Einladen/Vollbild klappt auf und zu");

    const ui = await phone.evaluate(() => {
      const c = document.getElementById("__mp_chat").shadowRoot;
      const lb = document.getElementById("__mp_lb_main").shadowRoot.querySelector(".corner");
      return { input: getComputedStyle(c.querySelector("input")).fontSize, send: c.querySelector("button").getBoundingClientRect().height || parseFloat(getComputedStyle(c.querySelector("button")).minHeight), folded: lb.classList.contains("folded") };
    });
    assert.equal(ui.input, "16px", "Chatfeld 16 px: kein Hineinzoomen am iPhone");
    assert.ok(ui.send >= 44, "Senden-Knopf groß genug: " + ui.send);
    assert.ok(ui.folded, "Bestenliste startet am Handy eingeklappt");
    await phone.evaluate(() => document.getElementById("__mp_lb_main").shadowRoot.querySelector(".corner .top h2").click());
    assert.ok(!(await phone.evaluate(() => document.getElementById("__mp_lb_main").shadowRoot.querySelector(".corner").classList.contains("folded"))), "Antippen klappt auf");
    ok("Fertige Bausteine: 16-px-Felder, Tippflächen ab 44 px, Bestenliste am Handy eingeklappt und per Tippen auf");

    // ---------- Ausrichtung ----------
    const turnShown = (p) => p.evaluate(() => { const h = document.getElementById("__mp_turn"); return !!h && h.style.display !== "none" && /sideways/.test(h.shadowRoot.textContent); });
    const upright = await (await browser.newContext({ ...devices["Pixel 7"] })).newPage();
    upright.on("pageerror", (e) => errors.push("pixel: " + e.message));
    await upright.goto(bare.url + "#land");
    await upright.evaluate(() => window.ready);
    assert.ok(await turnShown(upright), "hochkant: Hinweis zum Drehen");
    await upright.setViewportSize({ width: 915, height: 412 });
    await upright.waitForFunction(() => document.getElementById("__mp_turn").style.display === "none");
    await upright.evaluate(() => Multiplayer.orientation(null));
    await upright.setViewportSize({ width: 412, height: 915 });
    await upright.waitForTimeout(200);
    assert.ok(!(await turnShown(upright)), "orientation(null) schaltet ab");
    const desk = await (await browser.newContext({ viewport: { width: 500, height: 800 } })).newPage();
    await desk.goto(bare.url + "#land");
    await desk.evaluate(() => window.ready);
    assert.ok(!(await turnShown(desk)), "kein Dreh-Hinweis am Computer");
    b = await bar(desk);
    assert.ok(b.compact && !b.fs, "schmales Fenster am Computer: Plakette, aber kein Vollbild-Knopf");
    ok("Multiplayer.orientation: Dreh-Hinweis nur auf Touch-Geräten in falscher Lage, verschwindet beim Drehen");

    // ---------- Computer: volle Leiste ----------
    const laptop = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await laptop.goto(bare.url);
    await laptop.evaluate(() => window.ready);
    b = await bar(laptop);
    assert.ok(!b.compact && b.report && b.invite && !b.more && !b.fs, JSON.stringify(b));
    assert.ok(!(await laptop.evaluate(() => document.getElementById("__mp_lb_main").shadowRoot.querySelector(".corner").classList.contains("folded"))), "am Computer offen");
    assert.equal(await laptop.evaluate(() => Multiplayer.device.touch), false);
    ok("Computer: volle Leiste wie bisher, Bestenliste offen");

    // ---------- Doku ----------
    const guide = await (await fetch(B + "/guide.md")).text();
    for (const s of ["## Phones", "pointerdown", "100dvh", "font-size: 16px", "Multiplayer.orientation(\"landscape\")", "Multiplayer.fullscreen()", "Multiplayer.device"]) assert.ok(guide.includes(s), "Anleitung: " + s);
    const devPage = await (await fetch(B + "/developers")).text();
    assert.ok(devPage.includes('id="phones"') && devPage.includes("Multiplayer.orientation"), "/developers: Abschnitt Phone games");
    ok("Anleitung (get_game_guide) und /developers erklären Handyspiele");

    assert.deepEqual(errors, []);
    console.log("\nAlle Handy-Tests bestanden.");
  } finally {
    await browser.close();
    srv.kill();
  }
})().catch((e) => { console.error(e); process.exit(1); });
