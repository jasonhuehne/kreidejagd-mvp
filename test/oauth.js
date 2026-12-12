// Ende-zu-Ende-Test für OAuth am Connector, so wie claude.ai, Claude Code, ChatGPT und Gemini es machen:
// 401 mit resource_metadata → Metadaten → Selbst-Registrierung → Browser: Login per Mail-Link und Zustimmung
// → Code gegen Tokens tauschen (PKCE) → Spiel veröffentlichen → Token erneuern (rotiert) → im Dashboard trennen.
// Der OAuth-Teil des Clients ist das offizielle MCP-SDK, also derselbe Ablauf wie bei echten Apps.
// Start: node test/oauth.js
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { UnauthorizedError } = require("@modelcontextprotocol/sdk/client/auth.js");

const PORT = require("./port")();
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, "..");
const QUIZ = fs.readFileSync(path.join(__dirname, "fixtures", "rechenduell.html"), "utf8");
const SHOTS = process.env.SHOTS ? path.join(ROOT, "screenshots") : null;
const ok = (m) => console.log("✓", m);
const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });
const b64url = (b) => b.toString("base64url");

// Wie Claude Code: Rücksprung auf Loopback. Registriert wird Port 9999, benutzt ein anderer (port-agnostisch).
const CALLBACK_PORT = require("./port")();
class TestProvider {
  constructor() { this.saved = {}; }
  get redirectUrl() { return `http://127.0.0.1:${CALLBACK_PORT}/callback`; }
  get clientMetadata() {
    return { client_name: "Test AI", redirect_uris: ["http://127.0.0.1:9999/callback", "https://claude.ai/api/mcp/auth_callback"],
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }
  clientInformation() { return this.saved.client; }
  saveClientInformation(c) { this.saved.client = c; }
  tokens() { return this.saved.tokens; }
  saveTokens(t) { this.saved.tokens = t; }
  redirectToAuthorization(url) { this.authUrl = url; }
  saveCodeVerifier(v) { this.saved.verifier = v; }
  codeVerifier() { return this.saved.verifier; }
}
const connect = async (provider) => {
  const transport = new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { authProvider: provider });
  const client = new Client({ name: "test-ai", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport };
};
const form = (o) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "oauth-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res) => srv.stdout.on("data", (d) => String(d).includes("running") && res()));
  const browser = await chromium.launch();
  const errors = [];
  try {
    // ---------- 1. Entdecken: 401 zeigt auf die Metadaten ----------
    const r401 = await fetch(BASE + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } }) });
    assert.equal(r401.status, 401);
    assert.match(r401.headers.get("www-authenticate"), /resource_metadata="http:\/\/localhost:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
    const prm = await (await fetch(BASE + "/.well-known/oauth-protected-resource/mcp")).json();
    assert.equal(prm.resource, BASE + "/mcp");
    assert.deepEqual(prm.authorization_servers, [BASE]);
    const asm = await (await fetch(BASE + "/.well-known/oauth-authorization-server")).json();
    assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);
    assert.ok(asm.registration_endpoint && asm.token_endpoint_auth_methods_supported.includes("none"));
    ok("401 mit resource_metadata, Metadaten nach RFC 9728/8414");

    // ---------- 2. MCP-SDK als Client: registriert sich selbst und schickt den Browser zur Anmeldung ----------
    const provider = new TestProvider();
    await assert.rejects(connect(provider), (e) => e instanceof UnauthorizedError);
    assert.match(provider.saved.client.client_id, /^c_/);
    const authUrl = provider.authUrl;
    assert.ok(authUrl && authUrl.searchParams.get("code_challenge_method") === "S256");
    assert.equal(authUrl.searchParams.get("redirect_uri"), provider.redirectUrl);
    ok("Selbst-Registrierung (DCR) und Autorisierungs-Link mit PKCE");

    // ---------- 3. Browser: noch nicht angemeldet → Login per Mail-Link → Zustimmung → Rücksprung mit Code ----------
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    let callback = null;
    await ctx.route(`http://127.0.0.1:${CALLBACK_PORT}/**`, (route) => { callback = new URL(route.request().url()); route.fulfill({ body: "ok" }); });
    await page.goto(authUrl.toString());
    await page.waitForURL(/\/login\?next=/);
    await page.fill("#email", "jason@example.com");
    await page.click("#send");
    await page.click("#devLink");
    await page.click("#signin");
    await page.waitForURL(/\/connect\?req=/);
    await page.waitForSelector("#ask:not([hidden])");
    assert.equal(await page.textContent("#app"), "Test AI");
    assert.equal(await page.textContent("#host"), `127.0.0.1:${CALLBACK_PORT}`);
    assert.ok(await page.isVisible("#loopwarn .notice"), "Hinweis für Loopback-Apps fehlt");
    await shot(page, "oauth-connect.png");
    await page.click("#allow");
    await page.waitForFunction(() => true);
    for (let i = 0; i < 50 && !callback; i++) await new Promise(r => setTimeout(r, 100));
    if (callback) await page.waitForURL(/\/callback\?/); // Rücksprung fertig laden lassen, sonst unterbricht ihn das nächste goto
    assert.ok(callback, "kein Rücksprung");
    const code = callback.searchParams.get("code");
    assert.ok(code && callback.searchParams.get("state") === authUrl.searchParams.get("state"));
    ok("Login per Mail-Link, Zustimmung, Rücksprung auf anderen Loopback-Port mit Code und state");

    // ---------- 4. Code eintauschen und das Spiel veröffentlichen ----------
    const t1 = new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { authProvider: provider });
    await t1.finishAuth(code);
    assert.match(provider.saved.tokens.access_token, /^at_/);
    assert.match(provider.saved.tokens.refresh_token, /^rt_/);
    const { client } = await connect(provider);
    const pub = await client.callTool({ name: "publish_game", arguments: { html: QUIZ } });
    assert.ok(!pub.isError, JSON.stringify(pub.content));
    assert.match(pub.structuredContent.url, /\/g\/[a-z0-9]+\/$/);
    await client.close();
    ok("Token per PKCE, publish_game über OAuth: " + pub.structuredContent.url);

    // Code gilt nur einmal
    const reuse = await fetch(BASE + "/oauth/token", form({ grant_type: "authorization_code", code, client_id: provider.saved.client.client_id, code_verifier: provider.saved.verifier, redirect_uri: provider.redirectUrl }));
    assert.equal(reuse.status, 400);
    assert.equal((await reuse.json()).error, "invalid_grant");
    ok("Code ist nur einmal gültig");

    // ---------- 5. Erneuern: Refresh-Token rotiert, alter wird ungültig, Wiederverwendung trennt die Verbindung ----------
    const cid = provider.saved.client.client_id;
    const rt1 = provider.saved.tokens.refresh_token, at1 = provider.saved.tokens.access_token;
    const ref = await (await fetch(BASE + "/oauth/token", form({ grant_type: "refresh_token", refresh_token: rt1, client_id: cid }))).json();
    assert.ok(ref.access_token && ref.refresh_token && ref.refresh_token !== rt1);
    const mcpWith = (at) => fetch(BASE + "/mcp", { method: "POST", headers: { authorization: "Bearer " + at, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    assert.equal((await mcpWith(at1)).status, 401, "alter Access-Token muss nach dem Erneuern ungültig sein");
    assert.equal((await mcpWith(ref.access_token)).status, 200);
    const again = await fetch(BASE + "/oauth/token", form({ grant_type: "refresh_token", refresh_token: rt1, client_id: cid }));
    assert.equal((await again.json()).error, "invalid_grant");
    assert.equal((await mcpWith(ref.access_token)).status, 401, "Wiederverwendung eines alten Refresh-Tokens muss die Verbindung trennen");
    ok("Refresh rotiert; alter Refresh-Token wiederverwendet → Verbindung getrennt");

    // ---------- 6. Neu verbinden (schon angemeldet: direkt Zustimmung), dann im Dashboard trennen ----------
    const p2 = new TestProvider();
    p2.saved.client = provider.saved.client;
    await assert.rejects(connect(p2), (e) => e instanceof UnauthorizedError);
    callback = null;
    await page.goto(p2.authUrl.toString());
    await page.waitForURL(/\/connect\?req=/);
    await page.click("#allow");
    for (let i = 0; i < 50 && !callback; i++) await new Promise(r => setTimeout(r, 100));
    if (callback) await page.waitForURL(/\/callback\?/); // Rücksprung fertig laden lassen, sonst unterbricht ihn das nächste goto
    await new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { authProvider: p2 }).finishAuth(callback.searchParams.get("code"));
    const at2 = p2.saved.tokens.access_token;
    assert.equal((await mcpWith(at2)).status, 200);
    await page.goto(BASE + "/dashboard#connect");
    await page.waitForSelector("#apps .app");
    assert.match(await page.textContent("#apps"), /Test AI/);
    await shot(page, "oauth-dashboard.png");
    await page.click("#apps .app button");
    await page.click("#uiOk"); // Trennen bestätigen
    await page.waitForFunction(() => document.getElementById("apps").textContent.includes("None yet"));
    assert.equal((await mcpWith(at2)).status, 401);
    ok("Schon angemeldet: direkt Zustimmung; Trennen im Dashboard sperrt den Token sofort");

    // ---------- 7. Ablehnen und kaputte Anfragen ----------
    const p3 = new TestProvider(); p3.saved.client = provider.saved.client;
    await assert.rejects(connect(p3), (e) => e instanceof UnauthorizedError);
    callback = null;
    await page.goto(p3.authUrl.toString());
    await page.waitForURL(/\/connect\?req=/);
    await page.click("#deny");
    for (let i = 0; i < 50 && !callback; i++) await new Promise(r => setTimeout(r, 100));
    if (callback) await page.waitForURL(/\/callback\?/); // Rücksprung fertig laden lassen, sonst unterbricht ihn das nächste goto
    assert.equal(callback.searchParams.get("error"), "access_denied");
    ok("Abbrechen meldet access_denied an die App");

    const evil = new URL(p3.authUrl); evil.searchParams.set("redirect_uri", "https://evil.example/cb");
    await page.goto(evil.toString());
    await page.waitForURL(/\/connect\?error=/);
    assert.match(await page.textContent("#msg"), /didn't register/);
    const noPkce = new URL(p3.authUrl); noPkce.searchParams.delete("code_challenge");
    const r = await fetch(noPkce, { redirect: "manual" });
    assert.match(r.headers.get("location"), /error=invalid_request/);
    const badReg = await fetch(BASE + "/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }) });
    assert.equal(badReg.status, 400);
    // falscher PKCE-Verifier
    const p4 = new TestProvider(); p4.saved.client = provider.saved.client;
    await assert.rejects(connect(p4), (e) => e instanceof UnauthorizedError);
    callback = null;
    await page.goto(p4.authUrl.toString());
    await page.click("#allow");
    for (let i = 0; i < 50 && !callback; i++) await new Promise(r => setTimeout(r, 100));
    if (callback) await page.waitForURL(/\/callback\?/); // Rücksprung fertig laden lassen, sonst unterbricht ihn das nächste goto
    const wrong = await fetch(BASE + "/oauth/token", form({ grant_type: "authorization_code", code: callback.searchParams.get("code"), client_id: cid, code_verifier: b64url(crypto.randomBytes(32)), redirect_uri: p4.redirectUrl }));
    assert.equal((await wrong.json()).error, "invalid_grant");
    // Cookie allein reicht für /mcp weiterhin nicht
    const cookies = (await ctx.cookies()).map(c => `${c.name}=${c.value}`).join("; ");
    const viaCookie = await fetch(BASE + "/mcp", { method: "POST", headers: { cookie: cookies, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    assert.equal(viaCookie.status, 401);
    ok("Fremde Rücksprung-Adresse, fehlendes PKCE, falscher Verifier, http-Registrierung und Cookie abgelehnt");

    // ---------- 8. Mailversand über Resend (ohne echtes Konto: fetch wird abgefangen) ----------
    const { createMailer } = require("../lib/mail");
    const sent = [];
    const { createResendMailer } = require("../lib/mail");
    const m = createResendMailer({ apiKey: "re_test", from: "Lobbly <onboarding@resend.dev>", siteName: "Lobbly",
      fetchImpl: async (url, opts) => { sent.push({ url, opts }); return { ok: true, text: async () => "" }; } });
    await m.send({ to: "jason@example.com", subject: "Your sign-in link", link: "https://x.fly.dev/auth/verify?token=abc" });
    assert.equal(sent[0].url, "https://api.resend.com/emails");
    assert.equal(sent[0].opts.headers.authorization, "Bearer re_test");
    const body = JSON.parse(sent[0].opts.body);
    assert.deepEqual(body.to, ["jason@example.com"]);
    assert.ok(body.html.includes("https://x.fly.dev/auth/verify?token=abc") && body.text.includes("token=abc"));
    const failing = createResendMailer({ apiKey: "re_x", from: "a@b.c", siteName: "S", fetchImpl: async () => ({ ok: false, status: 403, text: async () => "domain not verified" }) });
    await assert.rejects(failing.send({ to: "a@b.c", subject: "s", link: "l" }), /Resend 403/);
    assert.equal(createMailer({ devMailer: { kind: "dev" }, siteName: "S", devMode: true, env: {} }).kind, "dev");
    assert.equal(createMailer({ devMailer: { kind: "dev" }, siteName: "S", devMode: false, log: () => {}, env: { RESEND_API_KEY: "re_1" } }).kind, "resend");
    ok("Resend-Mailer: richtiger Aufruf, Fehler werden gemeldet, ohne Schlüssel kein Versand");

    assert.deepEqual(errors, []);
    ok("keine JavaScript-Fehler");
    console.log("\nAlle Prüfungen bestanden.");
  } catch (e) {
    console.error("\n✗", e.stack || e.message, "\nJS-Fehler:", errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await new Promise((r) => { srv.once("exit", r); srv.kill(); }); // erst warten, sonst schreibt der Server noch in den Ordner
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
})();
