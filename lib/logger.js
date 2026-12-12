// Strukturierte Logs: eine Zeile pro Ereignis.
//   Produktion (Standard): JSON, z. B. {"time":"…","level":"error","msg":"Server error","method":"POST","path":"/api/games","err":{…}}
//     Log-Dienste (Fly, Grafana, Better Stack …) können danach filtern und zählen, ohne Text zu parsen.
//   Lokal (Standard): lesbarer Text "12:03:04 msg key=value".
//   LOG_FORMAT=json|text überschreibt das. QUIET=1 blendet info aus (Tests); Warnungen und Fehler kommen immer.
// log("Text") bleibt erlaubt (= info), damit die Module ihre einfache log-Funktion behalten.
"use strict";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, fatal: 50 };

function errInfo(e) {
  if (!(e instanceof Error)) return e;
  const o = { message: e.message, name: e.name };
  if (e.code !== undefined) o.code = e.code;
  if (e.stack) o.stack = e.stack.split("\n").slice(0, 12).join("\n");
  return o;
}

function textValue(v) {
  if (v instanceof Error) return v.stack || v.message;
  if (v && typeof v === "object") return JSON.stringify(v);
  const s = String(v);
  return /\s/.test(s) ? JSON.stringify(s) : s;
}

function createLogger({ format, quiet = false, level = "info", out = process.stdout, err = process.stderr, base = {} } = {}) {
  const min = LEVELS[level] || LEVELS.info;
  const json = format === "json";
  function write(lvl, msg, fields, always = false) {
    if (!always && LEVELS[lvl] < min) return;
    if (!always && quiet && LEVELS[lvl] < LEVELS.warn) return;
    if (fields instanceof Error) fields = { err: fields };
    const f = { ...base, ...(fields || {}) };
    if (f.err) f.err = errInfo(f.err);
    const stream = LEVELS[lvl] >= LEVELS.warn ? err : out;
    let line;
    if (json) {
      try { line = JSON.stringify({ time: new Date().toISOString(), level: lvl, msg: String(msg), ...f }); }
      catch { line = JSON.stringify({ time: new Date().toISOString(), level: lvl, msg: String(msg) }); }
    } else {
      const extra = Object.entries(f).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => k === "err" ? `\n${v.stack || v.message || textValue(v)}` : `${k}=${textValue(v)}`);
      const tag = lvl === "info" || lvl === "debug" ? "" : `${lvl.toUpperCase()} `;
      line = `${new Date().toISOString().slice(11, 19)} ${tag}${msg}${extra.length ? " " + extra.join(" ") : ""}`;
    }
    try { stream.write(line + "\n"); } catch { /* Ausgabe weg (z. B. Pipe zu): nichts zu tun */ }
  }
  const log = (msg, fields) => write("info", msg, fields);
  for (const l of Object.keys(LEVELS)) log[l] = (msg, fields) => write(l, msg, fields);
  log.always = (msg, fields) => write("info", msg, fields, true); // z. B. "running": auch bei QUIET (Tests warten darauf)
  log.child = (more) => createLogger({ format, quiet, level, out, err, base: { ...base, ...more } });
  log.format = json ? "json" : "text";
  return log;
}

// Einstellungen aus der Umgebung: JSON in Produktion, sonst Text
function loggerFromEnv(env = process.env) {
  const f = String(env.LOG_FORMAT || "").toLowerCase();
  const format = f === "json" || f === "text" ? f : (env.NODE_ENV === "production" ? "json" : "text");
  const level = LEVELS[String(env.LOG_LEVEL || "").toLowerCase()] ? String(env.LOG_LEVEL).toLowerCase() : "info";
  return createLogger({ format, level, quiet: !!env.QUIET });
}

module.exports = { createLogger, loggerFromEnv, LEVELS };
