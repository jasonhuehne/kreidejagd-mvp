// Anmelden mit Google (lib/google.js) gegen einen nachgebauten Google-Server, und Social-Links im Profil (lib/links.js).
// Start: node test/google-login.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const { createStore } = require("../lib/store");
const { checkEnv } = require("../lib/config");

const ok = (m) => console.log("✓", m);
const J = { "x-requested-with": "app", "content-type": "application/json" };
const CLIENT = "test-client.apps.googleusercontent.com";

async function startServer(dataDir, env) {
  for (let i = 0; ; i++) {
    const port = require("./port")();
    const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "", PORT: String(port), DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const up = await new Promise((res) => { srv.stdout.on("data", (x) => String(x).includes("running") && res(true)); srv.on("exit", () => res(false)); });
    if (up) return { srv, B: `http://localhost:${port}` };
    if (i >= 3) throw new Error("Server startet nicht");
  }
}

// Nachgebauter Google: /token tauscht einen Code gegen ein id_token mit den Angaben, die der Test vorher hinterlegt hat
function fakeGoogle() {
  const codes = new Map();
  let lastToken = null;
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url.startsWith("/token")) {
        const f = new URLSearchParams(body);
        lastToken = Object.fromEntries(f);
        const c = codes.get(f.get("code"));
        if (!c || f.get("client_secret") !== "s3cret" || !f.get("code_verifier")) { res.writeHead(400, { "content-type": "application/json" }); return res.end('{"error":"invalid_grant"}'); }
        const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
        const claims = { iss: "https://accounts.google.com", aud: CLIENT, exp: Math.floor(Date.now() / 1000) + 600, ...c };
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id_token: `${b({ alg: "RS256" })}.${b(claims)}.sig` }));
      }
      res.writeHead(404); res.end();
    });
  });
  return { srv, codes, last: () => lastToken };
}

