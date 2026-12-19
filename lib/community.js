// Spielseiten-Community: öffentliche Profile (Benutzername statt E-Mail), Likes, Kommentare, Melden.
// Liken und Kommentieren nur mit Account (Jason 2026-12-11), Spielen und Lesen ohne.
// Jugendschutz: Wortfilter (Standardliste + Admin-Wortliste) lehnt ab statt zu maskieren, Links werden entfernt,
// Profilbilder nur als zugeschnittenes Bild mit Entfernen im Admin (lib/avatar.js), keine Direktnachrichten, frische Accounts warten kurz, gemeldete Kommentare verschwinden bis zur Prüfung.
"use strict";
const crypto = require("crypto");
const { isOffensive } = require("./wordfilter");
const { COMMUNITY } = require("./limits");
const { mergeLinks, publicLinks } = require("./links");

class CommunityError extends Error { constructor(status, message) { super(message); this.status = status; } }
const err = (status, message) => { throw new CommunityError(status, message); };

// Steuerzeichen, unsichtbare Zeichen und Richtungswechsel raus; Zeilenumbrüche (max. 2 hintereinander) bleiben
function cleanMultiline(text, max) {
  return String(text == null ? "" : text)
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}
const LINK_RE = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|de|ru|xyz|gg|ly|me|co|app|link|site|info|biz|tk|top|tv|to|cc|be|at|ch|uk|us)\b(?:\/\S*)?/gi;
const hasLink = (t) => { LINK_RE.lastIndex = 0; return LINK_RE.test(t); };

const HANDLE_RE = /^[a-z0-9_]+$/i;
const RESERVED = ["admin", "admins", "administrator", "mod", "mods", "moderator", "support", "help", "team", "staff", "official", "system", "root",
  "hostjam", "lobbly", "spielhafen", "anthropic", "claude", "openai", "chatgpt", "gemini", "google", "null", "undefined", "me", "you", "deleted"];

