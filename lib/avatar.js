// Profilbilder: eigenes, quadratisches Bild statt des erzeugten Pixel-Avatars (Konto > Profile & account).
// Der Pixel-Avatar bleibt Standard und Rückfall. Liegen unter <DATA_DIR>/avatars/<user-id>/<datei>;
// user.avatar = { file, at }. Öffentliche Adresse über den Benutzernamen (/avatars/<name>/<datei>), damit keine
// Account-ID sichtbar wird; ohne Benutzernamen oder bei gesperrtem Account wird kein Bild gezeigt.
// Moderation: das Team entfernt Bilder im Admin (Accounts → "Remove picture"), audit "user-avatar-remove".
"use strict";
const fs = require("fs");
const path = require("path");
const { COMMUNITY } = require("./limits");
const { CommunityError } = require("./community");
const { imageType } = require("./cover");

const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
const FILE_RE = /^a-[a-z0-9]+\.(?:png|jpg|webp)$/;
const OFFICIAL_AVATAR = "/img/avatar-official.svg";

function createAvatars({ store, dataDir }) {
  const dir = (userId) => path.join(dataDir, "avatars", userId);

  // Offizieller Account ohne eigenes Bild: das Pixel-Maskottchen (Jason 2026-12-19)
  const url = (u) => u && u.handle && !u.blocked && u.avatar && u.avatar.file ? `/avatars/${u.handle}/${u.avatar.file}` : u && u.official && u.handle && !u.blocked ? OFFICIAL_AVATAR : null;

  function upload(user, buf) {
    if (buf.length > COMMUNITY.avatarMaxBytes) throw new CommunityError(413, `The picture can be at most ${COMMUNITY.avatarMaxBytes / 1024} KB.`);
    const ext = imageType(buf);
    if (!ext) throw new CommunityError(400, "Please use a PNG, JPEG or WebP picture.");
    const d = dir(user.id);
    fs.mkdirSync(d, { recursive: true });
    const file = `a-${Date.now().toString(36)}.${ext}`;
    fs.writeFileSync(path.join(d, file), buf);
    const old = user.avatar && user.avatar.file;
    store.updateUser(user.id, { avatar: { file, at: Date.now() } });
    if (old && old !== file) fs.rmSync(path.join(d, old), { force: true });
    return store.userById(user.id);
  }
  function remove(userId) {
    fs.rmSync(dir(userId), { recursive: true, force: true });
    if (store.userById(userId)) store.updateUser(userId, { avatar: null });
  }
  const load = (u) => { try { return { data: fs.readFileSync(path.join(dir(u.id), u.avatar.file)), type: MIME[path.extname(u.avatar.file).slice(1)] }; } catch { return null; } };
  // Ausliefern: nur das aktuelle Bild eines sichtbaren Profils
  function read(handle, file) {
    if (!FILE_RE.test(file)) return null;
    const u = handle && store.userByHandle(handle);
    if (!u || url(u) !== `/avatars/${u.handle}/${file}`) return null;
    return load(u);
  }
  // Fürs Admin: auch gesperrte Accounts und Accounts ohne Benutzernamen
  const readFor = (u) => u && u.avatar && FILE_RE.test(u.avatar.file || "") ? load(u) : null;

  return { url, upload, remove, read, readFor };
}

module.exports = { createAvatars };
