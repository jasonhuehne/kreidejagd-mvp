// Spiele anlegen und aktualisieren – gemeinsam genutzt von der REST-API (Dashboard, curl)
// und vom MCP-Connector (Upload aus dem Chat). Fehler kommen als GameError mit HTTP-Status.
"use strict";
const beta = require("./beta");
const crypto = require("crypto");
const { uploadWarnings } = require("./netguard");
const bundle = require("./bundle");
const { checkAddress, AddressError } = require("./address");
const { isOffensive, maskOffensive } = require("./wordfilter");
const { cleanMultiline, hasLink } = require("./community");
const { SERVER, COMMUNITY, gameLimits, largestGame } = require("./limits");
const { classifyGame } = require("./blocks");
const { checkApi } = require("./api-check");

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
const VISIBILITIES = ["public", "unlisted", "private"];
const cleanVisibility = (v) => (VISIBILITIES.includes(v) ? v : null);
const VIS_ERROR = "Visibility must be public, unlisted or private.";
// Schlüssel für private Spiele: steht im Pfad des geheimen Links (/g/<adresse>/~<schlüssel>/), 20 Zeichen a-z0-9
const newAccessKey = () => Array.from(crypto.randomBytes(20), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");

function looksLikeHtml(s) {
  s = s.slice(0, 4096).toLowerCase();
  return /<(!doctype html|html|head|body|script|canvas|div|main)\b/.test(s);
}

// KIs geben HTML gern in einem Markdown-Codeblock aus; beim Einfügen bleibt der oft dran.
function stripCodeFence(html) {
  const m = String(html).trim().match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/);
  return m ? m[1] : String(html);
}

