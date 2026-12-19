// Bilder und Videos der Spielseite (Galerie unter Titelbild und Beschreibung). Nur der Ersteller lädt sie hoch, und nur
// auf der Edit-Seite (Jason 2026-12-19); ohne Uploads zeigt die Spielseite keinen Galerie-Bereich.
// Liegen unter <DATA_DIR>/media/<spiel-id>/<datei>; game.media = [{ id, file, kind: "image" | "video", bytes, at }].
// Bilder: PNG, JPEG, WebP (kein SVG). Videos: MP4 oder WebM, erkannt an den ersten Bytes, nicht am Dateinamen.
// Moderation: das Team entfernt einzelne Dateien auf der Spielseite (audit "game-media-remove"), gesperrte Spiele
// zeigen ihre Seite ohnehin nicht. Grenzen in COMMUNITY (lib/limits.js).
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { COMMUNITY } = require("./limits");
const { CommunityError } = require("./community");
const { imageType } = require("./cover");

const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", mp4: "video/mp4", webm: "video/webm" };
const FILE_RE = /^m-[a-z0-9]+\.(?:png|jpg|webp|mp4|webm)$/;
// HEIF/AVIF stecken auch in einem "ftyp"-Container, sind aber Bilder, die nicht jeder Browser zeigt
const NOT_VIDEO = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "avif", "avis", "qt  ", "crx "]);

function videoType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return "webm";
  if (buf.toString("ascii", 4, 8) === "ftyp" && !NOT_VIDEO.has(buf.toString("ascii", 8, 12))) return "mp4";
  return null;
}

function createMedia({ store, dataDir }) {
  const dir = (id) => path.join(dataDir, "media", id);
  const list = (g) => (g && Array.isArray(g.media) ? g.media : []);
  const url = (g, m) => `/media/${g.id}/${m.file}`;
  const view = (g) => list(g).map(m => ({ id: m.id, kind: m.kind, url: url(g, m), bytes: m.bytes }));

  function upload(game, buf) {
    const items = list(game);
    if (items.length >= COMMUNITY.mediaMax) throw new CommunityError(400, `A game page can have at most ${COMMUNITY.mediaMax} pictures and videos. Remove one first.`);
    const img = imageType(buf), vid = img ? null : videoType(buf);
    if (!img && !vid) throw new CommunityError(400, "Please use a picture (PNG, JPEG, WebP) or a video (MP4, WebM).");
    const max = img ? COMMUNITY.mediaImageMaxBytes : COMMUNITY.mediaVideoMaxBytes;
    if (buf.length > max) throw new CommunityError(413, `${img ? "A picture" : "A video"} can be at most ${max / 1048576} MB.`);
    const ext = img || vid;
    const id = crypto.randomBytes(5).toString("hex");
    const file = `m-${Date.now().toString(36)}${id.slice(0, 4)}.${ext}`;
    fs.mkdirSync(dir(game.id), { recursive: true });
    fs.writeFileSync(path.join(dir(game.id), file), buf);
    const g = store.gameById(game.id);
    if (!g) { fs.rmSync(dir(game.id), { recursive: true, force: true }); return null; }
    store.updateGame(g.id, { media: [...list(g), { id, file, kind: img ? "image" : "video", bytes: buf.length, at: Date.now() }] });
    return store.gameById(g.id);
  }

  function remove(game, mediaId) {
    const g = store.gameById(game.id), m = list(g).find(x => x.id === mediaId);
    if (!m) throw new CommunityError(404, "This picture or video doesn't exist (anymore).");
    store.updateGame(g.id, { media: list(g).filter(x => x.id !== mediaId) });
    fs.rmSync(path.join(dir(g.id), m.file), { force: true });
    return m;
  }

  // Neue Reihenfolge: alle vorhandenen IDs, jede genau einmal
  function reorder(game, ids) {
    const g = store.gameById(game.id), items = list(g);
    if (!Array.isArray(ids) || ids.length !== items.length || new Set(ids).size !== ids.length || !ids.every(id => items.some(m => m.id === id)))
      throw new CommunityError(400, "The order doesn't match the pictures and videos of this game.");
    store.updateGame(g.id, { media: ids.map(id => items.find(m => m.id === id)) });
    return store.gameById(g.id);
  }

  // Datei zum Ausliefern: nur eine, die in der Liste des Spiels steht
  function file(gameId, name) {
    if (!FILE_RE.test(name)) return null;
    const g = store.gameById(gameId);
    if (!g || !list(g).some(m => m.file === name)) return null;
    const p = path.join(dir(gameId), name);
    try { return { path: p, size: fs.statSync(p).size, type: MIME[path.extname(name).slice(1)] }; } catch { return null; }
  }

  return { upload, remove, reorder, file, view, list };
}

module.exports = { createMedia, videoType };
