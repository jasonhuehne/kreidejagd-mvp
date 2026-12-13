"use strict";
// Ankündigungs-Banner (Admin > Announcements): Text, optional Link, Zeitraum, an/aus, Stil.
// Erscheinen auf allen Plattformseiten direkt unter der Navigation; Besucher können sie wegklicken
// (der Browser merkt sich die ID). Es steht immer höchstens EIN Banner da: das neueste aktive,
// das der Besucher noch nicht geschlossen hat. Gespeichert in settings.announcements.
const crypto = require("crypto");

const LIMITS = { textMax: 200, linkMax: 300, linkTextMax: 40, max: 50, maxDays: 366 };
const STYLES = ["news", "jam", "warning"]; // grün (Standard), bunt wie der Jam-Hinweis, gelb (z. B. Wartung)

function err(status, message) { return Object.assign(new Error(message), { status }); }

// off = ausgeschaltet, scheduled = startet noch, live = sichtbar, ended = Zeitraum vorbei
function phase(a, now = Date.now()) {
  if (!a.on) return "off";
  if (a.startsAt && now < a.startsAt) return "scheduled";
  if (a.endsAt && now >= a.endsAt) return "ended";
  return "live";
}

function createAnnouncements({ store, audit = () => {} }) {
  const all = () => (store.getSettings().announcements || []).slice();
  const write = (list) => store.updateSettings({ announcements: list });

  // Alte Einzel-Ankündigung (PR 56, settings.announcement) einmalig übernehmen; gleiche ID, damit Weggeklicktes weg bleibt
  const old = store.getSettings().announcement;
  if (old && !store.getSettings().announcements) {
    const list = old.text ? [{ id: "a" + (old.at || 0), text: old.text, link: old.link || "", linkText: old.linkText || "", style: "news",
      startsAt: null, endsAt: null, on: !!old.on, createdAt: old.at || Date.now(), updatedAt: old.at || Date.now(), by: "" }] : [];
    store.updateSettings({ announcements: list, announcement: null });
  }

  function clean(input, prev) {
    const text = String(input.text ?? prev?.text ?? "").replace(/\s+/g, " ").trim();
    if (!text) throw err(400, "Write the announcement text first.");
    if (text.length > LIMITS.textMax) throw err(400, `The text can have at most ${LIMITS.textMax} characters.`);
    const link = String(input.link ?? prev?.link ?? "").trim();
    if (link.length > LIMITS.linkMax) throw err(400, "The link is too long.");
    if (link && !/^(https:\/\/[^\s]+|\/(?!\/)[^\s]*)$/.test(link)) throw err(400, "The link must start with https:// or /.");
    const linkText = String(input.linkText ?? prev?.linkText ?? "").trim().slice(0, LIMITS.linkTextMax);
    const style = input.style ?? prev?.style ?? "news";
    if (!STYLES.includes(style)) throw err(400, "Unknown style.");
    const time = (v, name) => {
      if (v === null || v === "" || v === undefined) return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) throw err(400, `Pick a valid ${name} time.`);
      return Math.round(n);
    };
    const startsAt = "startsAt" in input ? time(input.startsAt, "start") : prev?.startsAt ?? null;
    const endsAt = "endsAt" in input ? time(input.endsAt, "end") : prev?.endsAt ?? null;
    if (startsAt && endsAt && endsAt <= startsAt) throw err(400, "The end must be after the start.");
    if (startsAt && endsAt && endsAt - startsAt > LIMITS.maxDays * 864e5) throw err(400, `An announcement can run for at most ${LIMITS.maxDays} days.`);
    const on = "on" in input ? !!input.on : prev ? prev.on : true;
    return { text, link, linkText, style, startsAt, endsAt, on };
  }

  function create(admin, input) {
    const list = all();
    if (list.length >= LIMITS.max) throw err(400, `You can keep at most ${LIMITS.max} announcements. Delete old ones first.`);
    const now = Date.now();
    const a = { id: "an_" + crypto.randomBytes(5).toString("hex"), ...clean(input), createdAt: now, updatedAt: now, by: admin.email };
    write([a, ...list]);
    audit(admin.email, "announce-create", a.id, a.text);
    return a;
  }

  function update(admin, id, input) {
    const list = all();
    const i = list.findIndex(a => a.id === id);
    if (i < 0) throw err(404, "Announcement not found.");
    const prev = list[i];
    // Gleiche ID: wer sie weggeklickt hat, sieht sie nach einer Korrektur nicht wieder (neue Ankündigung = neu anlegen)
    const a = { ...prev, ...clean(input, prev), updatedAt: Date.now() };
    list[i] = a;
    write(list);
    const action = a.on !== prev.on ? (a.on ? "announce-on" : "announce-off") : "announce-edit";
    audit(admin.email, action, a.id, a.text);
    return a;
  }

  function remove(admin, id) {
    const list = all();
    const a = list.find(x => x.id === id);
    if (!a) throw err(404, "Announcement not found.");
    write(list.filter(x => x.id !== id));
    audit(admin.email, "announce-delete", a.id, a.text);
  }

  const view = (a, now) => ({ ...a, phase: phase(a, now) });
  const list = (now = Date.now()) => all().map(a => view(a, now));
  // Für Besucher: alle gerade sichtbaren, neueste (nach Start bzw. Anlage) zuerst
  function active(now = Date.now()) {
    return all().filter(a => phase(a, now) === "live")
      .sort((a, b) => (b.startsAt || b.createdAt) - (a.startsAt || a.createdAt))
      .slice(0, 10)
      .map(a => ({ id: a.id, text: a.text, link: a.link, linkText: a.linkText || "Learn more", style: a.style, endsAt: a.endsAt }));
  }

  return { LIMITS, STYLES, phase, list, active, create, update, remove };
}

module.exports = { createAnnouncements, phase, LIMITS, STYLES };
