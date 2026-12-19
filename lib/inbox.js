// Benachrichtigungen für alle Nutzer (Jason 2026-12-19): Glocke in der Kopfzeile, Spielen und Erstellern folgen.
// Kein Direkt-Chat (Kommentare reichen). Arten:
//   new-game   ein gefolgter Ersteller hat ein öffentliches Spiel veröffentlicht (einmal pro Spiel)
//   update     ein gefolgtes Spiel hat eine neue Version (höchstens eine pro Spiel und Stunde, ungelesene werden zusammengefasst)
//   comment    Kommentar auf ein eigenes Spiel, Antwort auf einen eigenen Kommentar
//   like       Like auf ein eigenes Spiel (ungelesene pro Spiel zusammengefasst: "mia and 3 others liked …")
//   follow     jemand folgt dir (zusammengefasst)
//   moderation Entscheidungen des Teams zu eigenen Spielen (immer an, nicht abschaltbar)
//   system     Systemupdates von Hostjam an alle (Admin > Official, immer an)
// Gespeichert in Fächern (store.bucket): follows[userId] = { games: {id: at}, users: {id: at} },
// inbox[userId] = [Einträge, neueste zuerst, max. 100], broadcasts[id] = Systemupdate. Gelesen = at <= user.inboxSeenAt.
"use strict";
const crypto = require("crypto");

const PREF_KINDS = { follows: ["new-game", "update"], comments: ["comment"], likes: ["like", "follow"] }; // abschaltbar (Konto > Notifications)
const MAX_PER_USER = 100;
const MAX_FOLLOWS = 1000;
const UPDATE_GAP_MS = 3600 * 1000;
const SYSTEM_DAYS = 60; // Systemupdates bleiben so lange in der Glocke

class InboxError extends Error { constructor(status, message) { super(message); this.status = status; } }

