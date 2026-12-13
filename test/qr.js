// QR-Code zum Mitspielen (Beta-Optimierung 2026-12-12): eigener Encoder public/qr.js,
// im Spiel (Einladen-Popup der Leiste, Lobby), im Dashboard-Menü, nach dem Veröffentlichen und auf der Spielseite.
// Start: node test/qr.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");
const QR = require("../public/qr.js");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };
const GAME = "<!doctype html><title>Quiz Night</title><body><h1>Quiz</h1><script>Multiplayer.join().then(r => Multiplayer.lobby(r));</script></body>";

async function startServer(dataDir) {
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

// Suchmuster (7×7) an drei Ecken prüfen
function finderAt(m, r0, c0) {
  for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
    const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
    if (m[r0 + r][c0 + c] !== (ring !== 2)) return false;
  }
  return true;
}

(async () => {
  let srv, browser;
  try {
    // ---------- Encoder ----------
    for (const [text, size] of [["hi", 21], ["https://abc123.hostjam.gg/?room=QWERTYZ", 29], ["x".repeat(1200), 133]]) {
      const m = QR.matrix(text);
      assert.equal(m.length, size, `Größe für ${text.length} Zeichen`);
      assert.ok(finderAt(m, 0, 0) && finderAt(m, 0, size - 7) && finderAt(m, size - 7, 0), "Suchmuster");
    }
    const svg = QR.svg("https://example.com/g/x/", { title: "QR <code>" });
    const n = QR.matrix("https://example.com/g/x/").length + 8;
    assert.ok(svg.startsWith("<svg ") && svg.includes(`viewBox="0 0 ${n} ${n}"`), "4 Module Rand");
    assert.ok(svg.includes("QR &lt;code&gt;"), "Titel escaped");
    ok("Encoder: Größen, Suchmuster, SVG");

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qr-"));
    const s = createStore(dataDir);
    s.createUser({ id: "u_p", email: "pia@example.com", role: "user", plan: "free", handle: "pia", createdAt: Date.now() - 2 * 86400000 });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email: "pia@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = v.headers.get("set-cookie").split(";")[0];
    let r = await fetch(B + "/api/games?title=Quiz%20Night&visibility=public", { method: "POST", headers: { cookie, "x-requested-with": "app", "content-type": "text/html" }, body: GAME });
    assert.equal(r.status, 201);
    const game = await r.json();

    // ---------- Spiel bekommt qr.js ----------
    const html = await (await fetch(game.url)).text();
    assert.ok(html.includes('<script src="/qr.js"></script>'), "qr.js im Spiel");
    r = await fetch(new URL("/qr.js", game.url));
    assert.equal(r.status, 200);
    ok("Spiel lädt /qr.js");

    const { chromium } = require("playwright");
    browser = await chromium.launch();
    const ctx = await browser.newContext();
    const [name, value] = cookie.split("=");
    await ctx.addCookies([{ name, value, url: B }]);
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));

    // ---------- Im Spiel: Einladen-Popup und Lobby ----------
    await page.goto(game.url);
    await page.waitForFunction(() => { const h = document.getElementById("__hostbar"); return h && !h.shadowRoot.querySelector("button").hidden; }, null, { timeout: 15000 });
    await page.evaluate(() => document.getElementById("__hostbar").shadowRoot.querySelector("button").click());
    await page.waitForFunction(() => { const r = document.getElementById("__hostbar").shadowRoot; return r.querySelector(".pop.open") && r.querySelector(".qr svg"); });
    assert.ok(await page.evaluate(() => document.getElementById("__hostbar").shadowRoot.querySelector(".pop input").value.includes("/g/")), "Link im Popup");
    ok("Leiste: Invite players zeigt QR-Code und Link");
    const lobbyQr = await page.evaluate(async () => {
      const host = [...document.querySelectorAll("body > div")].find(d => d.shadowRoot && d.shadowRoot.querySelector('[part~="qr"]'));
      const btn = host.shadowRoot.querySelector('button[part~="qr"]'); btn.click();
      await new Promise(r => setTimeout(r, 50));
      return !!host.shadowRoot.querySelector('div[part="qr"] svg');
    });
    assert.ok(lobbyQr, "Lobby zeigt QR nach Klick");
    ok("Lobby: QR-Knopf neben Copy invite link");

    // ---------- Dashboard Share ----------
    await page.goto(B + "/dashboard");
    await page.waitForSelector(".game .actions .share");
    assert.equal(await page.locator(".game .menu .qr").count(), 0, "kein QR mehr im ⋯-Menü");
    await page.click(".game .actions .share");
    await page.waitForSelector("dialog.qr-dlg[open] .qr-box svg");
    assert.equal((await page.textContent("dialog.qr-dlg .qr-url")).trim(), game.url);
    assert.ok(await page.isVisible("dialog.qr-dlg .qr-copy"), "Copy link unter dem QR-Code");
    await page.click("dialog.qr-dlg button:has-text('Close')");
    ok("Dashboard: Share öffnet QR-Code, darunter Link + Copy link");

    // ---------- Spielseite ----------
    await page.goto(game.page);
    assert.equal(await page.locator("#qr").count(), 0, "kein eigener QR-Knopf");
    await page.click("#share");
    await page.waitForSelector("dialog.qr-dlg[open] .qr-box svg");
    ok("Spielseite: QR code");

    assert.deepEqual(errors, [], "keine Skriptfehler");
    console.log("\nAlle QR-Tests bestanden.");
  } catch (e) {
    console.error("✗", e && e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
