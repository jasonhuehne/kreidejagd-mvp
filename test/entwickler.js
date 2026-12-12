// Entwickler-Doku (/developers) und Preise: alle Zahlen kommen aus lib/limits.js, keine Seite hat Preise oder Grenzen fest im HTML.
// Start: node test/entwickler.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { PLANS, PRICES, priceText } = require("../lib/limits");

const ok = (m) => console.log("✓", m);
const ROOT = path.join(__dirname, "..");

(async () => {
  let srv, browser;
  try {
    // ---------- Keine festen Preise im Code ----------
    const price = priceText();
    assert.equal(price.both, `$${PRICES.pro.monthly}/month or $${PRICES.pro.yearly}/year`);
    const files = ["public", "views"].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => /\.(html|js)$/.test(f)).map((f) => path.join(d, f)));
    for (const f of files) {
      const t = fs.readFileSync(path.join(ROOT, f), "utf8");
      assert.ok(!/\$\d+\s*\/\s*(month|year)|Yearly · \$\d/.test(t), `${f}: Preis steht fest im Code`);
    }
    ok("Kein Preis fest in public/ oder views/; Quelle ist PRICES in lib/limits.js");

    // ---------- Server ----------
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-docs-"));
    let port;
    for (let i = 0; ; i++) {
      port = require("./port")();
      srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
      const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
      if (up) break;
      if (i >= 3) throw new Error("Server startet nicht");
    }
    const B = `http://localhost:${port}`;

    const plans = await (await fetch(B + "/api/plans")).json();
    assert.deepEqual(plans.prices, price);
    assert.equal(plans.plans.free.maxMessageBytes, PLANS.free.relay.maxMessageBytes);
    assert.equal(plans.plans.pro.stateBytes, PLANS.pro.state.maxBytes);
    assert.equal(plans.plans.free.chatChars, PLANS.free.chat.maxChars);
    for (const p of ["/", "/developers"]) {
      const t = await (await fetch(B + p)).text();
      assert.ok(!t.includes("{{PRO_PRICE"), `${p}: Platzhalter nicht ersetzt`);
      assert.ok(t.includes(price.both), `${p}: Preis fehlt`);
    }
    ok("/api/plans liefert Preise und SDK-Grenzen; Startseite und Doku setzen den Preis serverseitig ein");

    // ---------- Seite im Browser ----------
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(B + "/developers");
    await page.waitForSelector("#limitTable tbody tr");
    const ids = await page.$$eval("nav.toc a", (as) => as.map((a) => a.getAttribute("href")));
    for (const id of ids) assert.equal(await page.locator(id).count(), 1, `Abschnitt ${id} fehlt`);
    for (const id of ["#sdk", "#connector", "#skill", "#rest", "#limits", "#state", "#lobby", "#chat", "#leaderboard"]) assert.ok(ids.includes(id), `Inhaltsverzeichnis ohne ${id}`);
    // Zahlen im Text = Werte aus lib/limits.js
    const val = (sel) => page.textContent(sel);
    assert.equal(await val('#messages [data-l="msgsPerSecond"][data-plan="pro"]'), String(PLANS.pro.relay.msgsPerSecond));
    assert.equal(await val('#state [data-l="stateBytes"][data-plan="pro"]'), `${PLANS.pro.state.maxBytes / 1024} KB`);
    assert.equal(await val('#sdk [data-l="maxRoomsPerGame"][data-plan="free"]'), String(PLANS.free.relay.maxRoomsPerGame));
    const rows = await page.$$eval("#limitTable tbody tr", (trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent)));
    const row = (label) => rows.find((r) => r[0] === label);
    assert.deepEqual(row("Players per lobby"), ["Players per lobby", String(PLANS.free.relay.maxPlayersPerRoom), String(PLANS.pro.relay.maxPlayersPerRoom)]);
    assert.equal(row("Lobbies per game at once")[1], String(PLANS.free.relay.maxRoomsPerGame));
    // Code-Beispiele für jeden Baustein
    const code = (await page.$$eval("pre", (ps) => ps.map((p) => p.textContent))).join("\n");
    for (const call of ["Multiplayer.join(", "room.presence(", "room.onPeers(", "room.send(", "room.on(", "room.onHost(", "room.setHost(", "room.setState(", "room.onState(",
      "Multiplayer.lobby(", "room.setLobby(", "Multiplayer.chatBox(", "room.chat.send(", "room.kick(", "room.mute(", "Multiplayer.leaderboard(", "lb.submit(", "lb.top(",
      "Multiplayer.leaderboardBox(", "room.onStatus(", "::part(", "/mcp", "/api/games"]) assert.ok(code.includes(call), `kein Beispiel für ${call}`);
    // Alte Links (#sdk, #connector) springen weiter an die richtige Stelle
    await page.goto(B + "/developers#connector");
    assert.ok(await page.isVisible("#connector h2"));
    assert.deepEqual(errors, []);
    ok("Doku: Inhaltsverzeichnis, Code-Beispiel für jeden Baustein, Zahlen aus lib/limits.js, alte Anker gehen");

    // Seitenleiste: passt in kleine Fenster (eigenes Scrollen), Gruppe des aktuellen Abschnitts offen, aktiver Punkt sichtbar
    await page.setViewportSize({ width: 1280, height: 560 });
    await page.goto(B + "/developers");
    const navBox = await page.evaluate(() => { const n = document.querySelector("nav.toc"); return { h: n.getBoundingClientRect().height, max: innerHeight, oy: getComputedStyle(n).overflowY }; });
    assert.ok(navBox.h <= navBox.max - 30 && navBox.oy === "auto", JSON.stringify(navBox));
    const navState = () => page.evaluate(() => {
      const n = document.querySelector("nav.toc"), a = n.querySelector("a.on"), r = a && a.getBoundingClientRect(), nr = n.getBoundingClientRect();
      return { on: a && a.getAttribute("href"), visible: !!r && r.top >= nr.top - 1 && r.bottom <= nr.bottom + 1 && r.height > 0,
        open: [...n.querySelectorAll("details")].filter((d) => d.open).map((d) => d.querySelector("summary").textContent) };
    });
    for (const id of ["#teams", "#rest", "#lobby"]) {
      await page.evaluate((i) => document.querySelector(i).scrollIntoView(), id);
      await page.waitForFunction((i) => document.querySelector("nav.toc a.on")?.getAttribute("href") === i, id, { timeout: 3000 });
      const st = await navState();
      assert.ok(st.visible, `${id}: aktiver Punkt nicht sichtbar`);
      assert.equal(st.open.length, 1, `${id}: nur die aktuelle Gruppe offen (${st.open})`);
    }
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector("nav.toc a.on")?.getAttribute("href") === "#limits", null, { timeout: 3000 });
    // Eine Gruppe von Hand aufgeklappt bleibt offen
    await page.click("nav.toc details:nth-of-type(3) summary");
    await page.evaluate(() => document.querySelector("#start").scrollIntoView());
    await page.waitForFunction(() => document.querySelector("nav.toc a.on")?.getAttribute("href") === "#start");
    assert.ok(await page.evaluate(() => document.querySelector("nav.toc details:nth-of-type(3)").open));
    assert.deepEqual(errors, []);
    ok("Doku-Seitenleiste: eigenes Scrollen, Gruppen folgen dem Lesen, aktiver Punkt sichtbar, letzter Abschnitt erreichbar");

    // Handy: kein Querscrollen
    const m = await browser.newPage({ viewport: { width: 375, height: 800 } });
    await m.goto(B + "/developers");
    await m.waitForSelector("#limitTable tbody tr");
    assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Seite scrollt quer auf dem Handy");
    ok("Handy: Seite ohne Querscrollen");
    console.log("\nAlle Entwickler-Doku-Tests bestanden.");
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