function createInbox({ store, now = () => Date.now(), publicUser = () => null, gameVisible = () => true, log = () => {} }) {
  const follows = store.bucket("follows");
  const inbox = store.bucket("inbox");
  const broadcasts = store.bucket("broadcasts");
  const id = () => "nt_" + crypto.randomBytes(6).toString("hex");

  // ---------- Folgen ----------
  const followsOf = (userId) => follows.get(userId) || { userId, games: {}, users: {} };
  function setFollow(user, { gameId, userId }, on) {
    const f = followsOf(user.id), kind = gameId ? "games" : "users", target = gameId || userId;
    if (!target) throw new InboxError(400, "Nothing to follow.");
    if (kind === "users" && target === user.id) throw new InboxError(400, "You can't follow yourself.");
    if (on) {
      if (Object.keys(f.games).length + Object.keys(f.users).length >= MAX_FOLLOWS && !f[kind][target]) throw new InboxError(400, `You can follow up to ${MAX_FOLLOWS} games and creators.`);
      const fresh = !f[kind][target];
      f[kind][target] = f[kind][target] || now();
      if (fresh && kind === "users") push(target, { kind: "follow", key: "follow", actor: handleOf(user), link: user.handle ? `/u/${user.handle}` : null });
    } else delete f[kind][target];
    if (!Object.keys(f.games).length && !Object.keys(f.users).length) follows.del(user.id); else follows.put(user.id, f);
    return on;
  }
  const isFollowing = (user, { gameId, userId }) => !!user && !!followsOf(user.id)[gameId ? "games" : "users"][gameId || userId];
  // Wer folgt einem Spiel bzw. Ersteller (Liste der User-IDs)
  const followersOf = ({ gameId, userId }) => follows.values().filter(f => f.userId && f[gameId ? "games" : "users"][gameId || userId]).map(f => f.userId);
  const allFollows = () => follows.values().filter(f => f.userId);
  const followerCount = (q) => (followersOf(q) || []).length;
  // Eigene Liste fürs Konto: gefolgte Spiele und Ersteller, die es noch gibt
  function followingOf(user) {
    const f = followsOf(user.id);
    const games = Object.entries(f.games).map(([gid, at]) => ({ g: store.gameById(gid), at })).filter(x => x.g && gameVisible(x.g, user))
      .map(({ g, at }) => ({ id: g.id, title: g.title, page: `/games/${g.address || g.id}`, at }));
    const users = Object.entries(f.users).map(([uid, at]) => ({ pu: publicUser(store.userById(uid)), at })).filter(x => x.pu)
      .map(({ pu, at }) => ({ handle: pu.handle, avatar: pu.avatar, official: !!pu.official, at }));
    return { games: games.sort((a, b) => b.at - a.at), users: users.sort((a, b) => b.at - a.at) };
  }

  // ---------- Eintragen ----------
  const handleOf = (u) => (u && u.handle) || "someone";
  const prefsOf = (u) => ({ follows: true, comments: true, likes: true, ...((u && u.notifyPrefs) || {}) });
  const wants = (u, kind) => { const p = prefsOf(u); for (const [k, kinds] of Object.entries(PREF_KINDS)) if (kinds.includes(kind) && p[k] === false) return false; return true; };
  // note: { kind, key?, actor?, gameId?, title?, text?, link? }. Gleicher key + noch ungelesen = zusammenfassen statt neu.
  function push(userId, note) {
    const u = store.userById(userId);
    if (!u || u.blocked) return null;
    if (!wants(u, note.kind)) return null;
    const list = inbox.get(userId) || [], seen = u.inboxSeenAt || 0, t = now();
    if (note.key) {
      const same = list.find(n => n.key === note.key && n.gameId === (note.gameId || undefined) && n.at > seen);
      if (same) {
        same.at = t;
        // Gleiche Person zählt nur einmal (z. B. Like weg und wieder an)
        if (note.actor) { const known = (same.actors || []).includes(note.actor); same.actors = [note.actor, ...(same.actors || []).filter(a => a !== note.actor)].slice(0, 20); if (!known) same.count = (same.count || 1) + 1; }
        else same.count = (same.count || 1) + 1;
        if (note.title) same.title = note.title;
        list.sort((a, b) => b.at - a.at);
        inbox.put(userId, list);
        return same;
      }
    }
    const n = { id: id(), at: t, kind: note.kind, ...(note.key ? { key: note.key } : {}), ...(note.gameId ? { gameId: note.gameId } : {}),
      ...(note.actor ? { actors: [note.actor], count: 1 } : {}), ...(note.title ? { title: note.title } : {}), ...(note.text ? { text: note.text } : {}), ...(note.link ? { link: note.link } : {}), ...(note.reply ? { reply: true } : {}) };
    list.unshift(n);
    inbox.put(userId, list.slice(0, MAX_PER_USER));
    return n;
  }

  // ---------- Ereignisse ----------
  const gameLink = (g) => `/games/${g.address || g.id}`;
  // Neues öffentliches Spiel: Follower des Erstellers, einmal pro Spiel (g.announcedAt)
  function gamePublished(g) {
    if (!g || g.announcedAt || g.visibility !== "public" || !gameVisible(g, null)) return 0;
    store.updateGame(g.id, { announcedAt: now() });
    const owner = store.userById(g.ownerId);
    let n = 0;
    for (const uid of followersOf({ userId: g.ownerId })) if (uid !== g.ownerId && push(uid, { kind: "new-game", gameId: g.id, actor: handleOf(owner), title: g.title, link: gameLink(g) })) n++;
    return n;
  }
  // Neue Version: Follower des Spiels, höchstens eine Meldung pro Spiel und Stunde
  function gameUpdated(g) {
    if (!g || g.visibility !== "public" || !gameVisible(g, null)) return 0;
    if (!g.announcedAt) return gamePublished(g);
    const last = g.updateNotifiedAt || 0;
    if (now() - last < UPDATE_GAP_MS) return 0;
    store.updateGame(g.id, { updateNotifiedAt: now() });
    let n = 0;
    for (const uid of followersOf({ gameId: g.id })) if (uid !== g.ownerId && push(uid, { kind: "update", key: "update", gameId: g.id, title: g.title, link: gameLink(g) })) n++;
    return n;
  }
  function commented(c, game, author) {
    const to = new Set();
    if (c.parentId) { const p = store.commentById(c.parentId); if (p && p.userId !== author.id) to.add(p.userId); }
    if (game.ownerId !== author.id) to.add(game.ownerId);
    for (const uid of to) push(uid, { kind: "comment", gameId: game.id, actor: handleOf(author), title: game.title, text: c.text.slice(0, 140),
      link: gameLink(game) + "#comments", reply: uid !== game.ownerId });
  }
  function liked(game, user) {
    if (game.ownerId === user.id) return;
    push(game.ownerId, { kind: "like", key: "like", gameId: game.id, actor: handleOf(user), title: game.title, link: gameLink(game) });
  }
  const MOD_TEXT = {
    offline: "is offline for now after reports. Our team takes a look soon.",
    blocked: "was removed by our team. See why on its edit page.",
    approved: "was checked by our team and is online again.",
    "appeal-accepted": "is online again. Your appeal was accepted.",
    "appeal-rejected": "stays offline. Your appeal was declined.",
  };
  function moderation(game, what) {
    if (!MOD_TEXT[what]) return null;
    return push(game.ownerId, { kind: "moderation", gameId: game.id, title: game.title, text: MOD_TEXT[what], link: `/games/${game.address || game.id}/edit` });
  }

  // ---------- Systemupdates (Admin) ----------
  function cleanText(s, max) { return String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max); }
  function cleanLink(s) {
    const l = String(s || "").trim();
    if (!l) return null;
    if (/^\/[A-Za-z0-9/_#?=&.-]*$/.test(l) && !l.startsWith("//")) return l;
    try { const u = new URL(l); if (u.protocol === "https:") return u.href; } catch { /* unten */ }
    throw new InboxError(400, "The link must start with https:// or /.");
  }
  function broadcast(admin, { title, text, link } = {}) {
    const b = { id: "bc_" + crypto.randomBytes(6).toString("hex"), at: now(), title: cleanText(title, 80), text: cleanText(text, 300), link: cleanLink(link), by: admin.email };
    if (!b.title) throw new InboxError(400, "Give the update a title.");
    broadcasts.put(b.id, b);
    return b;
  }
  const allBroadcasts = () => broadcasts.values().sort((a, b) => b.at - a.at);
  function deleteBroadcast(bid) { if (!broadcasts.get(bid)) throw new InboxError(404, "Update not found."); broadcasts.del(bid); }
  // Für einen Nutzer: Systemupdates der letzten SYSTEM_DAYS Tage (auch von vor der Anmeldung, höchstens 3 davon)
  function systemFor(u) {
    const from = now() - SYSTEM_DAYS * 86400000;
    const list = allBroadcasts().filter(b => b.at >= from);
    const before = list.filter(b => b.at < (u.createdAt || 0)).slice(0, 3);
    return [...list.filter(b => b.at >= (u.createdAt || 0)), ...before].map(b => ({ id: b.id, at: b.at, kind: "system", title: b.title, text: b.text, link: b.link }));
  }

  // ---------- Lesen ----------
  // Ansicht: Texte fertig, nur was es noch gibt (gelöschte/versteckte Spiele fallen weg, außer Moderation)
  function view(n, u) {
    const g = n.gameId ? store.gameById(n.gameId) : null;
    if (n.gameId && !g) return null;
    if (g && n.kind !== "moderation" && n.kind !== "like" && n.kind !== "comment" && !gameVisible(g, u)) return null;
    const who = (n.actors || [])[0] || "someone", more = Math.max(0, (n.count || 1) - 1);
    const many = more ? `${who} and ${more} ${more === 1 ? "other" : "others"}` : who;
    const title = g ? g.title : n.title;
    const text = {
      "new-game": () => `${who} published a new game: “${title}”`,
      update: () => `“${title}” has a new version${more ? ` (${more + 1} updates)` : ""}`,
      comment: () => n.reply ? `${who} replied to your comment on “${title}”` : `${who} commented on “${title}”`,
      like: () => `${many} liked “${title}”`,
      follow: () => `${many} started following you`,
      moderation: () => `“${title}” ${n.text}`,
      system: () => n.title,
    }[n.kind];
    if (!text) return null;
    return { id: n.id, at: n.at, kind: n.kind, text: text(), ...(n.kind === "comment" || n.kind === "system" ? { quote: n.text || "" } : {}), link: n.link || null,
      unread: n.at > (u.inboxSeenAt || 0) };
  }
  function list(u, limit = 40) {
    const all = [...(inbox.get(u.id) || []), ...systemFor(u)].sort((a, b) => b.at - a.at);
    const out = [];
    for (const n of all) { const v = view(n, u); if (v) out.push(v); if (out.length >= limit) break; }
    return { notifications: out, unread: out.filter(v => v.unread).length };
  }
  function unreadCount(u) {
    const seen = u.inboxSeenAt || 0;
    const own = (inbox.get(u.id) || []).filter(n => n.at > seen).length;
    const sys = systemFor(u).filter(n => n.at > seen).length;
    return Math.min(99, own + sys);
  }
  function markSeen(u) { store.updateUser(u.id, { inboxSeenAt: now() }); }
  function setPrefs(u, patch = {}) {
    const p = prefsOf(u);
    for (const k of Object.keys(PREF_KINDS)) if (typeof patch[k] === "boolean") p[k] = patch[k];
    store.updateUser(u.id, { notifyPrefs: p });
    return p;
  }

  // ---------- Datenexport (Löschen: store.deleteUser räumt follows/inbox mit ab) ----------
  function exportFor(u) {
    const f = followsOf(u.id);
    return { following: { games: Object.keys(f.games), creators: Object.keys(f.users).map(id => handleOf(store.userById(id))) }, notifications: (inbox.get(u.id) || []).map(n => ({ ...n, at: new Date(n.at).toISOString() })), notificationSettings: prefsOf(u) };
  }

  return { setFollow, isFollowing, followersOf, followerCount, followingOf, push, gamePublished, gameUpdated, commented, liked, moderation,
    broadcast, allBroadcasts, deleteBroadcast, list, unreadCount, markSeen, prefsOf, setPrefs, exportFor };
}

module.exports = { createInbox, InboxError, PREF_KINDS };
