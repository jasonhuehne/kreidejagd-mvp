// Kennzahlen für Beta und Investoren (Admin > Overview). Alles aus eigenen Daten, ohne Tracking-Dienst und ohne Cookies.
// Gesammelt wird nur, was die Fragen beantwortet:
//  - Wie kommen Spiele online (Connector, Dashboard, API)? game.via
//  - Klappt Multiplayer beim ersten Versuch? game.versions + game.firstMultiVersion (erstes Spiel mit 2+ Spielern im Raum)
//  - Wie schnell vom Prompt zum Link? user.guideAt (get_game_guide) bis zum ersten Veröffentlichen per Connector: game.buildMs
//  - Bringen Spiele neue Ersteller? user.referredBy (Spiel, über das jemand kam: "Make your own" / "Hosted with")
//  - Kommen Ersteller wieder? user.activeDays (Tage mit Aktivität, die letzten 60)
//  - Wie viele zahlen? Pro-Anteil
"use strict";

const DAY = 24 * 3600 * 1000;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10); // UTC
const BUILD_WINDOW_MS = 6 * 3600 * 1000; // länger her = kein Zusammenhang mehr zwischen Anleitung und Veröffentlichen
const KEEP_DAYS = 60;

function createMetrics({ store, now = () => Date.now() }) {
  const counters = store.bucket("metrics");
  const bump = (k, n = 1) => { const c = counters.get("counters") || {}; c[k] = (c[k] || 0) + n; counters.put("counters", c); };

  // Ein Account war heute aktiv (Browser, API-Schlüssel oder Connector). Höchstens ein Schreibvorgang pro Tag und Account.
  function seen(user) {
    if (!user) return;
    const d = dayOf(now());
    if (user.lastActiveDay === d) return;
    const days = (user.activeDays || []).filter(x => x >= dayOf(now() - KEEP_DAYS * DAY));
    store.updateUser(user.id, { lastActiveDay: d, activeDays: [...days, d] });
  }

  // Der Connector hat die Bau-Anleitung geholt: Startpunkt für "Prompt bis Link"
  function guide(user) { if (user) store.updateUser(user.id, { guideAt: now() }); }

  // Neues Spiel per Connector: wie lange seit der Anleitung (game.via und game.versions setzt lib/games.js)
  function published(user, game) {
    const fresh = store.userById(user.id) || user;
    if (!fresh.guideAt || now() - fresh.guideAt >= BUILD_WINDOW_MS) return;
    store.updateGame(game.id, { buildMs: now() - fresh.guideAt });
    store.updateUser(user.id, { guideAt: null });
  }

  // Jemand ist einem Raum beigetreten. Das erste Mal mit 2+ Spielern = Multiplayer läuft.
  function joined(gameId, playersNow) {
    const g = store.gameById(gameId);
    if (!g) return;
    store.updateGame(gameId, { joinsTotal: (g.joinsTotal || 0) + 1, ...(playersNow >= 2 && !g.firstMultiAt ? { firstMultiAt: now(), firstMultiVersion: g.versions || 1 } : {}) });
  }

  const madeOwnView = () => bump("makeViews");

  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

  // Alles für die Admin-Karte. Test-Accounts (u.test) zählen nicht mit.
  function summary() {
    const t = now();
    const users = store.allUsers().filter(u => !u.test);
    const ids = new Set(users.map(u => u.id));
    const games = store.allGames().filter(g => ids.has(g.ownerId));
    const creators = new Set(games.map(g => g.ownerId));
    const since = (ms) => users.filter(u => u.createdAt >= t - ms).length;
    const multi = games.filter(g => g.type !== "singleplayer");
    const multiRunning = multi.filter(g => g.firstMultiAt);
    const via = { mcp: 0, dashboard: 0, api: 0, unknown: 0 };
    for (const g of games) via[g.via in via ? g.via : "unknown"]++;
    const builds = games.map(g => g.buildMs).filter(x => x > 0);
    const referred = users.filter(u => u.referredBy);
    // Wiederkehr: von denen, die mindestens N Tage dabei sind, wer war ab Tag N noch einmal aktiv?
    const retention = (n) => {
      const old = users.filter(u => u.createdAt && u.createdAt <= t - n * DAY && u.createdAt > t - KEEP_DAYS * DAY);
      const back = old.filter(u => (u.activeDays || []).some(d => d >= dayOf(u.createdAt + n * DAY)));
      return { of: old.length, back: back.length, pct: pct(back.length, old.length) };
    };
    const activeIn = (days) => users.filter(u => u.lastActiveDay && u.lastActiveDay >= dayOf(t - (days - 1) * DAY)).length;
    const pro = users.filter(u => u.plan === "pro").length;
    const c = counters.get("counters") || {};
    return {
      at: new Date(t).toISOString(),
      accounts: { total: users.length, last7: since(7 * DAY), last30: since(30 * DAY), creators: creators.size, active7: activeIn(7), active30: activeIn(30) },
      games: { total: games.length, multiplayer: multi.length, via, plays: games.reduce((a, g) => a + (g.views || 0), 0), joins: games.reduce((a, g) => a + (g.joinsTotal || 0), 0) },
      multiplayer: { running: multiRunning.length, firstTry: multiRunning.filter(g => g.firstMultiVersion === 1).length, pctRunning: pct(multiRunning.length, multi.length), pctFirstTry: pct(multiRunning.filter(g => g.firstMultiVersion === 1).length, multiRunning.length) },
      promptToLink: { samples: builds.length, medianMs: median(builds) },
      referral: { accounts: referred.length, pct: pct(referred.length, users.length), makeViews: c.makeViews || 0 },
      retention: { d7: retention(7), d30: retention(30) },
      // Beta: "Notify me" beim Hinweis auf kommende Funktionen (user.proInterestAt, POST /api/pro-interest)
      interest: { accounts: users.filter(u => u.proInterestAt).length, pctOfCreators: pct(users.filter(u => u.proInterestAt && creators.has(u.id)).length, creators.size) },
      pro: { accounts: pro, pctOfCreators: pct(users.filter(u => u.plan === "pro" && creators.has(u.id)).length, creators.size) },
    };
  }

  return { seen, guide, published, joined, madeOwnView, summary };
}

module.exports = { createMetrics };
