// Spiele anlegen und aktualisieren – gemeinsam genutzt von der REST-API (Dashboard, curl)
// und vom MCP-Connector (Upload aus dem Chat). Fehler kommen als GameError mit HTTP-Status.
"use strict";
const crypto = require("crypto");

class GameError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function titleFromHtml(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, " ").trim().slice(0, 80) : "";
}
function descriptionFromHtml(html) {
  const m = html.match(/<meta\s+name=["'](?:description|claude:search)["']\s+content=["']([^"']*)["']/i);
  return m ? m[1].trim().slice(0, 240) : "";
}
const cleanTitle = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 80);
const cleanVisibility = (v) => (v === "unlisted" ? "unlisted" : v === "public" ? "public" : null);

function looksLikeHtml(s) {
  s = s.slice(0, 4096).toLowerCase();
  return /<(!doctype html|html|head|body|script|canvas|div|main)\b/.test(s);
}

// KIs geben HTML gern in einem Markdown-Codeblock aus; beim Einfügen bleibt der oft dran.
function stripCodeFence(html) {
  const m = String(html).trim().match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/);
  return m ? m[1] : String(html);
}

// Hooks für die Moderation: uploadsPaused() (Notschalter), checkUpload(draft, html) liefert Status/Scan
// zum Speichern, afterSave(game) z. B. um Spieler eines gesperrten Spiels zu trennen.
function createGames({ store, config, allow, uploadsPaused = () => false, checkUpload = () => ({}), afterSave = () => {} }) {
  function newGameId() {
    const abc = "abcdefghjkmnpqrstuvwxyz23456789";
    let id;
    do { id = [...crypto.randomBytes(8)].map(b => abc[b % abc.length]).join(""); } while (store.gameById(id));
    return id;
  }

  function checkHtml(html) {
    html = stripCodeFence(html);
    const bytes = Buffer.byteLength(html, "utf8");
    if (bytes > config.maxGameBytes) throw new GameError(413, `Datei zu groß (höchstens ${config.maxGameBytes / 1024 / 1024} MB).`);
    if (!bytes || !looksLikeHtml(html)) throw new GameError(400, "Das sieht nicht nach einer HTML-Datei aus.");
    return { html, bytes };
  }
  function checkPaused() {
    if (uploadsPaused()) throw new GameError(503, "Uploads sind gerade wegen Wartung pausiert.");
  }
  function checkRate(user) {
    if (!allow("upload:" + user.id, config.uploadsPerHour, 3600 * 1000)) throw new GameError(429, "Zu viele Uploads in der letzten Stunde.");
  }
  function owned(user, id) {
    const game = store.gameById(String(id || ""));
    if (!game || (game.ownerId !== user.id && user.role !== "admin")) throw new GameError(404, "Spiel nicht gefunden.");
    return game;
  }

  return {
    owned,

    publish(user, rawHtml, { title, visibility } = {}) {
      checkPaused();
      if (store.gamesByOwner(user.id).length >= config.maxGamesPerUser) throw new GameError(403, `Du hast schon ${config.maxGamesPerUser} Spiele. Lösch eins, um ein neues hochzuladen.`);
      const { html, bytes } = checkHtml(rawHtml);
      let vis = "public"; // Free-Plan: standardmäßig öffentlich
      if (visibility !== undefined && visibility !== null && visibility !== "") {
        vis = cleanVisibility(visibility);
        if (!vis) throw new GameError(400, "Sichtbarkeit muss public oder unlisted sein.");
      }
      checkRate(user);
      const now = Date.now();
      const draft = {
        id: newGameId(), ownerId: user.id,
        title: cleanTitle(title) || titleFromHtml(html) || "Unbenanntes Spiel",
        description: descriptionFromHtml(html),
        visibility: vis,
        bytes, views: 0, createdAt: now, updatedAt: now,
      };
      const saved = store.putGame({ ...draft, ...checkUpload(draft, html) }, html);
      afterSave(saved);
      return saved;
    },

    // Neue Version und/oder neue Angaben; der Link bleibt gleich.
    update(user, id, { html: rawHtml, title, visibility } = {}) {
      const game = owned(user, id);
      const patch = { updatedAt: Date.now() };
      if (title !== undefined) { const t = cleanTitle(title); if (!t) throw new GameError(400, "Titel fehlt."); patch.title = t; }
      if (visibility !== undefined) { const v = cleanVisibility(visibility); if (!v) throw new GameError(400, "Sichtbarkeit muss public oder unlisted sein."); patch.visibility = v; }
      if (rawHtml !== undefined) {
        checkPaused();
        const { html, bytes } = checkHtml(rawHtml);
        checkRate(user);
        const next = { ...game, ...patch, bytes, description: descriptionFromHtml(html) || game.description };
        const saved = store.putGame({ ...next, ...checkUpload(next, html) }, html);
        afterSave(saved);
        return saved;
      }
      return store.updateGame(game.id, patch);
    },
  };
}

module.exports = { createGames, GameError };
