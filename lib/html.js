// HTML-Escaping für alles, was der Server als HTML ausgibt (Seiten, Mails, Rechtstexte, Markdown, SEO).
// Eine Stelle statt eigener Kopien in jedem Modul.
"use strict";
const MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => MAP[c]);
module.exports = { esc };
