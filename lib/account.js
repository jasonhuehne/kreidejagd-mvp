// Datenschutz für das eigene Konto (DSGVO Art. 15/17/20): Daten exportieren und Account löschen.
// Export: ein .tar.gz mit account.json (alles, was wir zur Person gespeichert haben) und den Dateien
// aller eigenen Spiele, so wie sie hochgeladen wurden. Löschen: Spiele, Titelbilder, Bestenlisten,
// Likes, Kommentare, Sitzungen, Login-Links, KI-Verbindungen und API-Schlüssel sind sofort weg; in
// Protokoll und Mail-Verlauf wird die E-Mail-Adresse durch "deleted-<id>" ersetzt.
// Was bleibt: Meldungen (ohne Bezug zur Person, nur ein Hash), Sicherungen bis zum Ablauf ihrer Aufbewahrung.
"use strict";
const { Readable } = require("stream");
const zlib = require("zlib");
const { tarStream } = require("./tar");

function createAccount({ store, auth, oauth, mod, relay, siteName = "Hostjam", extraExport = () => ({}) }) {
  const iso = (t) => (t ? new Date(t).toISOString() : null);

  function exportData(user, { currentSession } = {}) {
    const games = store.gamesByOwner(user.id);
    const comments = store.commentsByUser(user.id);
    const liked = store.allGames().filter(g => store.likesOf(g.id)[user.id]).map(g => ({ gameId: g.id, title: g.title }));
    const signedReporter = require("crypto").createHash("sha256").update("melder:u:" + user.id).digest("hex").slice(0, 16);
    return {
      exportedAt: iso(Date.now()),
      about: `Everything ${siteName} stores about your account. Game files are in the games/ folder next to this file.`,
      account: {
        id: user.id, email: user.email, username: user.handle || null, bio: user.bio || "", links: user.links || {},
        profilePicture: user.avatar && user.avatar.file ? { file: user.avatar.file, uploadedAt: iso(user.avatar.at) } : null,
        google: user.googleSub ? { connected: true, accountId: user.googleSub, connectedAt: iso(user.googleLinkedAt) } : null, plan: user.plan || "free",
        createdAt: iso(user.createdAt), lastLoginAt: iso(user.lastLoginAt),
        newsletter: !!user.newsletter, newsletterChangedAt: iso(user.newsletterAt), newsletterChangedVia: user.newsletterVia || null,
        apiKey: user.apiKeyHint ? { hint: user.apiKeyHint } : null,
        onboarding: user.onboarding || null,
        subscription: user.billing && user.billing.subscriptionId ? { provider: user.billing.provider, status: user.billing.status, interval: user.billing.interval,
          cancelAtPeriodEnd: !!user.billing.cancelAtPeriodEnd, periodEnd: iso(user.billing.periodEnd), note: "Payment details and invoices are kept by Stripe (Link), not by us." } : null,
      },
      games: games.map(g => ({
        id: g.id, title: g.title, address: g.address || null, description: g.description || "", visibility: g.visibility,
        status: g.status || "active", createdAt: iso(g.createdAt), updatedAt: iso(g.updatedAt), version: g.version || null,
        files: (g.files || []).map(f => ({ path: f.path, bytes: f.bytes })), likes: Object.keys(store.likesOf(g.id)).length,
        commentsOff: !!g.commentsOff, stats: store.statsOf(g.id),
        leaderboards: Object.fromEntries(store.leaderboardNames(g.id).map(n => [n, store.leaderboard(g.id, n)])),
      })),
      comments: comments.map(c => ({ id: c.id, gameId: c.gameId, text: c.text, status: c.status, createdAt: iso(c.createdAt), replyTo: c.parentId || null })),
      likes: liked,
      sessions: auth.sessionsOf(user.id, currentSession).map(s => ({ device: s.device, createdAt: iso(s.createdAt), lastSeenAt: iso(s.seenAt), current: s.current })),
      connectedApps: oauth.grantsFor(user.id).map(a => ({ name: a.name, connectedAt: iso(a.createdAt), lastUsedAt: iso(a.lastUsedAt) })),
      reportsYouSent: store.allReports().filter(r => r.reporter === signedReporter).map(r => ({ gameId: r.gameId, reason: r.reason, text: r.text, status: r.status, createdAt: iso(r.createdAt) })),
      feedbackYouSent: store.bucket("feedback").values().filter(f => f.userId === user.id).sort((a, b) => a.at - b.at)
        .map(f => ({ kind: f.kind, text: f.text, page: f.page || null, status: f.status, sentAt: iso(f.at), answered: (f.replies || []).map(r => iso(r.at)) })),
      emailsWeSentYou: store.mails({ userId: user.id, limit: 5000 }).map(m => ({ subject: m.subject, kind: m.kind || null, status: m.status || null, at: iso(m.at) })),
      activity: store.allAudit().filter(a => a.userId === user.id || a.actor === user.email).slice(0, 5000)
        .map(a => ({ at: iso(a.at), action: a.action, target: a.target, detail: a.detail })),
      ...extraExport(user), // Folgen und Benachrichtigungen (lib/inbox.js)
    };
  }

  // Lesbarer Datenstrom (tar.gz) für die Antwort
  function exportArchive(user, opts) {
    const data = exportData(user, opts);
    const root = "hostjam-export";
    async function* entries() {
      yield { name: `${root}/account.json`, data: Buffer.from(JSON.stringify(data, null, 2)) };
      yield { name: `${root}/README.txt`, data: Buffer.from(`Your ${siteName} data, exported ${data.exportedAt}.\n\naccount.json  everything we store about your account\ngames/<id>/   the files of each of your games, as you uploaded them\n`) };
      for (const g of store.gamesByOwner(user.id)) {
        for (const f of g.files || []) {
          const buf = store.readGameFile(g.id, f.path);
          if (buf) yield { name: `${root}/games/${g.id}/${f.path}`, data: buf };
        }
      }
    }
    return Readable.from(tarStream(entries())).pipe(zlib.createGzip({ level: 6 }));
  }

  function deleteAccount(user) {
    const games = store.gamesByOwner(user.id);
    for (const g of games) {
      relay.closeGame(g.id);
      for (const r of store.reportsForGame(g.id)) if (r.status === "open") store.updateReport(r.id, { status: "resolved", closedAt: Date.now(), closedBy: "account deleted" });
    }
    oauth.disconnectAll(user.id);
    auth.endAllSessions(user.id);
    const email = user.email, tag = `deleted-${user.id}`;
    store.deleteUser(user.id);
    // Meldungen gegen die eigenen (jetzt gelöschten) Spiele: keine Kontaktadresse des Erstellers mehr nötig
    for (const r of store.allReports()) if (r.ownerId === user.id) store.updateReport(r.id, { ownerId: null });
    store.scrubLogs(email, tag);
    mod.audit(tag, "account-delete", tag, `${games.length} games`, { userId: user.id });
    return { games: games.length };
  }

  return { exportData, exportArchive, deleteAccount };
}

module.exports = { createAccount };
