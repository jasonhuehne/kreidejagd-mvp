// SEO seitenweit: robots.txt, sitemap.xml, Canonical/Beschreibung/noindex je Seite, strukturierte Daten
// (WebSite/Organization, VideoGame, ProfilePage), noindex für Link-only-Spiele, Kompression.
// Start: node test/seo.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");

const ok = (m) => console.log("✓", m);
const ld = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seo-"));
  const port = require("./port")();
  const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dir, QUIET: "1", SCREENSHOTS: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res, rej) => { srv.stdout.on("data", (x) => String(x).includes("running") && res()); srv.on("exit", rej); });
  const B = `http://localhost:${port}`;
  const get = (p, h = {}) => fetch(B + p, { headers: { accept: "text/html", ...h } });
  try {
    // robots.txt
    let r = await get("/robots.txt"), t = await r.text();
    assert.equal(r.status, 200); assert.match(t, /User-agent: \*/); assert.match(t, new RegExp(`Sitemap: ${B}/sitemap.xml`)); assert.match(t, /Disallow: \/api\//);
    assert.ok(!/Disallow: \/dashboard/.test(t), "private Seiten per noindex, nicht per Disallow");
    ok("robots.txt mit Sitemap, sperrt nur Schnittstellen");

    // Öffentliche Seiten: Beschreibung + Canonical, keine noindex
    for (const p of ["/", "/discover", "/developers", "/make"]) {
      r = await get(p); t = await r.text();
      assert.ok(t.includes(`<link rel="canonical" href="${B}${p}">`), "Canonical " + p);
      assert.ok(/<meta name="description" content="[^"]{40,}">/.test(t), "Beschreibung " + p);
      assert.ok(!t.includes('name="robots"') && !r.headers.get("x-robots-tag"), "indexierbar " + p);
      assert.equal((t.match(/<h1[\s>]/g) || []).length, 1, "genau eine H1 " + p);
      assert.ok(t.includes('rel="preload" href="/fonts/'), "Schrift-Preload " + p);
    }
    const home = await (await get("/")).text(), graph = ld(home).find((x) => x["@graph"]);
    assert.ok(graph && graph["@graph"].some((x) => x["@type"] === "WebSite") && graph["@graph"].some((x) => x["@type"] === "Organization"));
    assert.ok(ld(home).some((x) => x["@type"] === "FAQPage"));
    ok("Startseite, Discover, Developers, Make: Canonical, Beschreibung, eine H1, WebSite/Organization-Schema");

    // Private Bereiche: noindex (Meta + Header)
    for (const p of ["/dashboard", "/account", "/login", "/publish", "/new", "/connect", "/report", "/join"]) {
      r = await get(p); t = await r.text();
      assert.equal(r.headers.get("x-robots-tag"), "noindex", "Header " + p);
      assert.ok(t.includes('<meta name="robots" content="noindex">'), "Meta " + p);
    }
    ok("Dashboard, Konto, Login, Onboarding, Upload, Melden: noindex");

    // Spiel + Profil
    const login = async (email) => {
      const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
      const v = await fetch(B + "/auth/verify", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "app" }, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
      return { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    };
    await login("boss@example.com");
    const me = await login("maker@example.com");
    r = await fetch(B + "/api/profile", { method: "PUT", headers: { ...me, "content-type": "application/json" }, body: JSON.stringify({ handle: "pixel_fox", bio: "I make quiz games." }) });
    assert.equal(r.status, 200, await r.text());
    const html = `<!doctype html><title>Quiz Night</title><meta name="description" content="A fast quiz for friends."><body><h1>Quiz</h1><script>Multiplayer.join();</script></body>`;
    const game = await (await fetch(B + "/api/games?visibility=public", { method: "POST", headers: { ...me, "content-type": "text/html" }, body: html })).json();
    const hidden = await (await fetch(B + "/api/games?visibility=public", { method: "POST", headers: { ...me, "content-type": "text/html" }, body: html.replace("Quiz Night", "Secret Quiz") })).json();
    r = await fetch(`${B}/api/games/${hidden.id}`, { method: "PATCH", headers: { ...me, "content-type": "application/json" }, body: JSON.stringify({ visibility: "unlisted" }) });
    assert.equal(r.status, 200, await r.text());

    t = await (await get(`/games/${game.id}`)).text();
    const vg = ld(t).find((x) => x["@type"] === "VideoGame");
    assert.ok(vg, "VideoGame-Schema");
    assert.equal(vg.name, "Quiz Night"); assert.equal(vg.playMode, "MultiPlayer"); assert.equal(vg.author.name, "pixel_fox"); assert.equal(vg.url, `${B}/games/${game.id}`);
    ok("Spielseite: VideoGame-Schema mit Name, Spielmodus, Ersteller");

    r = await get("/u/pixel_fox"); t = await r.text();
    assert.match(t, /<title>@pixel_fox – /); assert.ok(t.includes(`<link rel="canonical" href="${B}/u/pixel_fox">`)); assert.ok(t.includes('content="I make quiz games."'));
    const pp = ld(t).find((x) => x["@type"] === "ProfilePage");
    assert.ok(pp && pp.mainEntity.name === "pixel_fox");
    ok("Profil: Titel, Beschreibung, Canonical, ProfilePage-Schema im HTML");

    r = await fetch(`${B}/g/${hidden.id}/`);
    assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow", "Link-only-Spiel nicht indexieren");
    r = await fetch(`${B}/g/${game.id}/`);
    assert.equal(r.headers.get("x-robots-tag"), null, "öffentliches Spiel darf in die Suche");
    ok("Link-only-Spiele: noindex, öffentliche nicht");

    // Sitemap
    t = await (await get("/sitemap.xml")).text();
    assert.match(t, /^<\?xml/);
    for (const u of ["/", "/discover", "/developers", "/blog", `/games/${game.id}`, "/u/pixel_fox", "/legal/terms"]) assert.ok(t.includes(`<loc>${B}${u}</loc>`), "Sitemap " + u);
    assert.ok(!t.includes(hidden.id), "Link-only-Spiel nicht in der Sitemap");
    assert.ok(!t.includes("/dashboard") && !t.includes("/login"));
    ok("sitemap.xml: öffentliche Seiten, Spiele, Profile, Blog, Rechtsseiten; nichts Privates");

    // Kompression
    r = await fetch(B + "/style.css", { headers: { "accept-encoding": "gzip" } });
    assert.equal(r.status, 200); assert.ok(/css/.test(r.headers.get("content-type")));
    const raw = await new Promise((res) => require("http").get(B + "/style.css", { headers: { "accept-encoding": "gzip" } }, (x) => { const b = []; x.on("data", (d) => b.push(d)); x.on("end", () => res({ h: x.headers, b: Buffer.concat(b) })); }));
    assert.equal(raw.h["content-encoding"], "gzip"); assert.ok(zlib.gunzipSync(raw.b).toString().includes("--signal"));
    assert.match((await fetch(B + "/fonts/inter-latin-400-normal.woff2")).headers.get("cache-control"), /max-age=86400/);
    ok("CSS/HTML gzip-komprimiert, Schriften gecacht");
  } finally { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
