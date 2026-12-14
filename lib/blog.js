// Blog-Helfer (Jason 2026-12-14): Tags, Import einer .md-Datei mit Kopfzeilen, Bilder-Upload, Lesezeit und Bausteine für SEO.
// Bilder liegen unter <DATA_DIR>/blog-media/<hash>.<ext> und werden unter /blog-media/<datei> ausgeliefert (gehören zur Sicherung).
// Nur Rasterbilder (PNG, JPEG, WebP), kein SVG: das könnte Skripte enthalten, wenn man die Adresse direkt öffnet.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { imageType } = require("./cover");

const MEDIA_MAX_BYTES = 5 * 1024 * 1024;
const MAX_TAGS = 6, TAG_CHARS = 24;
const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
const MEDIA_RE = /^[a-f0-9]{16}\.(?:png|jpg|webp)$/;

// "Game Ideas, party games" -> ["game-ideas", "party-games"]; doppelte und leere fallen weg
function normalizeTags(input) {
  const list = Array.isArray(input) ? input : String(input || "").split(",");
  const out = [];
  for (const raw of list) {
    const t = String(raw).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/^#/, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, TAG_CHARS).replace(/-+$/, "");
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}
const tagLabel = (t) => String(t).replace(/-/g, " ");

// Eine .md-Datei in Felder zerlegen. Kopf wahlweise als YAML-Front-Matter (--- … ---) oder als HTML-Kommentar mit
// "Feld: Wert"-Zeilen. Ohne Titel im Kopf wird eine erste "# Überschrift" zum Titel (und aus dem Text genommen).
const KEYS = {
  title: "title", slug: "slug", address: "slug", url: "slug",
  excerpt: "excerpt", summary: "excerpt", description: "excerpt", "meta description": "excerpt", meta_description: "excerpt",
  tags: "tags", tag: "tags", categories: "tags", keywords: "tags",
  cover: "cover", image: "cover", cover_image: "cover", "cover image": "cover",
  coveralt: "coverAlt", cover_alt: "coverAlt", "cover alt": "coverAlt", image_alt: "coverAlt", alt: "coverAlt",
  seotitle: "seoTitle", seo_title: "seoTitle", "seo title": "seoTitle", meta_title: "seoTitle", "meta title": "seoTitle",
};
function unquote(v) { v = v.trim(); return /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v; }
function parseHead(lines) {
  const f = {};
  let listKey = null;
  for (const line of lines) {
    const item = line.match(/^\s*-\s+(.+)$/);
    if (item && listKey) { f[listKey] = [...(f[listKey] || []), unquote(item[1])]; continue; }
    const m = line.match(/^\s*([A-Za-z][A-Za-z _-]*?)\s*:\s*(.*)$/);
    if (!m) { listKey = null; continue; }
    const key = KEYS[m[1].toLowerCase()];
    listKey = null;
    if (!key) continue;
    let v = m[2].trim();
    if (key === "tags") {
      if (!v) { listKey = "tags"; f.tags = []; continue; }
      f.tags = v.replace(/^\[|\]$/g, "").split(",").map(unquote);
      continue;
    }
    if (key === "cover" || key === "slug") v = v.split(/\s+/)[0] || ""; // Adresse ohne Erklärung dahinter
    f[key] = unquote(v);
  }
  return f;
}
function parseMarkdownFile(text) {
  let s = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  let fields = {};
  const fm = s.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (fm) { fields = parseHead(fm[1].split("\n")); s = s.slice(fm[0].length); }
  else {
    const cm = s.match(/^\s*<!--([\s\S]*?)-->\s*\n?/);
    if (cm) { fields = parseHead(cm[1].split("\n")); s = s.slice(cm[0].length); }
  }
  s = s.replace(/^\s*<!--\s*BODY\s*-->\s*\n?/i, "");
  if (!fields.title) {
    const h = s.match(/^\s*#\s+(.+)\n?/);
    if (h) { fields.title = h[1].trim(); s = s.slice(h[0].length); }
  }
  if (fields.tags) fields.tags = normalizeTags(fields.tags);
  fields.body = s.replace(/^\n+/, "").replace(/\s+$/, "") + "\n";
  return fields;
}

const words = (md) => String(md || "").replace(/```[\s\S]*?```/g, " ").replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/[#>*_`\-\[\]()]/g, " ").split(/\s+/).filter(Boolean).length;
const readingMinutes = (md) => Math.max(1, Math.round(words(md) / 200));

// Verwandte Artikel: gleiche Tags zuerst, dann die neuesten
function related(post, all, n = 3) {
  const tags = new Set(post.tags || []);
  return all.filter((p) => p.id !== post.id)
    .map((p) => ({ p, score: (p.tags || []).filter((t) => tags.has(t)).length }))
    .sort((a, b) => b.score - a.score || (b.p.publishedAt || 0) - (a.p.publishedAt || 0))
    .slice(0, n).map((x) => x.p);
}

function createBlogMedia({ dataDir }) {
  const dir = path.join(dataDir, "blog-media");
  function save(buf) {
    const ext = imageType(buf);
    if (!ext) throw Object.assign(new Error("Use a PNG, JPEG or WebP picture."), { status: 400 });
    if (buf.length > MEDIA_MAX_BYTES) throw Object.assign(new Error(`The picture can be at most ${MEDIA_MAX_BYTES / 1048576} MB.`), { status: 413 });
    fs.mkdirSync(dir, { recursive: true });
    const file = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16) + "." + ext;
    const p = path.join(dir, file);
    if (!fs.existsSync(p)) fs.writeFileSync(p, buf);
    return { file, url: "/blog-media/" + file, bytes: buf.length };
  }
  function read(file) {
    if (!MEDIA_RE.test(file)) return null;
    try { return { data: fs.readFileSync(path.join(dir, file)), type: MIME[file.split(".").pop()] }; } catch { return null; }
  }
  return { save, read };
}

module.exports = { normalizeTags, tagLabel, parseMarkdownFile, words, readingMinutes, related, createBlogMedia, MEDIA_MAX_BYTES, MAX_TAGS };
