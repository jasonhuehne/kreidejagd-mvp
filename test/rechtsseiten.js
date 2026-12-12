// Rechtsseiten (lib/legal.js): erreichbar, verlinkt im Footer und beim Login, Platzhalter markiert, Handy ohne Querscrollen.
// Start: node test/rechtsseiten.js   (startet eigenen Server mit leerem Datenordner)
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { createLegal, legalInfo, checkLegalEnv, ORDER } = require("../lib/legal");

const ROOT = path.join(__dirname, "..");
const ok = (m) => console.log("✓", m);

async function start(env = {}) {
  const PORT = require("./port")();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "legal-test-"));
  const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT, DATA_DIR: dataDir, QUIET: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  srv.stderr.on("data", (d) => { out += d; });
  await new Promise((res, rej) => { srv.stdout.on("data", (d) => String(d).includes("running") && res()); srv.on("exit", (c) => rej(new Error("Server beendet: " + c + "\n" + out))); });
  return { srv, base: `http://localhost:${PORT}` };
}

(async () => {
  // ---------- Modul ----------
  const legal = createLegal({ siteName: "Testly", gamesOrigin: "https://games.example" });
  assert.deepEqual(ORDER, ["imprint", "privacy", "terms", "cookies", "guidelines"]);
  for (const s of ORDER) {
    const html = legal.page(s);
    assert.ok(html.includes("<h1>"), s + ": Überschrift");
    assert.ok(!html.includes("{{SITE}}") && !html.includes("Hostjam"), s + ": Name kommt aus SITE_NAME");
  }
  assert.ok(legal.page("privacy").includes("games.example"), "Spiele-Domain wird genannt");
  assert.deepEqual(Object.keys(legal.openTodos()), ["imprint", "privacy", "terms", "guidelines"], "ohne LEGAL_* fehlen Betreiber-Angaben (Cookies braucht keine)");
  assert.ok(legal.page("privacy").includes('class="legal-draft"'), "Entwurf-Hinweis solange Platzhalter da sind");
  // Inhalte, die aus dem Code folgen und nicht verloren gehen dürfen
  const privacy = legal.page("privacy"), cookies = legal.page("cookies");
  for (const t of ["30 days", "15 minutes", "6 months", "Resend", "/account", "Children"]) assert.ok(privacy.includes(t), "Datenschutz nennt " + t);
  for (const t of ["<code>sid</code>", "<code>asid</code>", "<code>mp_name</code>", "<code>new-html</code>", "<code>ui-toast</code>"]) assert.ok(cookies.includes(t), "Cookies nennt " + t);
  assert.equal(legal.has("nope"), false);
  for (const t of ["Fly.io", "Standard Contractual Clauses", "Stripe Managed Payments", "Link", "Cloudflare", "Art. 6(1)(b)"]) assert.ok(privacy.includes(t), "Datenschutz nennt " + t);
  assert.ok(legal.page("imprint").includes("Art. 11 and 12 DSA") && legal.page("guidelines").includes("Digital Services Act"), "DSA-Kontaktstelle");
  assert.ok(legal.page("terms").includes("Art. 20 DSA") && legal.page("terms").includes("Art. 21 DSA"), "Einspruch + Streitbeilegung");

  // Mit allen Angaben aus LEGAL_*: keine Platzhalter, kein Entwurf-Hinweis, Angaben stehen auf den Seiten
  const env = { LEGAL_NAME: "Erika Muster", LEGAL_ADDRESS: "Musterstr. 1|12345 Musterstadt|Germany", LEGAL_EMAIL: "hello@example.org", LEGAL_PHONE: "+49 30 123456",
    LEGAL_DSA_EMAIL: "abuse@example.org", LEGAL_MIN_AGE: "13", LEGAL_AUTHORITY: "Testbehörde", LEGAL_AUTHORITY_URL: "https://authority.example", LEGAL_EFFECTIVE_DATE: "2027-01-15" };
  const full = createLegal({ siteName: "Testly", gamesOrigin: "https://games.example", info: legalInfo(env) });
  assert.deepEqual(full.openTodos(), {}, "alle Platzhalter gefüllt");
  for (const s of ORDER) assert.ok(!full.page(s).includes("legal-draft"), s + ": kein Entwurf");
  assert.ok(full.page("imprint").includes("Musterstr. 1<br>12345 Musterstadt") && full.page("imprint").includes("+49 30 123456"));
  assert.ok(full.page("privacy").includes("hello@example.org") && full.page("privacy").includes("Testbehörde"), "Datenschutz-Kontakt = LEGAL_EMAIL, Behörde");
  assert.ok(full.page("guidelines").includes("abuse@example.org"));
  assert.ok(full.page("terms").includes("at least 13 years") && full.page("terms").includes("under 16"), "Mindestalter 13, Einwilligung unter 16");
  assert.ok(full.page("terms").includes("2027-01-15"));
  const errs = []; checkLegalEnv({ LEGAL_EMAIL: "nope", LEGAL_MIN_AGE: "9", LEGAL_EFFECTIVE_DATE: "morgen" }, errs);
  assert.equal(errs.length, 3, "Formatfehler: " + errs.join(" / "));
  const errs2 = []; checkLegalEnv({ LEGAL_MIN_AGE: "16", LEGAL_CONSENT_AGE: "13" }, errs2); assert.equal(errs2.length, 1);
  const errs3 = []; checkLegalEnv(env, errs3); assert.deepEqual(errs3, []);
  ok("LEGAL_*: zentrale Angaben füllen alle Platzhalter, Formatfehler werden gemeldet");
  ok("Modul: 5 Seiten, Platzhalter markiert, Daten aus dem Code genannt");

  // Gespeicherte Browser-Schlüssel im Code müssen auf der Cookie-Seite stehen
  const keys = new Set();
  for (const f of fs.readdirSync(path.join(ROOT, "public")).filter(f => /\.(js|html)$/.test(f))) {
    const src = fs.readFileSync(path.join(ROOT, "public", f), "utf8");
    for (const m of src.matchAll(/(?:local|session)Storage\.setItem\(\s*(?:"([^"]+)"|([A-Z_]+))/g)) {
      if (m[1]) keys.add(m[1]);
      else { const k = src.match(new RegExp(`const ${m[2]} = "([^"]+)"`)); if (k) keys.add(k[1]); }
    }
  }
  assert.ok(keys.size >= 3, "Schlüssel gefunden: " + [...keys]);
  for (const k of keys) assert.ok(cookies.includes(`<code>${k}</code>`), `Browser-Speicher "${k}" fehlt auf der Cookie-Seite (lib/legal.js)`);
  ok("Cookie-Seite deckt alle Browser-Speicher-Schlüssel im Code ab: " + [...keys].join(", "));

  let a, browser;
  try {
    a = await start({ LEGAL_NAME: "Erika Muster", LEGAL_ADDRESS: "Musterstr. 1|12345 Musterstadt" });
    const imp = await (await fetch(`${a.base}/legal/imprint`)).text();
    assert.ok(imp.includes("Erika Muster") && imp.includes("Musterstr. 1<br>12345 Musterstadt"), "Server liest LEGAL_* aus der Umgebung");
    for (const s of ORDER) {
      const r = await fetch(`${a.base}/legal/${s}`);
      assert.equal(r.status, 200, s);
      const t = await r.text();
      assert.ok(t.includes('class="legal-nav"') && t.includes("<footer"), s + ": mit Kopf/Fuß");
      assert.ok(!/noindex/.test(t), s + ": auffindbar");
      const short = await fetch(`${a.base}/${s}`, { redirect: "manual" });
      assert.equal(short.status, 301); assert.equal(short.headers.get("location"), "/legal/" + s);
    }
    let r = await fetch(a.base + "/legal");
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes('href="/legal/guidelines"'));
    r = await fetch(a.base + "/legal/nope", { headers: { accept: "text/html" } });
    assert.equal(r.status, 404);
    ok("Seiten unter /legal/…, Übersicht, Kurzadressen leiten weiter, unbekannte = 404");

    browser = await chromium.launch();
    const page = await browser.newPage();
    for (const url of ["/", "/discover", "/blog", "/legal/privacy"]) {
      await page.goto(a.base + url);
      for (const s of ORDER) assert.equal(await page.locator(`footer.site a[href="/legal/${s}"]`).count(), 1, `${url}: Footer-Link ${s}`);
    }
    ok("Footer verlinkt alle Rechtsseiten (statische und serverseitige Seiten)");
    await page.goto(a.base + "/login");
    for (const s of ["terms", "privacy", "guidelines"]) assert.equal(await page.locator(`main a[href="/legal/${s}"]`).count(), 1, "Login: " + s);
    ok("Login-Seite verweist auf Terms, Guidelines und Privacy");

    await page.setViewportSize({ width: 360, height: 740 });
    for (const s of ORDER) {
      await page.goto(`${a.base}/legal/${s}`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 1, `${s}: Querscrollen am Handy (${over}px)`);
    }
    ok("Handy (360 px): kein Querscrollen");
  } finally {
    if (browser) await browser.close();
    if (a) a.srv.kill();
  }
  console.log("Alle Rechtsseiten-Tests grün.");
})().catch((e) => { console.error(e); process.exit(1); });
