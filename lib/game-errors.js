"use strict";
// Fehlerprotokoll pro Spiel (Jasons KI-Test 2026-12-14): Stürzt ein Spiel bei Mitspielern ab, soll der Ersteller es sehen.
// host.js meldet JavaScript-Fehler (window.onerror, unbehandelte Promises) an POST /g/<id>/_err. Gleiche Fehler werden
// gruppiert (Meldung + Datei + Zeile). Nur der Ersteller sieht sie (Edit-Seite, MCP-Werkzeug test_game).
// Meldungen kommen aus fremden Browsern und lassen sich fälschen: nur anzeigen, nie automatisch handeln.

const DAY = 24 * 3600 * 1000;
const KEEP_MS = 14 * DAY;   // ältere Gruppen fallen raus
const MAX_GROUPS = 30;      // pro Spiel

const clip = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b-\u001f]/g, "").slice(0, n);
// Nur der Dateiname im Spiel, nicht die ganze Adresse (Schlüssel privater Spiele bleiben draußen)
function shortSource(src) {
  const s = clip(src, 400);
  const m = s.match(/\/g\/[^/]+(?:\/~[a-z0-9]+)?\/([^?#]*)/i) || s.match(/^https?:\/\/[^/]+\/([^?#]*)/i);
  return clip(m ? m[1] || "index.html" : s.replace(/[?#].*$/, ""), 120);
}
function device(ua) {
  const u = String(ua || "");
  const kind = /iPhone|Android.+Mobile|Mobile Safari/i.test(u) ? "phone" : /iPad|Android|Tablet/i.test(u) ? "tablet" : "desktop";
  const browser = /Edg\//.test(u) ? "Edge" : /Firefox\//.test(u) ? "Firefox" : /Chrome\//.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "other";
  return `${browser} · ${kind}`;
}

function createGameErrors({ store, now = () => Date.now() }) {
  const bucket = store.bucket("gameErrors");
  const load = (gameId) => { const l = bucket.get(gameId); return Array.isArray(l) ? l : []; };

  // body: { message, source, line, col, stack, test, players }
  // canCreate(): darf dieser Absender eine NEUE Gruppe anlegen? (Server bremst neue Gruppen pro IP, siehe server.js)
  function record(gameId, body, ua, canCreate = () => true) {
    if (!body || typeof body !== "object") return false;
    const message = clip(body.message, 300).trim();
    if (!message) return false;
    const source = shortSource(body.source), line = Number(body.line) | 0, col = Number(body.col) | 0;
    const t = now(), test = !!body.test;
    const key = `${message}|${source}|${line}`;
    const list = load(gameId).filter((g) => t - g.lastAt < KEEP_MS);
    let g = list.find((x) => x.key === key);
    if (!g) {
      if (!canCreate()) return false;
      g = { key, message, source, line, col, stack: "", count: 0, test: 0, firstAt: t, lastAt: t, devices: [] }; list.unshift(g);
    }
    g.count++; if (test) g.test++;
    g.lastAt = t;
    const st = clip(body.stack, 1200).split("\n").slice(0, 8).join("\n");
    if (st) g.stack = st;
    const d = device(ua);
    if (!g.devices.includes(d)) g.devices = [...g.devices, d].slice(-4);
    // Voll: die seltenste (bei Gleichstand älteste) andere Gruppe fliegt raus, nicht einfach die älteste.
    // Sonst könnte jemand mit vielen erfundenen Fehlern die echten, häufigen Fehler aus dem Protokoll drängen.
    while (list.length > MAX_GROUPS) {
      let drop = -1;
      for (let i = 0; i < list.length; i++) if (list[i] !== g && (drop < 0 || list[i].count < list[drop].count || (list[i].count === list[drop].count && list[i].lastAt < list[drop].lastAt))) drop = i;
      list.splice(drop, 1);
    }
    list.sort((a, b) => b.lastAt - a.lastAt);
    bucket.put(gameId, list);
    return true;
  }

  // Für Edit-Seite und KI: neueste zuerst, ohne internen Schlüssel
  function list(gameId) {
    const t = now();
    return load(gameId).filter((g) => t - g.lastAt < KEEP_MS).map(({ key, ...g }) => ({ ...g, live: g.count - g.test }));
  }
  function clear(gameId) { bucket.del ? bucket.del(gameId) : bucket.put(gameId, []); }

  // Kurzer Text für die KI (MCP)
  function summaryText(gameId, { since = 0 } = {}) {
    const l = list(gameId).filter((g) => g.lastAt >= since);
    if (!l.length) return "No JavaScript errors reported" + (since ? " since then." : " in the last 14 days.");
    return l.slice(0, 10).map((g) => `- ${g.message} (${g.source || "?"}${g.line ? ":" + g.line + (g.col ? ":" + g.col : "") : ""}) ` +
      `${g.count}x${g.test ? `, ${g.test}x in test runs` : ""}, last ${new Date(g.lastAt).toISOString()}${g.devices.length ? ", " + g.devices.join(", ") : ""}` +
      (g.stack ? "\n    " + g.stack.split("\n").slice(0, 4).join("\n    ") : "")).join("\n");
  }

  return { record, list, clear, summaryText };
}

module.exports = { createGameErrors, shortSource, device };
