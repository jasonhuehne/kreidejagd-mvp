// Keine Sackgassen (Jason 2026-12-14): Jede Plattformseite führt über die Navigation zurück (Logo/Kopfzeile oder ein
// sichtbarer Zurück-Link), Links auf fremde Seiten und auf gehostete Spiele öffnen in einem neuen Tab (die Seite davor
// bleibt offen), interne Links zeigen auf keine 404-Seite.
// Der Test krabbelt die Seiten ab "/" und weiteren Einstiegen (Spiel, Edit-Seite, Testansicht, Admin, Blog, Jam,
// Profil, Join, Connect, Login, Fehlerseite) als Gast und als angemeldeter Admin ab und prüft jeden Link.
// Start: node test/sackgassen.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { createStore } = require("../lib/store");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };
const GAME = "<!doctype html><title>Dead End Test</title><body><h1>Game</h1></body>";
const MAX_PAGES = 120;

async function startServer(dataDir) {
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

// Seiten, die keine Plattformseiten sind (Dateien, API, gehostete Spiele, Abmelde-/Auth-Endpunkte)
const SKIP = /^\/(api|auth|oauth|mcp|g|covers|avatars|fonts|img|\.well-known)(\/|$)|\.(md|xml|txt|svg|png|jpe?g|webp|js|css|json|ico)$/i;

(async () => {
  let srv, browser;
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sackgassen-"));
    const s = createStore(dataDir);
    const t = Date.now() - 2 * 86400000;
    s.createUser({ id: "u_a", email: "ada@example.com", role: "admin", plan: "free", handle: "ada", createdAt: t });
    s.flush();
    await new Promise(r => setTimeout(r, 100));
    let B;
    ({ srv, B } = await startServer(dataDir));
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email: "ada@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const cookie = v.headers.get("set-cookie").split(";")[0];
    const H = { cookie, "x-requested-with": "app" };

    let r = await fetch(B + "/api/games?visibility=public&title=Dead%20End%20Test", { method: "POST", headers: { ...H, "content-type": "text/html" }, body: GAME });
    assert.equal(r.status, 201, "Spiel anlegen");
    const game = await r.json();
    r = await fetch(B + "/api/admin/posts", { method: "POST", headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ title: "Links everywhere", status: "published", body: "Read [the docs](/developers), [our friends](https://example.org/x) and [a game](/games/" + game.id + ")." }) });
    assert.equal(r.status, 201, "Blogartikel anlegen");
    const post = (await r.json()).post;
    const now = Date.now();
    r = await fetch(B + "/api/admin/jams", { method: "POST", headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ title: "Winter Jam", tag: "winterjam", summary: "Make a game", body: "See [itch](https://itch.io).", startsAt: now - 86400000, endsAt: now + 86400000, status: "published" }) });
    assert.equal(r.status, 201, "Jam anlegen");
    const jam = (await r.json()).jam;

    const seeds = ["/", "/discover", "/blog", `/blog/${post.slug}`, "/jams", `/jams/${jam.slug || jam.id}`, "/developers", "/legal", "/legal/privacy", "/legal/imprint", "/legal/terms",
      "/login", "/auth/verify", "/join", "/join/ABCDE", "/connect?req=x", "/report", "/make", `/games/${game.id}`, `/u/ada`, "/gibt-es-nicht"];
    const seedsIn = ["/dashboard", "/publish", "/account", "/admin", `/games/${game.id}/edit`, `/test/${game.id}?players=2`, "/dashboard?welcome=start"];

    browser = await chromium.launch();
    const problems = [];
    const status = new Map(); // interner Pfad -> HTTP-Status
    const checkStatus = async (p) => {
      if (!status.has(p)) {
        const res = await fetch(B + p, { headers: { cookie, accept: "text/html" }, redirect: "follow" }).catch(() => null);
        status.set(p, res ? res.status : 0);
      }
      return status.get(p);
    };

    async function crawl(label, signedIn, startList) {
      const ctx = await browser.newContext();
      if (signedIn) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: B }]);
      const page = await ctx.newPage();
      const queue = [...startList], seen = new Set();
      while (queue.length && seen.size < MAX_PAGES) {
        const p = queue.shift();
        if (seen.has(p)) continue;
        seen.add(p);
        const resp = await page.goto(B + p, { waitUntil: "load", timeout: 15000 }).catch((e) => ({ err: e }));
        if (resp && resp.err) { problems.push(`${label} ${p}: lädt nicht (${resp.err.message.split("\n")[0]})`); continue; }
        await page.waitForTimeout(250); if (process.env.VERBOSE) console.log(label, p);
        const here = new URL(page.url());
        if (here.origin !== B) continue; // z. B. Weiterleitung nach außen
        const info = await page.evaluate(() => {
          const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== "hidden";
          const anchors = [...document.querySelectorAll("a[href]")].map(a => ({ href: a.href, raw: a.getAttribute("href"), target: a.target, rel: a.rel, text: (a.textContent || a.getAttribute("aria-label") || "").trim().slice(0, 40), visible: vis(a), download: a.hasAttribute("download") }));
          const back = [...document.querySelectorAll("a[href]")].some(a => vis(a) && (a.getAttribute("href") === "/" || a.hasAttribute("data-back")));
          return { anchors, back };
        });
        const where = here.pathname + here.search;
        if (!info.back) problems.push(`${label} ${where}: kein sichtbarer Weg zurück (Logo oder Zurück-Link)`);
        for (const a of info.anchors) {
          if (!a.raw || /^(#|mailto:|tel:|javascript:)/i.test(a.raw)) continue;
          let u; try { u = new URL(a.href); } catch { continue; }
          if (!/^https?:$/.test(u.protocol)) continue;
          const external = u.origin !== B;
          const game = !external && /^\/g\//.test(u.pathname);
          if ((external || game) && a.target !== "_blank") problems.push(`${label} ${where}: Link „${a.text}“ → ${a.raw} öffnet im selben Tab (${external ? "fremde Seite" : "Spiel"})`);
          if ((external || game) && a.target === "_blank" && !/noopener|noreferrer/.test(a.rel)) problems.push(`${label} ${where}: Link „${a.text}“ → ${a.raw} ohne rel=noopener`);
          if (external || game || a.download) continue;
          const ip = u.pathname + u.search;
          if (SKIP.test(u.pathname)) continue;
          const st = await checkStatus(ip);
          if (st >= 400 && !(ip === "/gibt-es-nicht")) problems.push(`${label} ${where}: Link „${a.text}“ → ${a.raw} ergibt ${st}`);
          if (!seen.has(ip) && !queue.includes(ip) && !/^\/(join\/|connect)/.test(u.pathname)) queue.push(ip);
        }
      }
      await ctx.close();
      return seen.size;
    }

    const nOut = await crawl("Gast", false, seeds);
    const nIn = await crawl("Admin", true, [...seedsIn, ...seeds]);
    if (problems.length) console.log([...new Set(problems)].join("\n"));
    assert.equal(problems.length, 0, `${new Set(problems).size} Sackgassen gefunden`);
    // "Sign in" in der Kopfzeile bringt nach der Anmeldung zurück auf die Seite, von der man kam
    {
      const ctx = await browser.newContext(); const page = await ctx.newPage();
      await page.goto(B + `/blog/${post.slug}`, { waitUntil: "load" });
      await page.waitForFunction(() => /next=/.test(document.querySelector("[data-auth-link]").getAttribute("href")));
      assert.equal(await page.getAttribute("[data-auth-link]", "href"), "/login?next=" + encodeURIComponent(`/blog/${post.slug}`));
      const lr = await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email: "ada@example.com", next: `/blog/${post.slug}` }) });
      const dl = new URL((await lr.json()).devLink);
      const vr = await (await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: dl.searchParams.get("token"), next: dl.searchParams.get("next") }) })).json();
      assert.equal(vr.next, `/blog/${post.slug}`, "nach dem Anmelden zurück zum Artikel");
      await ctx.close();
    }
    // Nur Weiterleitungs-Zwischenseiten dürfen den Verlauf ersetzen (sonst führt Zurück ins Leere oder im Kreis)
    const HOPS = new Set(["connect.html", "verify.html", "join.html", "dashboard.html"]);
    for (const f of fs.readdirSync(path.join(__dirname, "..", "public")).filter(f => /\.(html|js)$/.test(f) && f !== "multiplayer.js")) {
      const src = fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
      if (/location\.replace\(/.test(src)) assert.ok(HOPS.has(f), `${f}: location.replace ersetzt die vorige Seite im Verlauf`);
    }
    ok("Sign in führt zurück auf die Seite davor; location.replace nur auf Weiterleitungs-Zwischenseiten");
    ok(`Keine Sackgassen: ${nOut} Seiten als Gast, ${nIn} als Admin; jede Seite mit Weg zurück, fremde Links und Spiele im neuen Tab, keine 404-Links`);
    console.log("Alle Sackgassen-Tests bestanden.");
  } catch (e) {
    console.error("FEHLER:", e && e.stack || e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (srv) srv.kill();
  }
})();
