"use strict";
// Fehlerübersicht für Admin > Overview: merkt sich die letzten Fehler aus dem Log (log.error/log.fatal),
// damit Probleme der Beta-Tester ohne Log-Dienst sichtbar sind. Kein Ersatz für Monitoring (Go-Live-Schritt 8).
// Gleiche Fehler (Meldung + Fehlertext + Pfad ohne IDs) werden gruppiert. Bleibt über Neustarts erhalten
// (store.bucket "errors", gebündelt geschrieben), damit auch der Fehler vor einem Absturz zu sehen ist.

const DAY = 24 * 3600 * 1000;
const MAX = 300; // einzelne Ereignisse, älteste fallen raus

// /api/games/ab12cd34/source -> /api/games/:id/source, damit gleiche Fehler zusammenfallen
const normPath = (p) => String(p || "").replace(/\/(?=[\w-]*\d)[\w-]{6,}(?=\/|$)/gi, "/:id").slice(0, 200);

function createErrorLog({ now = () => Date.now(), max = MAX } = {}) {
  let events = [];
  let bucket = null, timer = null;
  const persist = () => {
    if (!bucket || timer) return;
    timer = setTimeout(() => { timer = null; try { bucket.put("recent", events); } catch { /* DB-Fehler nicht erneut loggen (Schleife) */ } }, 2000);
    if (timer.unref) timer.unref();
  };

  // Nach dem Start der Datenbank: Gespeichertes übernehmen und ab jetzt mitschreiben
  function attach(store) {
    bucket = store.bucket("errors");
    const saved = bucket.get("recent");
    if (Array.isArray(saved)) events = [...events, ...saved].sort((a, b) => b.at - a.at).slice(0, max);
    persist();
  }
  function flush() { if (timer) { clearTimeout(timer); timer = null; } if (bucket) try { bucket.put("recent", events); } catch { /* egal */ } }

  function record(level, msg, fields = {}) {
    const e = fields && fields.err;
    const detail = e ? String(e.message || e).slice(0, 300) : "";
    const stack = e && e.stack ? String(e.stack).split("\n").slice(0, 6).join("\n") : "";
    events.unshift({ at: now(), level, msg: String(msg).slice(0, 200), detail, stack, method: fields.method || "", path: normPath(fields.path) });
    if (events.length > max) events.length = max;
    persist();
  }

  // Gruppiert, neueste zuerst: wie oft in 24 h, insgesamt, zuletzt
  function summary() {
    const t = now(), groups = new Map();
    for (const ev of events) {
      const key = [ev.level, ev.msg, ev.detail, ev.method, ev.path].join("|");
      let g = groups.get(key);
      if (!g) groups.set(key, g = { level: ev.level, msg: ev.msg, detail: ev.detail, method: ev.method, path: ev.path, stack: ev.stack, count: 0, last24h: 0, firstAt: ev.at, lastAt: ev.at });
      g.count++; if (t - ev.at < DAY) g.last24h++;
      g.firstAt = Math.min(g.firstAt, ev.at);
    }
    const list = [...groups.values()].sort((a, b) => b.lastAt - a.lastAt);
    return { last24h: events.filter(e => t - e.at < DAY).length, fatal24h: events.filter(e => e.level === "fatal" && t - e.at < DAY).length,
      total: events.length, groups: list.slice(0, 50) };
  }
  function clear() { events = []; persist(); }

  // Logger umhüllen: error/fatal landen zusätzlich hier
  function wrap(log) {
    for (const lvl of ["error", "fatal"]) {
      const orig = log[lvl];
      log[lvl] = (msg, fields) => { try { record(lvl, msg, fields instanceof Error ? { err: fields } : fields || {}); } catch { /* nie den Log blockieren */ } return orig(msg, fields); };
    }
    return log;
  }

  return { attach, record, summary, clear, wrap, flush };
}

module.exports = { createErrorLog, normPath };