(async () => {
  let srv, srvOff, g;
  try {
    // ---------- Startprüfung ----------
    let r0 = checkEnv({ GOOGLE_CLIENT_ID: CLIENT }, {});
    assert(r0.errors.some(e => /GOOGLE_CLIENT_SECRET/.test(e)), "nur ein Wert = Fehler");
    r0 = checkEnv({ GOOGLE_CLIENT_ID: "nonsense", GOOGLE_CLIENT_SECRET: "x" }, {});
    assert(r0.errors.some(e => /googleusercontent/.test(e)));
    r0 = checkEnv({ GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: "x" }, {});
    assert(!r0.errors.some(e => /GOOGLE/.test(e)));
    ok("Startprüfung: Google braucht beide Werte und eine echte Client-ID");

    g = fakeGoogle();
    await new Promise((r) => g.srv.listen(0, r));
    const GP = `http://localhost:${g.srv.address().port}`;

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "google-"));
    const s = createStore(dataDir);
    s.createUser({ id: "u_a", email: "anna@gmail.com", role: "user", plan: "free", handle: "anna_games", createdAt: Date.now() - 86400000 });
    s.createUser({ id: "u_x", email: "blocked@gmail.com", role: "user", plan: "free", blocked: true, createdAt: Date.now() - 86400000 });
    s.createUser({ id: "u_c", email: "carl@example.com", role: "user", plan: "free", handle: "carl", createdAt: Date.now() - 86400000 });
    s.flush();
    await new Promise(r => setTimeout(r, 100));

    // ---------- Aus ohne Schlüssel ----------
    let B;
    ({ srv: srvOff, B } = await startServer(fs.mkdtempSync(path.join(os.tmpdir(), "google-off-")), {}));
    let html = await (await fetch(B + "/login")).text();
    assert(!html.includes("Continue with Google") && !html.includes("{{GOOGLE_LOGIN}}"), "ohne Schlüssel kein Knopf");
    assert.equal((await fetch(B + "/auth/google", { redirect: "manual" })).status, 404);
    assert.equal((await fetch(B + "/auth/google/callback?code=x&state=y", { redirect: "manual" })).status, 404);
    srvOff.kill(); srvOff = null;
    ok("Ohne GOOGLE_CLIENT_ID/SECRET: kein Knopf, Routen 404");

    ({ srv, B } = await startServer(dataDir, { GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: "s3cret", GOOGLE_AUTH_URL: GP + "/auth", GOOGLE_TOKEN_URL: GP + "/token" }));
    html = await (await fetch(B + "/login")).text();
    assert(html.includes("Continue with Google") && html.includes('href="/auth/google"'));
    ok("Mit Schlüsseln: Login-Seite zeigt „Continue with Google“");

    // Ablauf starten: liefert state, nonce und das state-Cookie
    const begin = async (q = "", cookie = "") => {
      const r = await fetch(B + "/auth/google" + q, { redirect: "manual", headers: cookie ? { cookie } : {} });
      assert.equal(r.status, 302);
      const loc = new URL(r.headers.get("location"));
      assert.equal(loc.origin + loc.pathname, GP + "/auth");
      const st = r.headers.get("set-cookie").split(";")[0];
      return { loc, cookie: st, state: loc.searchParams.get("state"), nonce: loc.searchParams.get("nonce") };
    };
    const back = (st, code, cookie = st.cookie) => fetch(B + `/auth/google/callback?code=${code}&state=${st.state}`, { redirect: "manual", headers: { cookie } });
    const sid = (r) => (r.headers.get("set-cookie") || "").match(/(?:^|, )sid=([^;]+)/);

    let st = await begin("?next=/discover");
    assert.equal(st.loc.searchParams.get("client_id"), CLIENT);
    assert.equal(st.loc.searchParams.get("scope"), "openid email");
    assert.equal(st.loc.searchParams.get("code_challenge_method"), "S256");
    assert.equal(st.loc.searchParams.get("redirect_uri"), B + "/auth/google/callback");
    assert(/^gst=/.test(st.cookie));
    ok("Start leitet zu Google: nur openid email, PKCE, eigene Rückkehr-Adresse, state-Cookie");

    // Falscher Browser (kein Cookie) und falscher state
    g.codes.set("c1", { sub: "g-anna", email: "anna@gmail.com", email_verified: true, nonce: st.nonce });
    let r = await back(st, "c1", "");
    assert.equal(r.headers.get("location"), "/login?google=state");
    r = await back(st, "c1"); // state ist nach dem ersten Versuch verbraucht? Nein: ohne Cookie wurde er nicht angefasst
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), "/discover", "bestehender Account, Ziel bleibt");
    assert(sid(r), "Sitzung gesetzt");
    assert.equal(g.last().client_secret, "s3cret");
    const annaCookie = "sid=" + sid(r)[1];
    let me = await (await fetch(B + "/api/me", { headers: { cookie: annaCookie } })).json();
    assert.equal(me.id, "u_a", "per bestätigter Mail mit bestehendem Account verknüpft");
    assert.deepEqual(me.google, { enabled: true, connected: true });
    r = await back(st, "c1");
    assert.equal(r.headers.get("location"), "/login?google=state", "state gilt nur einmal");
    ok("Bestehender Account wird per bestätigter Mail verknüpft, state nur einmal und nur im selben Browser");

    // Gleiche Google-ID, andere Mail (z. B. bei Google geändert): bleibt derselbe Account
    st = await begin();
    g.codes.set("c2", { sub: "g-anna", email: "anna.new@gmail.com", email_verified: true, nonce: st.nonce });
    r = await back(st, "c2");
    assert.equal(r.headers.get("location"), "/dashboard");
    me = await (await fetch(B + "/api/me", { headers: { cookie: "sid=" + sid(r)[1] } })).json();
    assert.equal(me.id, "u_a");
    ok("Wiederkehr über die Google-Konto-ID, auch mit anderer Mail");

    // Neuer Account
    st = await begin();
    g.codes.set("c3", { sub: "g-neu", email: "Neu@Gmail.com", email_verified: "true", nonce: st.nonce });
    r = await back(st, "c3");
    assert.equal(r.headers.get("location"), "/dashboard?welcome", "neuer Account → Onboarding-Overlay im Dashboard");
    me = await (await fetch(B + "/api/me", { headers: { cookie: "sid=" + sid(r)[1] } })).json();
    assert.equal(me.email, "neu@gmail.com");
    ok("Neuer Account über Google landet im Onboarding");

    // Unbestätigte Mail, falsche nonce, Abbruch, gesperrter Account, falscher Code
    st = await begin();
    g.codes.set("c4", { sub: "g-carl", email: "carl@example.com", email_verified: false, nonce: st.nonce });
    assert.equal((await back(st, "c4")).headers.get("location"), "/login?google=unverified");
    st = await begin();
    g.codes.set("c5", { sub: "g-carl", email: "carl@example.com", email_verified: true, nonce: "falsch" });
    assert.equal((await back(st, "c5")).headers.get("location"), "/login?google=failed");
    st = await begin();
    assert.equal((await fetch(B + `/auth/google/callback?error=access_denied&state=${st.state}`, { redirect: "manual", headers: { cookie: st.cookie } })).headers.get("location"), "/login?google=cancelled");
    st = await begin();
    g.codes.set("c6", { sub: "g-blocked", email: "blocked@gmail.com", email_verified: true, nonce: st.nonce });
    r = await back(st, "c6");
    assert.equal(r.headers.get("location"), "/login?blocked=1"); assert(!sid(r));
    st = await begin();
    assert.equal((await back(st, "gibtsnicht")).headers.get("location"), "/login?google=failed");
    ok("Abgelehnt: unbestätigte Mail, falsche nonce, Abbruch, gesperrter Account, ungültiger Code");

    // Im Konto verknüpfen (angemeldet per Mail-Link) und trennen
    const { devLink } = await (await fetch(B + "/auth/login", { method: "POST", headers: J, body: JSON.stringify({ email: "carl@example.com" }) })).json();
    const v = await fetch(B + "/auth/verify", { method: "POST", headers: J, body: JSON.stringify({ token: new URL(devLink).searchParams.get("token") }) });
    const carl = { cookie: v.headers.get("set-cookie").split(";")[0], "x-requested-with": "app" };
    st = await begin("?link=1", carl.cookie);
    g.codes.set("c7", { sub: "g-anna", email: "other@gmail.com", email_verified: true, nonce: st.nonce });
    assert.equal((await back(st, "c7", `${st.cookie}; ${carl.cookie}`)).headers.get("location"), "/account?google=taken#profile", "Google-Konto gehört schon Anna");
    st = await begin("?link=1", carl.cookie);
    g.codes.set("c8", { sub: "g-carl", email: "carl.private@gmail.com", email_verified: true, nonce: st.nonce });
    assert.equal((await back(st, "c8", `${st.cookie}; ${carl.cookie}`)).headers.get("location"), "/account?google=connected#profile");
    assert.equal((await (await fetch(B + "/api/me", { headers: carl })).json()).google.connected, true);
    st = await begin();
    g.codes.set("c9", { sub: "g-carl", email: "carl.private@gmail.com", email_verified: true, nonce: st.nonce });
    r = await back(st, "c9");
    assert.equal((await (await fetch(B + "/api/me", { headers: { cookie: "sid=" + sid(r)[1] } })).json()).id, "u_c", "andere Google-Mail, aber verknüpft");
    r = await fetch(B + "/api/me/google", { method: "DELETE", headers: carl });
    assert.equal(r.status, 200);
    assert.equal((await (await fetch(B + "/api/me", { headers: carl })).json()).google.connected, false);
    assert.equal((await fetch(B + "/auth/google?link=1", { redirect: "manual" })).headers.get("location"), "/login?next=/account", "verknüpfen nur angemeldet");
    ok("Konto: Google verknüpfen (auch mit anderer Google-Mail), fremdes Google-Konto abgelehnt, trennen");

    // ---------- Social-Links ----------
    const ah = { cookie: annaCookie, "x-requested-with": "app" };
    const put = (h, body) => fetch(B + "/api/profile", { method: "PUT", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body) });
    r = await put(ah, { links: { github: "@anna-dev", x: "https://twitter.com/anna_x", itch: "https://anna.itch.io", discord: "discord.gg/abc123", website: "anna.dev/games", youtube: "@AnnaPlays" } });
    assert.equal(r.status, 200);
    let d = await r.json();
    assert.deepEqual(d.links, { github: "https://github.com/anna-dev", itch: "https://anna.itch.io", x: "https://x.com/anna_x", youtube: "https://www.youtube.com/@AnnaPlays", discord: "https://discord.gg/abc123", website: "https://anna.dev/games" });
    for (const [k, v, re] of [["website", "http://anna.dev", /https:\/\//], ["website", "javascript:alert(1)", /https:\/\//], ["github", "https://evil.com/anna", /GitHub/],
      ["discord", "anna#1234", /invite/], ["website", "https://127.0.0.1", /website/i], ["website", `${B}/u/anna_games`, /./], ["x", "a b", /X/], ["nope", "x", /Unknown/]]) {
      r = await put(ah, { links: { [k]: v } });
      assert.equal(r.status, 400, `${k}=${v} abgelehnt`);
      assert.match((await r.json()).error, re);
    }
    r = await put(ah, { links: { x: "" } });
    assert.equal((await r.json()).links.x, undefined, "leeres Feld entfernt den Link");
    const pub = await (await fetch(B + "/api/page/user/anna_games")).json();
    assert.deepEqual(pub.links.map(l => l.type), ["github", "itch", "youtube", "discord", "website"]);
    assert.equal(pub.links.find(l => l.type === "github").label, "anna-dev");
    assert(!JSON.stringify(pub).includes("gmail"), "keine Mail im Profil");
    assert.deepEqual(Object.keys((await (await fetch(B + "/api/me", { headers: ah })).json()).links), ["github", "itch", "youtube", "discord", "website"]);
    ok("Social-Links: Name oder Link wird zu sauberem https-Link, Unsicheres abgelehnt, Profil zeigt sie in fester Reihenfolge");

    // Profilseite rendert die Links mit nofollow/noopener; bearbeiten nur im Konto
    const { chromium } = require("playwright");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(B + "/u/anna_games");
      await page.waitForSelector("#links a");
      const as = await page.$$eval("#links a", (a) => a.map((x) => ({ href: x.href, rel: x.rel, target: x.target, text: x.textContent })));
      assert.equal(as.length, 5);
      assert(as.every((a) => /nofollow/.test(a.rel) && /noopener/.test(a.rel) && a.target === "_blank" && a.href.startsWith("https://")));
      assert(as.some((a) => a.text.includes("GitHub") && a.text.includes("anna-dev")));
      assert.equal(await page.$("#links input, input"), null, "Profilseite hat keine Eingabefelder");
      // Konto: Links in der Ansicht, Felder erst im Bearbeiten-Modus
      const ctx = await browser.newContext();
      await ctx.addCookies([{ name: "sid", value: annaCookie.slice(4), url: B }]);
      const acc = await ctx.newPage();
      await acc.goto(B + "/account");
      await acc.waitForSelector("#linkList a");
      assert.equal(await acc.$("#link-github"), null);
      assert(await acc.textContent("#signIn").then(t => t.includes("Google connected")));
      await acc.click("#editBtn");
      await acc.fill("#link-x", "@anna_again");
      await acc.fill("#link-website", "");
      await acc.click("#profCard button[type=submit]");
      await acc.waitForSelector("#linkList");
      const after = await (await fetch(B + "/api/me", { headers: ah })).json();
      assert.equal(after.links.x, "https://x.com/anna_again");
      assert.equal(after.links.website, undefined);
      // Login-Seite: Fehler nach der Rückkehr verständlich
      const lp = await browser.newPage();
      await lp.goto(B + "/login?google=unverified&next=/discover");
      assert.match(await lp.textContent("#msg"), /isn't verified/);
      assert.equal(await lp.getAttribute("#googleBtn", "href"), "/auth/google?next=%2Fdiscover");
    } finally { await browser.close(); }
    ok("Profilseite zeigt Links (nofollow, noopener, neuer Tab), Konto bearbeitet sie, Login-Seite erklärt Google-Fehler");

    // Datenschutz und Cookies nennen Google
    const priv = await (await fetch(B + "/legal/privacy")).text();
    assert(/Sign in with Google/.test(priv) && /links you add to your profile/.test(priv));
    assert(/<code>gst<\/code>/.test(await (await fetch(B + "/legal/cookies")).text()));
    ok("Datenschutz und Cookie-Seite erklären Google-Login und Profil-Links");

    console.log("\nAlle Google-/Link-Tests bestanden.");
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (srv) srv.kill();
    if (srvOff) srvOff.kill();
    if (g) g.srv.close();
  }
})();
