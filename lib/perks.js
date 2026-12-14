// Pro-Vorteile: "Boost my game" (Discover), Statistik pro Spiel und das PRO-Abzeichen.
// Welche Stufe was darf, steht in lib/limits.js (perks, BOOST, STATS_DAYS).
"use strict";
const beta = require("./beta");
const { BOOST, STATS_DAYS } = require("./limits");

const DAY = 24 * 3600 * 1000;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10); // UTC

function createPerks({ store, limitsFor, now = () => Date.now() }) {
  const perksOf = (user) => (user && limitsFor(user.plan).perks) || {};
  const ownerOf = (g) => g && store.userById(g.ownerId);
  const isPro = (user) => !!perksOf(user).badge && !(user && user.blocked);

  // ---------- Statistik (für alle gesammelt, sichtbar mit perks.stats) ----------
  let dirty = null;
  const touch = () => { if (!dirty) dirty = setTimeout(() => { dirty = null; store.statsChanged(); }, 2000); if (dirty.unref) dirty.unref(); };
  const today = (gameId) => store.statDay(gameId, dayOf(now()));
  const recordPlay = (gameId) => { today(gameId).plays++; touch(); };
  const recordJoin = (gameId, playersNow) => { const d = today(gameId); d.joins++; if (playersNow > d.peak) d.peak = playersNow; touch(); };
  const recordLeave = (gameId, ms) => { if (ms > 0) { today(gameId).minutes += Math.round(ms / 600) / 100; touch(); } };

  function statsFor(gameId) {
    const t = now(), all = store.statsOf(gameId), days = [];
    store.pruneStats(gameId, dayOf(t - STATS_DAYS * DAY));
    for (let i = STATS_DAYS - 1; i >= 0; i--) {
      const d = dayOf(t - i * DAY), v = all[d] || {};
      days.push({ day: d, plays: v.plays || 0, joins: v.joins || 0, peak: v.peak || 0, minutes: Math.round(v.minutes || 0) });
    }
    const sum = (k, n = STATS_DAYS) => days.slice(-n).reduce((a, d) => a + d[k], 0);
    const joins = sum("joins");
    return { days, totals: { plays7: sum("plays", 7), plays30: sum("plays"), peak30: Math.max(0, ...days.map(d => d.peak)),
      avgMinutes: joins ? Math.round((sum("minutes") / joins) * 10) / 10 : 0 } };
  }

  // ---------- Boost my game ----------
  // Stand für das Dashboard: läuft gerade, wann wieder möglich, warum nicht
  function boostInfo(user, g) {
    const t = now(), until = g.boostedUntil && g.boostedUntil > t ? g.boostedUntil : null;
    const next = user && user.lastBoostAt ? user.lastBoostAt + BOOST.cooldownMs : 0;
    return { active: !!until, until, nextAt: next > t ? next : null, durationMs: BOOST.durationMs,
      blocked: g.visibility !== "public" ? `Only public games can be boosted. “${g.title}” is ${g.visibility === "unlisted" ? "unlisted" : "private"}; make it public first.` : g.status && g.status !== "active" ? "Only games that are online can be boosted." : null };
  }
  // Der gerade laufende Boost des Accounts (höchstens einer, weil 1 pro Woche)
  function activeBoost(user) {
    const t = now();
    return store.gamesByOwner(user.id).find(x => x.boostedUntil && x.boostedUntil > t) || null;
  }
  // move: laufenden Boost (gleiche Endzeit) von einem anderen eigenen Spiel auf dieses umlegen (Jason 2026-12-12)
  function boost(user, g, { move = false } = {}) {
    if (!perksOf(user).boost) return { error: [403, beta.proOnly("Boosting a game")] };
    const info = boostInfo(user, g);
    if (info.active) return { error: [409, "This game is already boosted."] };
    if (info.blocked) return { error: [409, info.blocked] };
    const running = activeBoost(user);
    if (running && move) {
      store.updateGame(g.id, { boostedUntil: running.boostedUntil });
      store.updateGame(running.id, { boostedUntil: null });
      return { moved: { from: running.id }, boost: boostInfo(user, store.gameById(g.id)) };
    }
    if (running) return { error: [409, `Your boost is running on “${running.title}”. Move it to this game instead.`], code: "boost_running" };
    if (info.nextAt) return { error: [429, "You can't start a new boost yet. Next boost: " + new Date(info.nextAt).toUTCString().slice(0, 22) + " UTC."] };
    const t = now();
    store.updateGame(g.id, { boostedUntil: t + BOOST.durationMs });
    store.updateUser(user.id, { lastBoostAt: t });
    return { boost: boostInfo({ ...user, lastBoostAt: t }, store.gameById(g.id)) };
  }
  // Discover: laufende Boosts (Besitzer noch Pro) zuerst, höchstens topSlots; bei mehr wechselt die Reihenfolge stündlich.
  // Der Rest bleibt in der normalen Reihenfolge, auch übrige Boosts.
  function discoverOrder(games) {
    const t = now(), slot = Math.floor(t / BOOST.rotateMs);
    const live = (g) => g.boostedUntil > t && perksOf(ownerOf(g)).boost;
    // Reihum: jede Stunde rückt die Liste um eins weiter, so kommt jeder Boost gleich oft nach oben
    const all = games.filter(live).sort((a, b) => a.boostedUntil - b.boostedUntil || (a.id < b.id ? -1 : 1));
    const shift = all.length ? slot % all.length : 0;
    const boosted = [...all.slice(shift), ...all.slice(0, shift)].slice(0, BOOST.topSlots);
    const top = new Set(boosted.map(g => g.id));
    return { games: [...boosted, ...games.filter(g => !top.has(g.id))], boosted: top };
  }

  return { perksOf, isPro, recordPlay, recordJoin, recordLeave, statsFor, boostInfo, boost, activeBoost, discoverOrder };
}

module.exports = { createPerks, dayOf };
