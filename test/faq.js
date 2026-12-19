// FAQ auf der Startseite (SEO): sichtbares Akkordeon und FAQPage-JSON-LD mit gleichem Inhalt,
// Zahlen aus lib/limits.js. Start: node test/faq.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { PLANS } = require("../lib/limits");

const ok = (m) => console.log("✓", m);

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "faq-"));
  const { srv, B } = await startServer(dir);
  try {
    const html = await (await fetch(B + "/")).text();
    assert.ok(!html.includes("{{FAQ"), "Platzhalter ersetzt");
    const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(m, "JSON-LD vorhanden");
    const ld = JSON.parse(m[1]);
    assert.strictEqual(ld["@type"], "FAQPage");
    assert.ok(ld.mainEntity.length >= 6 && ld.mainEntity.length <= 9, "6–9 Fragen (Jason 2026-12-19: weniger Fragen)");
    ok(`FAQPage-Schema mit ${ld.mainEntity.length} Fragen`);

    const shown = [...html.matchAll(/<details class="faq-item"><summary><h3>([^<]+)<\/h3>/g)].map((x) => x[1].replace(/&#39;/g, "'"));
    assert.deepStrictEqual(shown, ld.mainEntity.map((q) => q.name), "Sichtbare Fragen = Schema-Fragen");
    for (const q of ld.mainEntity) assert.ok(q.acceptedAnswer.text.length > 40 && !/[\[\]<>]/.test(q.acceptedAnswer.text), "Antwort ist reiner Text: " + q.name);
    ok("Akkordeon und Schema zeigen dieselben Fragen, Antworten ohne Markup");

    const all = ld.mainEntity.map((q) => q.acceptedAnswer.text).join(" ");
    for (const n of [PLANS.free.relay.maxPlayersPerRoom, PLANS.pro.relay.maxPlayersPerRoom, PLANS.free.hosting.maxGamesPerUser, PLANS.free.relay.maxRoomsPerGame])
      assert.ok(all.includes(String(n)), "Zahl aus limits.js: " + n);
    assert.ok(!/\{\{/.test(all), "keine Platzhalter im Schema");
    ok("Zahlen kommen aus lib/limits.js");
    // Grenzen früh sichtbar (Jasons KI-Test): kein Speichern, fälschbare Bestenliste, Mehrspieler-Test
    const names = ld.mainEntity.map((q) => q.name);
    assert.ok(names.some((n) => /save progress/.test(n)) && /fake/.test(all) && /no server code/.test(all), "Grenzen in der FAQ");
    assert.ok(names.some((n) => /test my multiplayer game/.test(n)) && all.includes("Test with 3 players"), "Mehrspieler-Test in der FAQ");
    ok("FAQ nennt Grenzen und den Mehrspieler-Test");
    assert.ok(/id="faq"/.test(html) && /<h2>Questions people ask<\/h2>/.test(html));
    ok("Abschnitt #faq mit H2");
  } finally { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
