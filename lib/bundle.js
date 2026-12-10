// Spiele aus mehreren Dateien: Pfade prüfen, Limits durchsetzen, ZIP-Dateien auspacken.
// Ein Spiel ist ein kleiner Ordner mit index.html als Startdatei und beliebigen weiteren Dateien
// (Bilder, Sounds, JS, CSS, JSON, Schriften). Ohne externe Abhängigkeit: ZIP liest Node selbst (zlib).
"use strict";
const zlib = require("zlib");

class BundleError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Erlaubte Dateitypen und wie sie ausgeliefert werden. Alles andere (z. B. .exe, .php) wird abgelehnt.
const TYPES = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4",
  ".aac": "audio/aac", ".flac": "audio/flac", ".weba": "audio/webm",
  ".mp4": "video/mp4", ".webm": "video/webm",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream", ".atlas": "text/plain; charset=utf-8", ".fnt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};
// Diese Dateien prüft die Moderation inhaltlich (Text). Bilder/Sounds: später externer Dienst.
const TEXT_EXT = new Set([".html", ".htm", ".js", ".mjs", ".css", ".json", ".txt", ".md", ".csv", ".xml", ".svg", ".gltf", ".atlas", ".fnt", ".map"]);

const extOf = (p) => { const m = /\.[a-z0-9]+$/i.exec(p); return m ? m[0].toLowerCase() : ""; };
const mimeOf = (p) => TYPES[extOf(p)] || "application/octet-stream";
const isText = (p) => TEXT_EXT.has(extOf(p));
const isHtml = (p) => /\.html?$/i.test(p);

// Systemmüll aus ZIPs und Ordnern (macOS, Windows, Git, Editoren) still überspringen
const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini|\.git|\.svn|\.idea|\.vscode|node_modules)(\/|$)|(^|\/)\._/;

// Pfad bereinigen: nur relative Pfade innerhalb des Spiels, keine "..", keine Steuerzeichen.
function cleanPath(raw) {
  let p = String(raw || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  if (!p || p.startsWith("/") || /^[a-z]:/i.test(p)) throw new BundleError(400, `Invalid file path “${String(raw).slice(0, 80)}”: use relative paths like “img/star.png”.`);
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(p)) throw new BundleError(400, "File paths must not contain control characters.");
  const parts = p.split("/").filter(s => s !== "" && s !== ".");
  if (parts.some(s => s === "..")) throw new BundleError(400, `Invalid file path “${p.slice(0, 80)}”: “..” is not allowed.`);
  p = parts.join("/");
  if (p.length > 200 || parts.length > 10) throw new BundleError(400, `File path too long: “${p.slice(0, 80)}…”.`);
  return p;
}

// ---------- ZIP lesen ----------
// Nur was Packprogramme wirklich erzeugen: Methode 0 (gespeichert) und 8 (Deflate), kein Passwort.
// Schutz gegen ZIP-Bomben: entpackte Größe wird vorher und beim Entpacken begrenzt.
function readZip(buf, { maxFiles, maxFileBytes, maxTotalBytes }) {
  const bad = (msg = "This ZIP file couldn't be read.") => new BundleError(400, msg);
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw bad("This doesn't look like a ZIP file.");
  // Ende des zentralen Verzeichnisses suchen (steht am Schluss, max. 64 KB Kommentar dahinter)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw bad();
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw bad("ZIP64 files aren't supported. Please use a regular ZIP.");
  if (count > maxFiles * 2 + 100) throw new BundleError(413, `Too many files in the ZIP (max ${maxFiles}).`);
  const out = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw bad();
    const flags = buf.readUInt16LE(off + 8), method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20), usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nlen).toString(flags & 0x800 ? "utf8" : "latin1");
    off += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue; // Ordner-Eintrag
    if (JUNK.test(name)) continue;
    if (flags & 1) throw bad("Password-protected ZIP files aren't supported.");
    if (usize > maxFileBytes) throw new BundleError(413, `“${name}” is too large (max ${maxFileBytes / 1048576} MB per file).`);
    total += usize;
    if (total > maxTotalBytes) throw new BundleError(413, `The game is too large unpacked (max ${maxTotalBytes / 1048576} MB).`);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw bad();
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.slice(start, start + csize);
    if (raw.length !== csize) throw bad();
    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) }); } catch { throw bad(`“${name}” in the ZIP couldn't be unpacked.`); }
    } else throw bad(`“${name}” uses a ZIP compression we don't support. Please use a regular ZIP.`);
    if (data.length !== usize) throw bad();
    out.push({ path: name, data });
  }
  return out;
}