function createCommunity({ store, avatarUrl = () => null, blockedWords = () => [], isAdmin = () => false, allow = () => true, siteName = "", ownHosts = [], log = () => {}, notify = () => {}, now = () => Date.now() }) {
  const words = () => blockedWords() || [];
  const offensive = (t) => isOffensive(t, words());

  // ---------- Profil ----------
  function checkHandle(raw, self) {
    const h = String(raw == null ? "" : raw).trim();
    if (h.length < COMMUNITY.handleMin || h.length > COMMUNITY.handleMax) err(400, `Your username needs ${COMMUNITY.handleMin} to ${COMMUNITY.handleMax} characters.`);
    if (!HANDLE_RE.test(h)) err(400, "Use only letters, numbers and _ in your username.");
    if (/^\d+$/.test(h)) err(400, "Your username can't be only numbers.");
    const lc = h.toLowerCase();
    // Der offizielle Account (Admin > Official) darf den Plattform-Namen tragen, sonst niemand
    if (!self.official && (RESERVED.includes(lc) || (siteName && lc.includes(siteName.toLowerCase())))) err(400, "That username is reserved. Please pick another one.");
    if (offensive(h) || offensive(h.replace(/_/g, " "))) err(400, "That username contains a word that isn't allowed. Please pick another one.");
    const taken = store.userByHandle(h);
    if (taken && taken.id !== self.id) err(409, "That username is taken. Please pick another one.");
    return h;
  }
  function updateProfile(user, { handle, bio, hiddenGames, pinnedGame, links } = {}) {
    const patch = {};
    // Welche eigenen öffentlichen Spiele das Profil zeigt: ausgeblendete IDs und ein angeheftetes Spiel oben
    const own = (id) => { const g = store.gameById(String(id || "")); return g && g.ownerId === user.id ? g : null; };
    if (hiddenGames !== undefined) {
      if (!Array.isArray(hiddenGames)) err(400, "hiddenGames must be a list of game ids.");
      patch.hiddenGames = [...new Set(hiddenGames.map(String))].filter(own).slice(0, 200);
    }
    if (pinnedGame !== undefined) {
      if (pinnedGame !== null && !own(pinnedGame)) err(404, "Game not found.");
      patch.pinnedGame = pinnedGame || null;
    }
    if (handle !== undefined) patch.handle = checkHandle(handle, user);
    if (bio !== undefined) {
      const b = cleanMultiline(bio, COMMUNITY.bioMaxChars);
      if (b && hasLink(b)) err(400, "Links aren't allowed in your profile.");
      if (b && offensive(b)) err(400, "Your profile text contains a word that isn't allowed.");
      patch.bio = b;
    }
    // Social-Links (lib/links.js): nur https, bekannte Netzwerke mit festem Pfad, dazu eine eigene Website
    if (links !== undefined) {
      try { patch.links = mergeLinks(user.links, links, { ownHosts: ownHosts.filter(Boolean), offensive }); }
      catch (e) { err(400, e.message); }
    }
    if (!user.handle && !patch.handle) err(400, "Pick a username first.");
    return store.updateUser(user.id, patch);
  }
  // Öffentliche Sicht auf einen Account: nie die E-Mail
  const publicUser = (u) => u && u.handle && !u.blocked ? { handle: u.handle, avatar: avatarUrl(u), bio: u.bio || "", links: publicLinks(u.links), since: u.createdAt, ...(u.official ? { official: true } : {}) } : null;

  // ---------- Likes ----------
  function likeInfo(gameId, user) {
    const l = store.likesOf(gameId);
    return { likes: Object.keys(l).length, liked: !!(user && l[user.id]) };
  }
  function setLike(user, game, on) {
    if (!allow("like:" + user.id, COMMUNITY.likesPerMinute, 60 * 1000)) err(429, "Slow down a little, then try again.");
    store.setLike(game.id, user.id, !!on);
    return likeInfo(game.id, user);
  }

  // ---------- Kommentare ----------
  // status: "visible" | "hidden" (vom Ersteller/Admin oder nach Meldungen ausgeblendet) | "deleted"
  function canModerate(user, game) { return !!user && (user.id === game.ownerId || isAdmin(user)); }

  function addComment(user, game, { text, parentId } = {}) {
    if (!user.handle) err(409, "Pick a username before you comment.");
    if (game.commentsOff && !canModerate(user, game)) err(403, "Comments are turned off for this game.");
    if (now() - (user.createdAt || 0) < COMMUNITY.newAccountWaitMs && !canModerate(user, game)) {
      const min = Math.ceil((COMMUNITY.newAccountWaitMs - (now() - (user.createdAt || 0))) / 60000);
      err(403, `New accounts can comment after a short wait. Please try again in ${min} min.`);
    }
    const t = cleanMultiline(text, COMMUNITY.commentMaxChars + 1);
    if (!t) err(400, "Write something first.");
    if (t.length > COMMUNITY.commentMaxChars) err(400, `Comments can be at most ${COMMUNITY.commentMaxChars} characters.`);
    if (hasLink(t)) err(400, "Links aren't allowed in comments.");
    if (offensive(t)) err(400, "Your comment contains a word that isn't allowed. Please keep it friendly.");
    let parent = null;
    if (parentId) {
      parent = store.commentById(String(parentId));
      if (!parent || parent.gameId !== game.id || parent.status === "deleted") err(404, "The comment you're replying to is gone.");
      if (parent.parentId) parent = store.commentById(parent.parentId) || parent; // nur eine Antwortebene
    }
    if (!allow("comment:" + user.id, COMMUNITY.commentsPerMinute, 60 * 1000)) err(429, "You're commenting very fast. Please wait a minute.");
    if (!allow("comment-day:" + user.id, COMMUNITY.commentsPerDay, 24 * 3600 * 1000)) err(429, `You can write ${COMMUNITY.commentsPerDay} comments a day. Please come back tomorrow.`);
    const c = { id: "c_" + crypto.randomBytes(6).toString("hex"), gameId: game.id, userId: user.id, parentId: parent ? parent.id : null, text: t, createdAt: now(), status: "visible" };
    store.putComment(c);
    return c;
  }

  function commentView(c, viewer, game) {
    const author = store.userById(c.userId);
    const mine = !!viewer && viewer.id === c.userId;
    const mod = canModerate(viewer, game);
    return {
      id: c.id, parentId: c.parentId, createdAt: c.createdAt, status: c.status,
      text: c.status === "visible" || mine || mod ? c.text : "",
      author: author && author.handle ? author.handle : "deleted",
      authorAvatar: author && author.handle ? avatarUrl(author) : null,
      creator: c.userId === game.ownerId, ...(author && author.official && author.handle ? { official: true } : {}),
      mine, canDelete: mine || mod, canHide: mod,
      ...(mod ? { reports: Object.keys(store.commentReports(c.id)).length, hiddenBy: c.hiddenBy || null } : {}),
    };
  }
  // Öffentlich: nur sichtbare Kommentare (ausgeblendete sieht nur der Autor und wer moderieren darf), keine von gesperrten Accounts
  function listComments(game, viewer) {
    const mod = canModerate(viewer, game);
    const all = store.commentsForGame(game.id).filter(c => {
      if (c.status === "deleted") return false;
      const a = store.userById(c.userId);
      if (!a || a.blocked) return mod && !!a;
      return c.status === "visible" || mod || (viewer && viewer.id === c.userId);
    });
    const views = all.map(c => commentView(c, viewer, game));
    // Antworten unter ihren Kommentar sortieren, neueste Kommentare oben
    const top = views.filter(v => !v.parentId || !views.some(p => p.id === v.parentId)).sort((a, b) => b.createdAt - a.createdAt);
    const out = [];
    for (const t of top.slice(0, COMMUNITY.commentsPerPage)) out.push(t, ...views.filter(v => v.parentId === t.id).sort((a, b) => a.createdAt - b.createdAt));
    return { comments: out, total: store.commentsForGame(game.id).filter(c => c.status === "visible").length, moderator: mod };
  }

  function moderate(user, comment, action, game) {
    const mine = user.id === comment.userId;
    const mod = canModerate(user, game);
    if (action === "delete") {
      if (!mine && !mod) err(403, "You can only delete your own comments.");
      store.updateComment(comment.id, { status: "deleted", deletedBy: mine ? "author" : (user.id === game.ownerId ? "creator" : "admin"), deletedAt: now() });
      for (const r of store.commentsForGame(game.id)) if (r.parentId === comment.id && r.status !== "deleted") store.updateComment(r.id, { status: "deleted", deletedBy: "thread", deletedAt: now() });
      store.clearCommentReports(comment.id);
      return null;
    }
    if (!mod) err(403, "Only the game's creator can do that.");
    if (action === "hide") store.updateComment(comment.id, { status: "hidden", hiddenBy: user.id === game.ownerId ? "creator" : "admin", hiddenAt: now() });
    else if (action === "show") { store.updateComment(comment.id, { status: "visible", hiddenBy: null }); store.clearCommentReports(comment.id); }
    else err(400, "Unknown action.");
    return commentView(store.commentById(comment.id), user, game);
  }

  // Melden: jeder, auch ohne Account (Kinder sehen Kommentare ohne Login). Ab commentHideAt verschiedenen Meldungen ausgeblendet.
  function report(comment, game, { reason, reporterKey }) {
    if (comment.status === "deleted") err(404, "This comment is gone.");
    const reports = store.reportComment(comment.id, reporterKey, { reason: String(reason || "other").slice(0, 20), at: now() });
    const n = Object.keys(reports).length;
    let hidden = false;
    if (n >= COMMUNITY.commentHideAt && comment.status === "visible") {
      store.updateComment(comment.id, { status: "hidden", hiddenBy: "reports", hiddenAt: now() });
      hidden = true;
      notify("comment-hidden", `A comment on “${game.title}” is hidden after ${n} reports and waits for your review.`, { gameId: game.id, commentId: comment.id });
    } else if (n === 1) notify("comment-report", `A comment on “${game.title}” was reported.`, { gameId: game.id, commentId: comment.id });
    log(`Kommentar ${comment.id} gemeldet (${n})`);
    return { reports: n, hidden };
  }

  // Für den Admin-Bereich: gemeldete und ausgeblendete Kommentare
  function adminList() {
    const ids = new Set([...store.reportedComments().map(c => c.id)]);
    for (const g of store.allGames()) for (const c of store.commentsForGame(g.id)) if (c.status === "hidden") ids.add(c.id);
    return [...ids].map(id => store.commentById(id)).filter(c => c && c.status !== "deleted").map(c => {
      const g = store.gameById(c.gameId), a = store.userById(c.userId);
      const reps = store.commentReports(c.id);
      return { id: c.id, text: c.text, status: c.status, hiddenBy: c.hiddenBy || null, createdAt: c.createdAt, gameId: c.gameId, gameTitle: g ? g.title : "(deleted)",
        author: a ? a.handle : "?", authorId: c.userId, authorEmail: a ? a.email : "?", authorBlocked: !!(a && a.blocked),
        reports: Object.keys(reps).length, reasons: [...new Set(Object.values(reps).map(r => r.reason))] };
    }).sort((x, y) => y.reports - x.reports || y.createdAt - x.createdAt);
  }

  return { checkHandle, updateProfile, publicUser, likeInfo, setLike, addComment, listComments, moderate, report, adminList, canModerate, cleanMultiline, hasLink };
}

module.exports = { createCommunity, CommunityError, cleanMultiline, hasLink };
