// Kleines tar.gz ohne Abhängigkeiten, für Sicherungen (lib/backup.js).
// Schreibt POSIX-ustar mit PAX-Kopf für lange Pfade, damit die Archive auch mit normalem "tar -xzf" lesbar sind.
// Gelesen werden nur normale Dateien und Ordner; Pfade mit "..", absolute Pfade und Links werden abgelehnt.
"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");
const { Readable, Writable } = require("stream");

const BLOCK = 512;

function header(name, size, type, mtime) {
  const h = Buffer.alloc(BLOCK);
  const put = (str, off, len) => h.write(str, off, len, "utf8");
  const oct = (n, off, len) => put(n.toString(8).padStart(len - 1, "0") + "\0", off, len);
  put(name, 0, 100);
  oct(type === "5" ? 0o755 : 0o644, 100, 8);
  oct(0, 108, 8); oct(0, 116, 8);
  oct(size, 124, 12);
  oct(Math.floor(mtime / 1000), 136, 12);
  h.fill(" ", 148, 156);          // Prüfsumme: erst Leerzeichen, dann berechnen
  put(type, 156, 1);
  put("ustar\0", 257, 6); put("00", 263, 2);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return h;
}

function pax(name) {
  // "<länge> path=<name>\n", die Länge zählt sich selbst mit
  const rec = (len) => `${len} path=${name}\n`;
  let len = Buffer.byteLength(rec(0));
  while (Buffer.byteLength(rec(len)) !== len) len = Buffer.byteLength(rec(len));
  const body = Buffer.from(rec(len));
  return [header("PaxHeader", body.length, "x", Date.now()), body, Buffer.alloc((BLOCK - body.length % BLOCK) % BLOCK)];
}

function entryHeader(name, size, type, mtime) {
  const short = Buffer.byteLength(name) <= 99 && /^[\x20-\x7e]*$/.test(name);
  return short ? [header(name, size, type, mtime)] : [...pax(name), header("long-name", size, type, mtime)];
}

// entries: async iterable von { name, file } (Datei von der Platte) oder { name, data } (Buffer).
// Dateien, die beim Lesen schon wieder fehlen (z. B. alte Spielversion gerade gelöscht), werden übersprungen;
// onSkip(name) bekommt Bescheid.
async function* tarStream(entries, onSkip = () => {}) {
  for await (const e of entries) {
    if (e.data) {
      yield* entryHeader(e.name, e.data.length, "0", Date.now());
      yield e.data;
      yield Buffer.alloc((BLOCK - e.data.length % BLOCK) % BLOCK);
      continue;
    }
    let fd;
    try { fd = fs.openSync(e.file, "r"); } catch { onSkip(e.name); continue; }
    try {
      const st = fs.fstatSync(fd);
      yield* entryHeader(e.name, st.size, "0", st.mtimeMs);
      let left = st.size;
      const buf = Buffer.alloc(1 << 20);
      while (left > 0) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, left), null);
        if (n === 0) break;   // Datei wurde kürzer: mit Nullen auffüllen, damit das Archiv lesbar bleibt
        left -= n;
        yield Buffer.from(buf.subarray(0, n));
      }
      if (left > 0) yield Buffer.alloc(left);
      yield Buffer.alloc((BLOCK - st.size % BLOCK) % BLOCK);
    } finally { fs.closeSync(fd); }
  }
  yield Buffer.alloc(BLOCK * 2);
}

async function writeTarGz(file, entries, onSkip) {
  await pipeline(Readable.from(tarStream(entries, onSkip)), zlib.createGzip({ level: 6 }), fs.createWriteStream(file));
}

// Sicherer Zielpfad oder Fehler
function safeName(name) {
  const n = name.replace(/\\/g, "/");
  if (!n || n.startsWith("/") || /^[a-z]:/i.test(n) || n.split("/").some(s => s === ".." || s === "")) throw new Error(`Unsicherer Pfad im Archiv: ${name}`);
  return n;
}

// Entpackt nach dir. Gibt die Liste der Dateien zurück ([{ name, size }]).
async function extractTarGz(file, dir) {
  const files = [];
  let buf = Buffer.alloc(0);
  let cur = null;            // { fd, left, pad }
  let paxName = null;
  let ended = false;
  const handle = () => {
    for (;;) {
      if (ended) return;
      if (cur) {
        if (cur.left > 0) {
          if (!buf.length) return;
          const n = Math.min(cur.left, buf.length);
          if (cur.fd !== null) fs.writeSync(cur.fd, buf, 0, n);
          else cur.body.push(buf.subarray(0, n));
          buf = buf.subarray(n); cur.left -= n;
          continue;
        }
        if (buf.length < cur.pad) return;
        buf = buf.subarray(cur.pad);
        if (cur.fd !== null) fs.closeSync(cur.fd);
        if (cur.onDone) cur.onDone(Buffer.concat(cur.body));
        cur = null;
        continue;
      }
      if (buf.length < BLOCK) return;
      const h = buf.subarray(0, BLOCK);
      buf = buf.subarray(BLOCK);
      if (h.every(b => b === 0)) { ended = true; return; }
      const str = (off, len) => { const s = h.subarray(off, off + len); const z = s.indexOf(0); return s.subarray(0, z < 0 ? len : z).toString("utf8"); };
      let sum = 0; for (let i = 0; i < BLOCK; i++) sum += (i >= 148 && i < 156) ? 32 : h[i];
      if (parseInt(str(148, 8).trim(), 8) !== sum) throw new Error("Archiv beschädigt (Prüfsumme eines Eintrags falsch)");
      const size = parseInt(str(124, 12).trim() || "0", 8);
      const type = str(156, 1) || "0";
      const prefix = str(345, 155);
      let name = paxName || (prefix ? prefix + "/" : "") + str(0, 100);
      paxName = null;
      const pad = (BLOCK - size % BLOCK) % BLOCK;
      if (type === "x") {
        cur = { fd: null, left: size, pad, body: [], onDone: (b) => { const m = /\d+ path=([^\n]*)\n/.exec(b.toString("utf8")); if (m) paxName = m[1]; } };
      } else if (type === "g") {
        cur = { fd: null, left: size, pad, body: [] };
      } else if (type === "5") {
        fs.mkdirSync(path.join(dir, safeName(name.replace(/\/$/, ""))), { recursive: true });
      } else if (type === "0" || type === "7") {
        name = safeName(name);
        const target = path.join(dir, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        files.push({ name, size });
        cur = { fd: fs.openSync(target, "w"), left: size, pad, body: [] };
      } else {
        throw new Error(`Nicht unterstützter Eintrag im Archiv (Typ ${type}): ${name}`);
      }
    }
  };
  await pipeline(fs.createReadStream(file), zlib.createGunzip(), new Writable({
    write(chunk, _enc, cb) { try { buf = buf.length ? Buffer.concat([buf, chunk]) : chunk; handle(); cb(); } catch (e) { cb(e); } },
    final(cb) { try { handle(); if (cur || !ended) throw new Error("Archiv unvollständig"); cb(); } catch (e) { cb(e); } },
  }));
  return files;
}

module.exports = { writeTarGz, extractTarGz, tarStream };