// ---------- Dateiliste prüfen ----------
// Eingabe: [{ path, data: Buffer }]. Ausgabe: Map(pfad -> Buffer), sortiert, mit index.html.
function normalize(list, { maxFiles, maxFileBytes, maxTotalBytes }) {
  let entries = [];
  for (const f of list) {
    const raw = String(f.path || "").replace(/\\/g, "/");
    if (JUNK.test(raw)) continue;
    entries.push({ path: cleanPath(raw), data: f.data });
  }
  if (!entries.length) throw new BundleError(400, "No files found.");
  // Liegt alles in genau einem Ordner (typisch bei ZIPs und Ordner-Uploads), diesen Ordner weglassen
  while (entries.every(e => e.path.includes("/"))) {
    const top = entries[0].path.split("/")[0];
    if (!entries.every(e => e.path.startsWith(top + "/"))) break;
    entries = entries.map(e => ({ ...e, path: e.path.slice(top.length + 1) }));
  }
  // Nur eine HTML-Datei ganz oben, aber nicht index.html? Dann ist sie die Startdatei.
  if (!entries.some(e => e.path === "index.html")) {
    const tops = entries.filter(e => !e.path.includes("/") && isHtml(e.path));
    const idx = entries.find(e => e.path === "index.htm");
    if (idx) idx.path = "index.html";
    else if (tops.length === 1) tops[0].path = "index.html";
    else throw new BundleError(400, tops.length
      ? `Several HTML files but no index.html (${tops.map(e => e.path).slice(0, 5).join(", ")}). Name the start page index.html.`
      : "No index.html found. A game needs an index.html as its start page.");
  }
  if (entries.length > maxFiles) throw new BundleError(413, `Too many files (${entries.length}, max ${maxFiles}).`);
  const files = new Map();
  let total = 0;
  for (const e of entries) {
    const key = e.path.toLowerCase();
    if ([...files.keys()].some(k => k.toLowerCase() === key)) throw new BundleError(400, `“${e.path}” appears twice.`);
    if (!TYPES[extOf(e.path)]) throw new BundleError(415, `“${e.path}”: this file type isn't allowed. Allowed are web files, images, sounds, fonts and data files.`);
    if (e.data.length > maxFileBytes) throw new BundleError(413, `“${e.path}” is too large (max ${maxFileBytes / 1048576} MB per file).`);
    total += e.data.length;
    files.set(e.path, e.data);
  }
  if (total > maxTotalBytes) throw new BundleError(413, `The game is too large (${(total / 1048576).toFixed(1)} MB, max ${maxTotalBytes / 1048576} MB).`);
  return new Map([...files.entries()].sort(([a], [b]) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b))));
}

// Pfade, die mit "/" beginnen, zeigen auf die Plattform statt aufs Spiel. Liefert Hinweise.
function rootPathWarnings(files) {
  const found = new Set();
  const OK = /^\/(?:multiplayer\.js|host\.js|ws)\b/;
  for (const [p, data] of files) {
    if (!isHtml(p) && !/\.(css|js|mjs)$/i.test(p)) continue;
    const s = data.toString("utf8");
    const re = /(?:\b(?:src|href)\s*=\s*["']|url\(\s*["']?|\b(?:import|from)\s+["']|fetch\(\s*["'`])(\/(?!\/)[^"'`)\s]*)/gi;
    let m;
    while ((m = re.exec(s)) && found.size < 5) if (!OK.test(m[1])) found.add(`${p}: ${m[1].slice(0, 60)}`);
  }
  return found.size ? [`Paths starting with “/” won't find your files. Use relative paths instead (e.g. “img/star.png” instead of “/img/star.png”). Found: ${[...found].join("; ")}`] : [];
}

// Dateien im JSON-Format (Connector, Dashboard-Ordner-Upload):
// [{ path: "img/star.png", content: "iVBOR…", encoding: "base64" }, { path: "game.js", content: "…" }]
function fromJson(arr, maxFiles) {
  if (!Array.isArray(arr)) throw new BundleError(400, "files must be a list of { path, content, encoding }.");
  if (arr.length > maxFiles) throw new BundleError(413, `Too many files (${arr.length}, max ${maxFiles}).`);
  return arr.map((f, i) => {
    if (!f || typeof f.path !== "string" || typeof f.content !== "string") throw new BundleError(400, `files[${i}] needs a path and a content (text).`);
    const enc = f.encoding || "utf8";
    if (enc !== "utf8" && enc !== "base64") throw new BundleError(400, `files[${i}] (${f.path}): encoding must be "utf8" or "base64".`);
    if (enc === "base64") {
      const b64 = f.content.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) throw new BundleError(400, `files[${i}] (${f.path}) isn't valid base64.`);
      return { path: f.path, data: Buffer.from(b64, "base64") };
    }
    return { path: f.path, data: Buffer.from(f.content, "utf8") };
  });
}

module.exports = { BundleError, readZip, normalize, fromJson, cleanPath, rootPathWarnings, mimeOf, isText, isHtml, extOf, TYPES };
