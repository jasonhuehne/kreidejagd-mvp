"use strict";
// Feedback und Support (Beta): Nutzer schicken über "Feedback" (Kopfzeile/Fußzeile, jede Plattformseite) eine Nachricht.
// Admin > Feedback zeigt alles, mit Status neu/erledigt; Antworten gehen per Mail (comms.sendDirect, nur an Konten).
// Ohne Anmeldung geht es auch (z. B. gesperrte Konten: "Contact support"), dann mit freiwilliger E-Mail-Adresse.
// Gespeichert im Fach "feedback" (store.bucket). Beim Löschen eines Kontos geht sein Feedback mit (store.deleteUser).
const crypto = require("crypto");

const KINDS = { idea: "Idea", bug: "Something broke", question: "Question", other: "Other" };
const LIMITS = { textMin: 3, textMax: 2000, pageMax: 200, max: 5000 };
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

function err(status, message) { return Object.assign(new Error(message), { status }); }

function createFeedback({ store, now = () => Date.now() }) {
  const b = store.bucket("feedback");
  const all = () => b.values().sort((x, y) => y.at - x.at);

  function submit(user, input = {}) {
    const text = String(input.text || "").replace(/\r\n/g, "\n").trim();
    if (text.length < LIMITS.textMin) throw err(400, "Write a few words first.");
    if (text.length > LIMITS.textMax) throw err(400, `Please keep it under ${LIMITS.textMax} characters.`);
    const kind = KINDS[input.kind] ? input.kind : "other";
    let email = user ? user.email : String(input.email || "").trim().toLowerCase();
    if (email && !EMAIL_RE.test(email)) throw err(400, "That email address doesn't look right.");
    const page = String(input.page || "").replace(/[?#].*$/, "").slice(0, LIMITS.pageMax);
    const list = all();
    // Älteste erledigte zuerst entfernen, damit das Fach nicht unbegrenzt wächst
    if (list.length >= LIMITS.max) {
      const drop = list.filter(f => f.status === "done").pop() || list[list.length - 1];
      b.del(drop.id);
    }
    const f = { id: "f_" + crypto.randomBytes(6).toString("hex"), at: now(), userId: user ? user.id : null, email: email || null,
      kind, text, page: page.startsWith("/") ? page : "", status: "new", replies: [] };
    return b.put(f.id, f);
  }

  function list({ status } = {}) {
    return all().filter(f => !status || status === "all" || f.status === status).map(f => {
      const u = f.userId && store.userById(f.userId);
      return { ...f, handle: u ? u.handle || null : null, blocked: !!(u && u.blocked), hasAccount: !!u };
    });
  }
  const get = (id) => b.get(id);
  function setStatus(id, status) {
    if (!["new", "done"].includes(status)) throw err(400, "Unknown status.");
    const f = b.get(id); if (!f) throw err(404, "Feedback not found.");
    return b.update(id, { status, doneAt: status === "done" ? now() : null });
  }
  function addReply(id, reply) {
    const f = b.get(id); if (!f) throw err(404, "Feedback not found.");
    return b.update(id, { replies: [...(f.replies || []), { at: now(), ...reply }], status: "done", doneAt: now() });
  }
  function remove(id) { if (!b.get(id)) throw err(404, "Feedback not found."); b.del(id); }
  const openCount = () => b.values().filter(f => f.status === "new").length;
  const ofUser = (userId) => all().filter(f => f.userId === userId);

  return { KINDS, LIMITS, submit, list, get, setStatus, addReply, remove, openCount, ofUser };
}

module.exports = { createFeedback, KINDS };
