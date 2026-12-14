// Kleiner, sicherer Markdown-Renderer für Blog und Mails (nur Admins schreiben, trotzdem wird alles escaped).
// Kann: # Überschriften, Absätze, **fett**, *kursiv*, `code`, ```Codeblöcke```, [Links](https://…),
// ![Bilder](https://…), - / 1. Listen, > Zitate, --- Trennlinie. Links und Bilder nur http(s) oder relativ (/…).
"use strict";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u, base = "") => {
  u = String(u).trim();
  if (/^https?:\/\//i.test(u)) return u;
  if (/^mailto:[^\s]+$/i.test(u)) return u;
  if (/^\/(?!\/)/.test(u)) return base + u; // relativ zur eigenen Seite (in Mails mit voller Adresse)
  return null;
};

// Inline-Formatierung auf bereits escaptem Text
function inline(text, opts) {
  const codes = [];
  let s = esc(text).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
    const u = safeUrl(url.replace(/&amp;/g, "&"), opts.base);
    return u ? `<img src="${esc(u)}" alt="${alt}"${opts.lazy ? ' loading="lazy" decoding="async"' : ""} style="max-width:100%;height:auto">` : m;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
    const u = safeUrl(url.replace(/&amp;/g, "&"), opts.base);
    // Fremde Seiten in neuem Tab (keine Sackgassen, Jason 2026-12-14); eigene Seiten im selben Tab
    const away = /^https?:\/\//i.test(u) && !(opts.base && u.startsWith(opts.base));
    return u ? `<a href="${esc(u)}"${away ? ' target="_blank" rel="noopener"' : ""}${opts.linkStyle ? ` style="${opts.linkStyle}"` : ""}>${label}</a>` : m;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

function render(md, opts = {}) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [], list = null, quote = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(" "), opts)}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map(i => `<li>${inline(i, opts)}</li>`).join("")}</${list.tag}>`); list = null; } };
  const flushQuote = () => { if (quote.length) { out.push(`<blockquote>${inline(quote.join(" "), opts)}</blockquote>`); quote = []; } };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flushAll();
      const code = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    let m;
    if (!line.trim()) { flushAll(); continue; }
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { flushAll(); const n = m[1].length + 1; out.push(`<h${n}>${inline(m[2], opts)}</h${n}>`); continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { flushAll(); out.push("<hr>"); continue; }
    if ((m = line.match(/^>\s?(.*)$/))) { flushPara(); flushList(); quote.push(m[1]); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/)) || (m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara(); flushQuote();
      const tag = /^\s*\d/.test(line) ? "ol" : "ul";
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push(m[1]); continue;
    }
    if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += " " + line.trim(); continue; }
    flushList(); flushQuote();
    para.push(line.trim());
  }
  flushAll();
  return out.join("\n");
}

// Reiner Text (für den Text-Teil von Mails und Vorschautexte)
function toText(md) {
  return String(md || "")
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```/g, ""))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/^#{1,3}\s+/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1$2").replace(/`([^`]+)`/g, "$1")
    .replace(/^>\s?/gm, "").trim();
}

function excerpt(md, n = 200) {
  const t = toText(md).replace(/\s+/g, " ").replace(/\s\(https?:[^)]+\)/g, "");
  return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, "") + " …" : t;
}

module.exports = { render, toText, excerpt, esc };
