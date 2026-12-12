// Game Jams (Jason 2026-12-12): Teilnahme über einen festen Tag.
// - Das Team legt im Admin einen Jam an: Titel, Tag, Zeitraum, Regeln (Markdown), optional Ankündigungsleiste.
// - Wer einem öffentlichen Spiel den Tag eines veröffentlichten Jams gibt, nimmt automatisch teil,
//   aber NUR während der Jam offen ist (Start bis Ende). Vorher/nachher lehnt der Server den Tag ab.
// - Teilnahme wird am Spiel vermerkt (game.jamEntries[jamId] = Zeitpunkt). Wer den Tag entfernt, ist raus;
//   nach dem Ende lässt er sich nicht wieder setzen. Private/ungelistete Spiele können nicht teilnehmen.
// - Entwürfe (nicht veröffentlicht) sperren ihren Tag noch nicht, damit nichts vorab durchsickert.
"use strict";
const crypto = require("crypto");

const LIMITS = { titleMax: 80, summaryMax: 300, bodyMax: 20000, maxDays: 92, bannerMax: 200 };
const err = (status, message) => Object.assign(new Error(message), { status });
const fmt = (t) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });

// Gleiche Regeln wie eigene Tags (lib/games.js checkTags), damit ein Jam-Tag immer auch ein gültiger Spiel-Tag ist
function normTag(raw, maxChars = 20) {
  const tag = String(raw || "").toLowerCase().replace(/^#/, "").replace(/\s+/g, " ").trim();
  if (tag.length < 2 || tag.length > maxChars) throw err(400, `The jam tag needs 2 to ${maxChars} characters.`);
  if (!/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(tag)) throw err(400, "The jam tag can only have letters, numbers, spaces and hyphens.");
  return tag;
}

function phase(j, now = Date.now()) { return now < j.startsAt ? "upcoming" : now < j.endsAt ? "open" : "ended"; }

function createJams({ store, audit = () => {}, slugify, tagMaxChars = 20 }) {
  const live = () => store.allJams().filter(j => j.status === "published");
  // Veröffentlichter Jam mit diesem Tag (bei mehreren: der offene, sonst der nächste/letzte)
  function byTag(tag) {
    const list = live().filter(j => j.tag === tag);
    return list.find(j => phase(j) === "open") || list.find(j => phase(j) === "upcoming") || list[0] || null;
  }

  function uniqueSlug(want, selfId) {
    const base = slugify(want); let s = base, n = 2;
    while (true) { const o = store.jamBySlug(s); if (!o || o.id === selfId) return s; s = `${base}-${n++}`; }
  }
  const time = (v, label) => {
    const n = typeof v === "number" ? v : Date.parse(String(v || ""));
    if (!Number.isFinite(n) || n <= 0) throw err(400, `Please set the ${label}.`);
    return n;
  };

  function save(admin, b, existing) {
    const j = existing ? { ...existing } : { id: "j_" + crypto.randomBytes(6).toString("hex"), status: "draft", banner: true, createdAt: Date.now(), createdBy: admin.email, summary: "", body: "" };
    if (b.title !== undefined) j.title = String(b.title).trim().slice(0, LIMITS.titleMax);
    if (!j.title) throw err(400, "The jam needs a title.");
    if (b.tag !== undefined) {
      const tag = normTag(b.tag, tagMaxChars);
      if (existing && existing.tag !== tag && existing.status === "published" && phase(existing) !== "upcoming" && Object.keys(entriesRaw(existing)).length)
        throw err(409, "Games already joined with the old tag. The tag can't change after the jam started.");
      j.tag = tag;
    }
    if (!j.tag) throw err(400, "The jam needs a tag.");
    if (b.summary !== undefined) j.summary = String(b.summary).trim().slice(0, LIMITS.summaryMax);
    if (b.body !== undefined) j.body = String(b.body).slice(0, LIMITS.bodyMax);
    if (b.startsAt !== undefined) j.startsAt = time(b.startsAt, "start");
    if (b.endsAt !== undefined) j.endsAt = time(b.endsAt, "end");
    if (!j.startsAt || !j.endsAt) throw err(400, "Please set start and end.");
    if (j.endsAt <= j.startsAt) throw err(400, "The jam has to end after it starts.");
    if (j.endsAt - j.startsAt > LIMITS.maxDays * 86400000) throw err(400, `A jam can last at most ${LIMITS.maxDays} days.`);
    if (b.banner !== undefined) j.banner = !!b.banner;
    if (b.slug !== undefined || !j.slug) j.slug = uniqueSlug(b.slug || j.title, j.id);
    // Zwei veröffentlichte Jams mit gleichem Tag dürfen sich zeitlich nicht überschneiden
    const clash = live().find(o => o.id !== j.id && o.tag === j.tag && o.startsAt < j.endsAt && j.startsAt < o.endsAt);
    if (clash && (b.status === "published" || j.status === "published")) throw err(409, `The jam “${clash.title}” uses the same tag at the same time.`);
    let action = existing ? "jam-edit" : "jam-create";
    if (b.status === "published" && j.status !== "published") { j.status = "published"; j.publishedAt = j.publishedAt || Date.now(); action = "jam-publish"; }
    if (b.status === "draft" && j.status !== "draft") { j.status = "draft"; action = "jam-unpublish"; }
    j.updatedAt = Date.now();
    store.putJam(j);
    audit(admin.email, action, j.slug, `${j.title} · #${j.tag}`);
    return j;
  }
  function remove(admin, j) { store.deleteJam(j.id); audit(admin.email, "jam-delete", j.slug, j.title); }

  // Alle Spiele, die sich angemeldet haben (ungefiltert; Sichtbarkeit/Sperre prüft der Server)
  function entriesRaw(j) {
    const out = {};
    for (const g of store.allGames()) if (g.jamEntries && g.jamEntries[j.id] && (g.tags || []).includes(j.tag)) out[g.id] = g.jamEntries[j.id];
    return out;
  }
  function entries(j, visible = (g) => g.visibility === "public") {
    return store.allGames().filter(g => g.jamEntries && g.jamEntries[j.id] && (g.tags || []).includes(j.tag) && visible(g))
      .sort((a, b) => a.jamEntries[j.id] - b.jamEntries[j.id]);
  }
  // Jams, an denen ein Spiel teilnimmt (für Spielseite, Karten)
  function ofGame(g) {
    if (!g.jamEntries) return [];
    return Object.keys(g.jamEntries).map(id => store.jamById(id)).filter(j => j && j.status === "published" && (g.tags || []).includes(j.tag));
  }

  // Aufgerufen von games.update, wenn sich Tags ändern. Gibt { jamEntries } zurück oder wirft.
  function tagsChanged(game, newTags, visibility, now = Date.now()) {
    const old = game.tags || [], entriesOf = { ...(game.jamEntries || {}) };
    for (const t of newTags.filter(t => !old.includes(t))) {
      const j = byTag(t);
      if (!j) continue;
      const ph = phase(j, now);
      if (ph === "upcoming") throw err(400, `“${t}” is the tag of the jam “${j.title}”. You can add it once the jam opens (${fmt(j.startsAt)}).`);
      if (ph === "ended") throw err(400, `“${t}” is the tag of the jam “${j.title}”, which ended on ${fmt(j.endsAt)}. Entries are closed.`);
      if (visibility !== "public") throw err(400, `Only public games can join the jam “${j.title}”. Make the game public first.`);
      entriesOf[j.id] = now;
    }
    for (const t of old.filter(t => !newTags.includes(t))) {
      for (const j of live().filter(j => j.tag === t)) delete entriesOf[j.id];
    }
    return { jamEntries: entriesOf };
  }

  function publicView(j, extra = {}) {
    return { slug: j.slug, title: j.title, tag: j.tag, summary: j.summary || "", startsAt: j.startsAt, endsAt: j.endsAt, phase: phase(j), ...extra };
  }
  function listPublic() {
    const order = { open: 0, upcoming: 1, ended: 2 };
    return live().sort((a, b) => order[phase(a)] - order[phase(b)] || (phase(a) === "ended" ? b.endsAt - a.endsAt : a.startsAt - b.startsAt));
  }

  // Ankündigungsleiste: eigene Ankündigung aus dem Admin hat Vorrang, sonst offener/bald startender Jam mit banner
  function banner(settings, now = Date.now()) {
    const a = settings.announcement;
    if (a && a.on && a.text) return { id: "a" + (a.at || 0), text: a.text, link: a.link || "", linkText: a.linkText || "Learn more" };
    const soon = 7 * 86400000;
    const j = listPublic().find(j => j.banner && (phase(j, now) === "open" || (phase(j, now) === "upcoming" && j.startsAt - now < soon)));
    if (!j) return null;
    const open = phase(j, now) === "open";
    return { id: j.id + (open ? "o" : "u"), jam: j.slug, endsAt: j.endsAt, startsAt: j.startsAt,
      text: open ? `Game jam “${j.title}” is open. Tag your game “${j.tag}” to join.` : `Game jam “${j.title}” starts soon.`,
      link: `/jams/${j.slug}`, linkText: open ? "How to join" : "See the jam" };
  }

  return { LIMITS, phase, save, remove, entries, entriesRaw, ofGame, tagsChanged, byTag, publicView, listPublic, banner, fmt };
}

module.exports = { createJams, phase, normTag, LIMITS };