// Hooks für die Moderation: uploadsPaused() (Notschalter), checkUpload(draft, files) liefert Status/Scan
// zum Speichern, afterSave(game) z. B. um Spieler eines gesperrten Spiels zu trennen.
//
// Inhalt eines Spiels kommt in einer dieser Formen (REST, Dashboard, Connector):
//   html: "<!doctype html>…"                      eine Datei, wird zu index.html
//   files: [{ path: "img/star.png", data: Buffer }] mehrere Dateien bzw. ein Ordner,
//          oder im JSON-Format [{ path, content, encoding: "utf8" | "base64" }]
//   zip: Buffer                                    ZIP-Datei
function createGames({ store, limitsFor, allow, isAdmin = (u) => u.role === "admin", blockedWords = () => [], uploadsPaused = () => false, checkUpload = () => ({}), afterSave = () => {}, tagsChanged = null }) {

  // Beschreibung von Hand: Wortfilter lehnt ab (wie beim Titel), Links sind nicht erlaubt (junge Zielgruppe)
  function checkDescription(raw) {
    const d = cleanMultiline(raw, COMMUNITY.descriptionMaxChars + 1);
    if (d.length > COMMUNITY.descriptionMaxChars) throw new GameError(400, `The description can be at most ${COMMUNITY.descriptionMaxChars} characters.`);
    if (d && hasLink(d)) throw new GameError(400, "Links aren't allowed in the description.");
    if (d && isOffensive(d, blockedWords())) throw new GameError(400, "The description contains a word that isn't allowed.");
    return { description: d, descriptionCustom: !!d };
  }
  // Eigene Tags (Jason 2026-12-12): beschreiben das Spiel ("quiz", "party"). Klein, ohne Links, Wortfilter lehnt ab.
  function checkTags(raw) {
    if (!Array.isArray(raw)) throw new GameError(400, "Tags must be a list.");
    const out = [];
    for (const t of raw) {
      const tag = String(t || "").toLowerCase().replace(/^#/, "").replace(/\s+/g, " ").trim();
      if (!tag) continue;
      if (tag.length < 2 || tag.length > COMMUNITY.tagMaxChars) throw new GameError(400, `A tag needs 2 to ${COMMUNITY.tagMaxChars} characters.`);
      if (!/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(tag) || hasLink(tag)) throw new GameError(400, "Tags can only have letters, numbers, spaces and hyphens.");
      if (isOffensive(tag, blockedWords())) throw new GameError(400, `The tag “${tag}” isn't allowed.`);
      if (!out.includes(tag)) out.push(tag);
    }
    if (out.length > COMMUNITY.maxTags) throw new GameError(400, `At most ${COMMUNITY.maxTags} tags per game.`);
    return out;
  }
  // Titel mit Beleidigungen (Standardliste + Admin-Wortliste) werden abgelehnt, auch der <title> aus dem HTML
  const checkTitle = (t) => {
    if (isOffensive(t, blockedWords())) throw new GameError(400, "The title contains a word that isn't allowed. Please choose another title.");
    return t;
  };
  // Grenzen hängen vom Plan des Accounts ab (lib/limits.js)
  const hostingOf = (user) => limitsFor(user && user.plan).hosting;
  // Erst mit der größten Grenze des Plans auspacken, dann je nach erkanntem Spieltyp genau prüfen
  const bundleLimits = (h) => { const g = largestGame(h); return { maxFiles: g.maxFiles, maxFileBytes: g.maxFileBytes, maxTotalBytes: g.maxGameBytes }; };
  const fmtMb = (n) => `${Math.round(n / 1048576 * 10) / 10} MB`;

  function newGameId() {
    const abc = "abcdefghjkmnpqrstuvwxyz23456789";
    let id;
    do { id = [...crypto.randomBytes(8)].map(b => abc[b % abc.length]).join(""); } while (store.gameById(id));
    return id;
  }

  const wrap = (fn) => { try { return fn(); } catch (e) { throw e instanceof bundle.BundleError ? new GameError(e.status, e.message) : e; } };

  // Rohdaten -> Liste [{path, data}] (noch ungeprüft)
  function toList({ html, files, zip }, limits) {
    const list = [];
    if (zip) list.push(...wrap(() => bundle.readZip(zip, limits)));
    if (files) list.push(...(Array.isArray(files) && files.every(f => f && Buffer.isBuffer(f.data)) ? files : wrap(() => bundle.fromJson(files, limits.maxFiles))));
    if (html !== undefined && html !== null) list.push({ path: "index.html", data: Buffer.from(stripCodeFence(html), "utf8") });
    return list;
  }

  // Geprüfte Dateien -> { files: Map, bytes, html, warnings }
  function finish(map, limits) {
    const files = wrap(() => bundle.normalize([...map].map(([path, data]) => ({ path, data })), limits));
    const html = files.get("index.html").toString("utf8");
    if (!html.trim() || !looksLikeHtml(html)) throw new GameError(400, "index.html doesn't look like an HTML file.");
    const bytes = [...files.values()].reduce((n, d) => n + d.length, 0);
    const kind = classifyGame(files);
    return { files, bytes, html, type: kind.type, typeReason: kind.reason, warnings: [...bundle.rootPathWarnings(files), ...uploadWarnings(files)],
      apiNotes: checkApi(files) }; // nur für die KI (Connector): unbekannte oder indirekte SDK-Aufrufe
  }
  // Genaue Grenze je Spieltyp (Multiplayer-Spiele sind kleiner, damit Lobbys schnell starten)
  function checkTypeLimits(h, { files, bytes, type, typeReason }) {
    const g = gameLimits(h, type), sp = gameLimits(h, "singleplayer");
    const mp = type === "multiplayer" ? ` It counts as multiplayer: ${typeReason} Multiplayer games can be up to ${fmtMb(g.maxGameBytes)}; singleplayer games up to ${fmtMb(sp.maxGameBytes)}.` : "";
    if (files.size > g.maxFiles) throw new GameError(413, `Too many files (${files.size}, max ${g.maxFiles} for a ${type} game).${mp}`);
    for (const [p, d] of files) if (d.length > g.maxFileBytes) throw new GameError(413, `“${p}” is too large (max ${fmtMb(g.maxFileBytes)} per file in a ${type} game).${mp}`);
    if (bytes > g.maxGameBytes) throw new GameError(413, `The game is too large (${fmtMb(bytes)}, max ${fmtMb(g.maxGameBytes)} for a ${type} game).${mp}`);
  }
  function prepare(input, limits) {
    const list = toList(input, limits);
    if (!list.length) throw new GameError(400, "No game content: send an HTML file, a ZIP or a list of files.");
    return finish(new Map(list.map(f => [f.path, f.data])), limits);
  }
  // Speicher pro Account: alle Spiele zusammen (ohne das Spiel, das gerade ersetzt wird)
  function checkStorage(user, bytes, exceptId) {
    const h = hostingOf(user);
    const used = store.gamesByOwner(user.id).filter(g => g.id !== exceptId).reduce((n, g) => n + (g.bytes || 0), 0);
    if (used + bytes > h.maxAccountBytes) throw new GameError(413, `Not enough storage left: your games would use ${fmtMb(used + bytes)}, your plan allows ${fmtMb(h.maxAccountBytes)} in total. Delete a game or make files smaller.`);
  }

  function checkPaused() {
    if (uploadsPaused()) throw new GameError(503, "Uploads are paused for maintenance right now.");
  }
  function checkRate(user) {
    if (!allow("upload:" + user.id, hostingOf(user).uploadsPerHour, 3600 * 1000)) throw new GameError(429, "Too many uploads in the last hour. Please try again later.");
  }
  function owned(user, id) {
    const game = store.gameById(String(id || ""));
    if (!game || (game.ownerId !== user.id && !isAdmin(user))) throw new GameError(404, "Game not found.");
    return game;
  }
  // Wunsch-Adresse prüfen (Form, Sperrliste, Plan, frei). Liefert den Namen oder null (= keine Adresse).
  // Privat stellen = Pro. Ein schon privates Spiel bleibt nach einem Wechsel zu Free privat (nichts wird ungefragt öffentlich).
  function checkPrivate(user, vis, game) {
    if (vis !== "private" || (game && game.visibility === "private")) return;
    if (!hostingOf(user).privateGames && !isAdmin(user)) throw new GameError(403, beta.on() ? "Private games aren't available yet. Use “unlisted” to share a game only by its link." : "Private games are a Pro feature. Use “unlisted” to share a game only by its link.");
  }

  function cleanAddress(user, raw, game) {
    if (raw === null || raw === "") return null;
    if (!hostingOf(user).customAddress && !isAdmin(user)) throw new GameError(403, beta.on() ? "Choosing your own address isn't available yet. Your game keeps its random link." : "Choosing your own address is a Pro feature. Your game keeps its random link.");
    let name;
    try { name = checkAddress(raw, { blockedWords: blockedWords() }); } catch (e) { if (e instanceof AddressError) throw new GameError(400, e.message); throw e; }
    // Eigene frühere Adresse zurückholen ist erlaubt, alles andere muss frei sein
    if (store.addressTaken(name, game && game.id)) throw new GameError(409, `The address “${name}” is already taken. Please pick another one.`);
    return name;
  }
  // Neue Adresse setzen: die bisherige bleibt für dieses Spiel reserviert (die letzten SERVER.keepOldAddresses), führt aber nicht mehr zum Spiel.
  function addressPatch(game, name) {
    const cur = game.address || null;
    if (cur === name) return {};
    const old = [cur, ...(game.oldAddresses || [])].filter(a => a && a !== name).slice(0, SERVER.keepOldAddresses);
    return { address: name, oldAddresses: old };
  }
  const hasContent = (i) => i.html !== undefined || i.files !== undefined || i.zip !== undefined || (i.removeFiles && i.removeFiles.length) || (i.edits && i.edits.length);

  // Kleine Änderungen ohne die ganze Datei (Jasons KI-Test 2026-12-14): Suchen und Ersetzen in Textdateien.
  // Alles oder nichts: schlägt eine Änderung fehl, bleibt das Spiel wie es war. find muss genau passen (inkl. Leerzeichen)
  // und genau einmal vorkommen, außer all: true.
  function applyEdits(map, edits) {
    if (!Array.isArray(edits)) throw new GameError(400, '"edits" must be a list of { file, find, replace }.');
    if (edits.length > 50) throw new GameError(400, "At most 50 edits per update. Send the whole file instead.");
    edits.forEach((e, i) => {
      const n = `Edit ${i + 1}`;
      if (!e || typeof e.find !== "string" || typeof e.replace !== "string") throw new GameError(400, `${n}: needs "find" and "replace" (text).`);
      if (!e.find) throw new GameError(400, `${n}: "find" is empty.`);
      const file = wrap(() => bundle.cleanPath(e.file || "index.html"));
      if (!bundle.isText(file)) throw new GameError(400, `${n}: “${file}” isn't a text file; send it as a file instead.`);
      const data = map.get(file);
      if (!data) throw new GameError(400, `${n}: the game has no file “${file}”.`);
      const text = data.toString("utf8");
      let count = 0;
      for (let at = text.indexOf(e.find); at >= 0; at = text.indexOf(e.find, at + e.find.length)) count++;
      if (!count) {
        const loose = e.find.trim().replace(/\s+/g, " ");
        const hint = loose && text.replace(/\s+/g, " ").includes(loose) ? " It matches when spaces and line breaks are ignored: copy the exact text, including indentation." : " Copy the exact text from the current file (list_my_games has the link; ask for the current file if unsure).";
        throw new GameError(400, `${n}: “${e.find.slice(0, 80)}${e.find.length > 80 ? "…" : ""}” was not found in ${file}.${hint} Nothing was changed.`);
      }
      if (count > 1 && !e.all) throw new GameError(400, `${n}: “${e.find.slice(0, 80)}” appears ${count} times in ${file}. Add surrounding lines so it is unique, or set "all": true. Nothing was changed.`);
      map.set(file, Buffer.from(e.all ? text.split(e.find).join(e.replace) : text.replace(e.find, () => e.replace), "utf8"));
    });
  }

  return {
    owned,

    // Admin (Moderation): Adresse zurücksetzen. Der Name bleibt für dieses Spiel belegt (frühere Adresse),
    // leitet aber nur noch auf die zufällige ID weiter. release: true gibt ihn ganz frei.
    resetAddress(id, { release = false } = {}) {
      const game = store.gameById(String(id || ""));
      if (!game) throw new GameError(404, "Game not found.");
      const patch = addressPatch(game, null);
      if (release) patch.oldAddresses = [];
      return store.updateGame(game.id, { ...patch, address: null });
    },

    // Neuer geheimer Link für ein privates Spiel: der alte Link (und laufende Einladungen) gilt danach nicht mehr.
    resetAccessKey(user, id) {
      const game = owned(user, id);
      if (game.visibility !== "private") throw new GameError(400, "Only private games have a secret link.");
      return store.updateGame(game.id, { accessKey: newAccessKey(), updatedAt: Date.now() });
    },

    // input: HTML-Text (wie bisher) oder { html | files | zip }. Ergebnis: Spiel plus warnings (nicht gespeichert).
    publish(user, input, { title, visibility, address, description, tags, via } = {}) {
      checkPaused();
      const h = hostingOf(user);
      if (store.gamesByOwner(user.id).length >= h.maxGamesPerUser) throw new GameError(403, `You already have ${h.maxGamesPerUser} games, the most your plan allows. Delete one to upload a new one.`);
      const prepared = prepare(typeof input === "string" ? { html: input } : input || {}, bundleLimits(h));
      const { files, bytes, html, type, typeReason, warnings, apiNotes } = prepared;
      checkTypeLimits(h, prepared);
      checkStorage(user, bytes);
      let vis = "unlisted"; // neue Spiele erst nur per Link (Jasons KI-Test 2026-12-14): öffentlich auf Discover nur auf Wunsch
      if (visibility !== undefined && visibility !== null && visibility !== "") {
        vis = cleanVisibility(visibility);
        if (!vis) throw new GameError(400, VIS_ERROR);
        checkPrivate(user, vis, null);
      }
      const addr = address === undefined ? null : cleanAddress(user, address, null);
      checkRate(user);
      const now = Date.now();
      const draft = {
        id: newGameId(), ownerId: user.id,
        title: checkTitle(cleanTitle(title) || titleFromHtml(html) || "Unbenanntes Spiel"),
        description: maskOffensive(descriptionFromHtml(html), blockedWords()),
        ...(description !== undefined && description !== null && description !== "" ? checkDescription(description) : {}),
        ...(tags !== undefined && tags !== null ? { tags: checkTags(tags) } : {}),
        visibility: vis,
        ...(vis === "private" ? { accessKey: newAccessKey() } : {}),
        bytes, type, typeReason, views: 0, createdAt: now, updatedAt: now,
        via: ["mcp", "dashboard", "api"].includes(via) ? via : "api", versions: 1, // Kennzahlen (lib/metrics.js)
        ...(addr ? { address: addr, oldAddresses: [] } : {}),
      };
      // Jam-Tag schon beim Veröffentlichen (KI liefert Tags): gleiche Regeln wie beim Bearbeiten
      if (draft.tags && draft.tags.length && tagsChanged) {
        try { Object.assign(draft, tagsChanged({ tags: [] }, draft.tags, vis)); }
        catch (e) { if (e.status) throw new GameError(e.status, e.message); throw e; }
      }
      const saved = store.putGame({ ...draft, ...checkUpload(draft, files) }, files);
      afterSave(saved);
      return { ...saved, warnings, apiNotes };
    },

    // Neue Version und/oder neue Angaben; der Link bleibt gleich.
    // replaceAll: true = die gesendeten Dateien sind das ganze Spiel (Dashboard, REST-PUT).
    // Sonst werden nur die gesendeten Dateien ersetzt/ergänzt und removeFiles gelöscht (Connector).
    update(user, id, { html, files, zip, removeFiles, edits, replaceAll = false, title, visibility, address, description, tags } = {}) {
      const game = owned(user, id);
      const patch = { updatedAt: Date.now() };
      if (tags !== undefined) patch.tags = checkTags(tags);
      // Eigene Beschreibung (Dashboard/Connector): ersetzt die aus <meta name="description"> und bleibt bei neuen Versionen
      if (description !== undefined) Object.assign(patch, checkDescription(description));
      if (title !== undefined) { const t = cleanTitle(title); if (!t) throw new GameError(400, "Title is missing."); patch.title = checkTitle(t); }
      if (visibility !== undefined) {
        const v = cleanVisibility(visibility); if (!v) throw new GameError(400, VIS_ERROR);
        checkPrivate(user, v, game);
        patch.visibility = v;
        if (v === "private" && game.visibility !== "private") patch.accessKey = newAccessKey(); // jedes Mal neu: ein früherer Link wird nie wieder gültig
      }
      // Game Jams (lib/jams.js): Jam-Tag nur während des Jams setzbar, Teilnahme wird am Spiel vermerkt
      if (patch.tags && tagsChanged) {
        try { Object.assign(patch, tagsChanged(game, patch.tags, patch.visibility || game.visibility)); }
        catch (e) { if (e.status) throw new GameError(e.status, e.message); throw e; }
      }
      if (address !== undefined && (address || null) !== (game.address || null)) {
        // Entfernen geht immer (auch nach einem Wechsel zu Free), ändern nur mit Pro
        const name = cleanAddress(user, address, game);
        const changes = (game.addressChanges || []).filter(t => Date.now() - t < 24 * 3600 * 1000);
        if (changes.length >= SERVER.addressChangesPerDay && !isAdmin(user)) throw new GameError(429, `You can change the address ${SERVER.addressChangesPerDay} times a day. Please try again tomorrow.`);
        Object.assign(patch, addressPatch(game, name), { addressChanges: [...changes, Date.now()] });
      }
      if (hasContent({ html, files, zip, removeFiles, edits })) {
        checkPaused();
        const map = replaceAll ? new Map() : store.readGameFiles(game.id);
        for (const raw of removeFiles || []) {
          const p = wrap(() => bundle.cleanPath(raw));
          if (!map.delete(p)) throw new GameError(400, `Can't remove “${p}”: the game has no such file.`);
        }
        const limits = bundleLimits(hostingOf(user));
        if (html !== undefined || files !== undefined || zip !== undefined) for (const f of toList({ html, files, zip }, limits)) map.set(wrap(() => bundle.cleanPath(f.path)), f.data);
        if (edits && edits.length) applyEdits(map, edits);
        if (!map.size) throw new GameError(400, "No game content: send an HTML file, a ZIP or a list of files.");
        const next = finish(map, limits);
        checkTypeLimits(hostingOf(user), next);
        checkStorage(user, next.bytes, game.id);
        checkRate(user);
        const draft = { ...game, ...patch, versions: (game.versions || 1) + 1, bytes: next.bytes, type: next.type, typeReason: next.typeReason, description: patch.description !== undefined ? patch.description : game.descriptionCustom ? game.description : (maskOffensive(descriptionFromHtml(next.html), blockedWords()) || game.description) };
        const saved = store.putGame({ ...draft, ...checkUpload(draft, next.files) }, next.files);
        afterSave(saved);
        return { ...saved, warnings: next.warnings, apiNotes: next.apiNotes };
      }
      return store.updateGame(game.id, patch);
    },
  };
}

module.exports = { createGames, GameError };
