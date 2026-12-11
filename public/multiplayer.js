/*
 * multiplayer.js – kleines SDK für Browser-Multiplayer über den generischen Relay.
 *
 *   const room = await Multiplayer.join();        // Raum aus ?room=… oder neuer Raum
 *   room.me.id                                     // eigene Spieler-ID
 *   room.presence({ x, y, score })                 // eigenen Zustand an alle verteilen
 *   room.peers()                                   // [{ peer, presence }] aller anderen
 *   room.onPeers(peers => …, () => …)              // bei Änderung / bei Verbindungsende
 *   room.send("typ", daten)                        // Nachricht an alle anderen
 *   room.send("typ", daten, peerId)                // Nachricht an einen Spieler
 *   room.on("typ", (daten, vonPeerId) => …)        // Nachrichten empfangen
 *   room.inviteLink()                              // Link für Mitspieler
 *   room.status / room.onStatus(s => …)            // "connected" | "reconnecting" | "closed"
 *   room.leave()
 *
 * Bausteine für Party- und Rundenspiele:
 *   room.state                                     // gemeinsamer Raumzustand, für alle gleich (nur lesen)
 *   room.setState({ round: 2, phase: "vote" })     // einzelne Felder ändern, null löscht ein Feld
 *   room.onState((state, changes, fromPeerId) => …)
 *   room.host / room.isHost / room.onHost(id => …) // genau ein Host pro Raum, wechselt automatisch
 *   room.setHost(peerId)                           // Host abgeben (nur Host)
 *   room.lobby / room.onLobby(l => …)              // { maxPlayers, locked }
 *   room.setLobby({ maxPlayers: 6, locked: true }) // nur Host; gilt für neue Spieler
 *   room.kick(peerId, { ban: true })               // Spieler entfernen (nur Host), ban: auch nicht wieder rein
 *   room.mute(peerId, true|false)                  // im Chat stummschalten (nur Host)
 *   room.code                                      // kurzer Raumcode zum Eintippen, z. B. "KXQPA"
 *   room.me.name / room.setName("Lea")             // Spielername (gefiltert), peers() enthält name
 *   room.chat.send("hi") / room.chat.messages() / room.chat.onMessage(m => …)  // m = { id, from, name, text, at }
 *
 * Multiplayer.join() lehnt mit err.code "full" | "locked" | "gone" ab, wenn man nicht in den Raum kommt.
 *
 * Reißt die Verbindung kurz ab (Handy-Bildschirm aus, WLAN-Wechsel), verbindet das SDK selbst neu und
 * behält die Spieler-ID; die anderen sehen solange den letzten Stand. onClose kommt erst, wenn es endgültig
 * nicht mehr klappt (nach etwa 2 Minuten) oder das Spiel offline genommen wurde.
 *
 * Die Schnittstelle lehnt sich an die Room-API von Claude-Artifacts an
 * (presence / peers / onPeers), damit Spiele aus dem Chat fast unverändert laufen.
 */
(function (global) {
  "use strict";
  if (global.Multiplayer) return; // schon geladen (z. B. vom Hosting automatisch eingefügt)

  const PRESENCE_INTERVAL_MS = 50; // höchstens 20 Presence-Updates pro Sekunde

  // Kurzer Raumcode ohne verwechselbare Zeichen (kein I, L, O, 0, 1), gut am Handy einzutippen
  function randomRoomId() {
    const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    let s = "";
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    for (const b of bytes) s += abc[b % abc.length];
    return s;
  }

  function defaultServer() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws`;
  }

  // Nach diesen Schließ-Codes nicht neu verbinden (siehe lib/relay.js): falsche ID, Raum voll,
  // fremde Seite, Spiel weg/gesperrt, von neuer Verbindung ersetzt, Wartung (Notschalter)
  const FINAL_CODES = new Set([4000, 4001, 4002, 4003, 4004, 4008, 4009, 4010, 4011, 4012, 4503]);
  const CODE_NAMES = { 4000: "bad_room", 4001: "full", 4002: "locked", 4003: "origin", 4004: "gone", 4008: "idle", 4010: "kicked",
    4011: "game_full", 4012: "rooms_full", 4013: "server_full", 4029: "too_many", 4503: "maintenance" };
  const RETRY_FOR_MS = 2 * 60 * 1000; // so lange wird nach einem Abbruch versucht, wieder reinzukommen
  const QUEUE_MAX = 100;              // Nachrichten, die während eines Abbruchs gesendet werden, warten hier

  // Name merken, wo der Browser es erlaubt (in der Sandbox oft nicht)
  function loadName() { try { return sessionStorage.getItem("mp_name") || localStorage.getItem("mp_name") || ""; } catch { return ""; } }
  function saveName(n) { try { sessionStorage.setItem("mp_name", n); localStorage.setItem("mp_name", n); } catch { /* egal */ } }

  function join(opts = {}) {
    const url = new URL(location.href);
    let roomId = opts.room || opts.code || url.searchParams.get("room");
    if (roomId) roomId = String(roomId).trim().toUpperCase(); // Codes gelten ohne Groß-/Kleinschreibung
    if (!roomId) {
      roomId = randomRoomId();
      url.searchParams.set("room", roomId);
      try { history.replaceState(null, "", url); } catch { /* manche Sandboxen erlauben das nicht */ }
    }
    const server = opts.server || global.MULTIPLAYER_SERVER || defaultServer();
    const game = opts.game || global.MULTIPLAYER_GAME; // vom Hosting gesetzt: Räume gehören zu diesem Spiel
    let myName = opts.name || loadName();
    const baseUrl = `${server}?room=${encodeURIComponent(roomId)}${game ? `&game=${encodeURIComponent(game)}` : ""}`;

    return new Promise((resolve, reject) => {
      const peers = new Map();            // peerId -> { peer, presence }
      const peerListeners = [];           // [onChange, onClose]
      const msgListeners = new Map();     // type -> Set(fn)
      const statusListeners = new Set();  // fn(status)
      const stateListeners = new Set(), hostListeners = new Set(), lobbyListeners = new Set();
      let state = {}, host = null, lobby = { maxPlayers: 16, locked: false, started: false };
      let chatLog = [], muted = new Set();
      const chatListeners = new Set();
      let ws = null;
      let me = null, myKey = null;
      let status = "connecting";          // connecting | connected | reconnecting | closed
      let closed = false;                 // bewusst verlassen oder endgültig getrennt
      let retryTimer = null, attempt = 0, offlineSince = 0;
      const queue = [];                   // gesendet während eines Abbruchs

      function setStatus(s) {
        if (s === status) return;
        status = s;
        for (const fn of statusListeners) try { fn(s); } catch (e) { console.error(e); }
      }

      // Presence wird gebündelt: nur der jeweils letzte Stand geht raus.
      let pendingPresence, lastPresence, lastSentJson = "", flushTimer = null, lastFlush = 0;
      function flushPresence() {
        flushTimer = null;
        if (pendingPresence === undefined || !ws || ws.readyState !== WebSocket.OPEN) return;
        const json = JSON.stringify(pendingPresence);
        pendingPresence = undefined;
        if (json === lastSentJson) return;
        lastSentJson = json;
        lastFlush = performance.now();
        ws.send(`{"t":"presence","d":${json}}`);
      }

      function list() {
        return [...peers.values()].map(p => ({ peer: p.peer, name: p.name, presence: p.presence, ...(muted.has(p.peer) ? { muted: true } : {}) }));
      }
      function emitPeers() {
        const l = list();
        for (const [onChange] of peerListeners) try { onChange && onChange(l); } catch (e) { console.error(e); }
      }
      function emitClose(reason) {
        peers.clear();
        for (const [, onClose] of peerListeners) try { onClose && onClose(reason); } catch (e) { console.error(e); }
      }
      const emit = (set, ...args) => { for (const fn of set) try { fn(...args); } catch (e) { console.error(e); } };
      function applyState(changes, from) {
        const next = { ...state };
        for (const [k, v] of Object.entries(changes)) { if (v === null) delete next[k]; else next[k] = v; }
        state = Object.freeze(next);
        emit(stateListeners, state, changes, from);
      }
      function setHost(id) { if (id !== host) { host = id; emit(hostListeners, host); } }
      function rawSend(obj) {
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
        else if (!closed && me && queue.length < QUEUE_MAX) queue.push(obj);
      }

      const room = {
        get id() { return roomId; },
        get code() { return roomId; },
        get me() { return me; },
        // "connected", "reconnecting" (Verbindung kurz weg, wird automatisch wiederhergestellt) oder "closed"
        get status() { return status; },
        peers: list,
        presence(state) {
          pendingPresence = state;
          lastPresence = state;
          if (!flushTimer) {
            const wait = Math.max(0, PRESENCE_INTERVAL_MS - (performance.now() - lastFlush));
            flushTimer = setTimeout(flushPresence, wait);
          }
          return Promise.resolve();
        },
        onPeers(onChange, onClose) {
          const entry = [onChange, onClose];
          peerListeners.push(entry);
          return () => { const i = peerListeners.indexOf(entry); if (i >= 0) peerListeners.splice(i, 1); };
        },
        onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
        send(type, data, to) { rawSend({ t: "msg", type, d: data ?? null, ...(to ? { to } : {}) }); },
        // ---- gemeinsamer Raumzustand ----
        get state() { return state; },
        setState(changes) {
          if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new TypeError("setState erwartet ein Objekt");
          const clean = JSON.parse(JSON.stringify(changes));
          applyState(clean, me && me.id); // sofort lokal, der Server schickt es allen in fester Reihenfolge zurück
          rawSend({ t: "state", d: clean });
        },
        onState(fn) { stateListeners.add(fn); return () => stateListeners.delete(fn); },
        // ---- Host ----
        get host() { return host; },
        get isHost() { return !!me && host === me.id; },
        onHost(fn) { hostListeners.add(fn); return () => hostListeners.delete(fn); },
        setHost(peerId) { rawSend({ t: "sethost", peer: peerId }); },
        // ---- Lobby (nur Host) ----
        get lobby() { return lobby; },
        onLobby(fn) { lobbyListeners.add(fn); return () => lobbyListeners.delete(fn); },
        setLobby(opts) { rawSend({ t: "lobby", d: { ...(opts || {}) } }); },
        kick(peerId, o = {}) { rawSend({ t: "kick", peer: peerId, ban: !!o.ban }); },
        mute(peerId, on = true) { rawSend({ t: "mute", peer: peerId, muted: !!on }); },
        isMuted(peerId) { return muted.has(peerId || (me && me.id)); },
        // ---- Namen ----
        setName(name) {
          name = String(name || "").trim().slice(0, 24);
          if (!name) return;
          myName = name; saveName(name);
          if (me) me.name = name;
          rawSend({ t: "name", name });
        },
        nameOf(peerId) { if (me && peerId === me.id) return me.name; const p = peers.get(peerId); return p ? p.name : undefined; },
        // ---- Chat ----
        chat: {
          send(text) { text = String(text || "").trim(); if (text) rawSend({ t: "chat", text: text.slice(0, 300) }); },
          messages() { return chatLog.slice(); },
          onMessage(fn) { chatListeners.add(fn); return () => chatListeners.delete(fn); },
        },
        on(type, fn) {
          if (!msgListeners.has(type)) msgListeners.set(type, new Set());
          msgListeners.get(type).add(fn);
          return () => msgListeners.get(type).delete(fn);
        },
        inviteLink() {
          const u = new URL(location.href);
          u.searchParams.set("room", roomId);
          return u.toString();
        },
        leave() {
          if (closed) return;
          closed = true;
          clearTimeout(retryTimer);
          try { if (ws && ws.readyState === WebSocket.OPEN) ws.send('{"t":"bye"}'); } catch { /* egal */ }
          if (ws) ws.close();
          setStatus("closed");
        },
      };

      function connect() {
        retryTimer = null;
        const resume = (me && myKey ? `&peer=${encodeURIComponent(me.id)}&key=${encodeURIComponent(myKey)}` : "") +
          (myName ? `&name=${encodeURIComponent(myName)}` : "");
        const sock = new WebSocket(baseUrl + resume);
        ws = sock;

        sock.onmessage = (ev) => {
          let m;
          try { m = JSON.parse(ev.data); } catch { return; }
          switch (m.t) {
            case "welcome": {
              const first = !me;
              if (!m.resumed) me = { id: m.id, name: m.name }; // neuer Platz (z. B. zu lange weg): neue ID
              else me.name = m.name;
              myKey = m.key;
              if (m.room) roomId = m.room; // der Server kann einen anderen Raum zuweisen (z. B. ein Raum pro Spiel)
              attempt = 0; offlineSince = 0;
              peers.clear();
              for (const p of m.peers) peers.set(p.peer, { peer: p.peer, name: p.name, presence: p.presence });
              chatLog = Array.isArray(m.chat) ? m.chat.slice() : [];
              muted = new Set(m.muted || []);
              // Server-Stand gewinnt (auch nach einem Abbruch)
              state = Object.freeze({ ...(m.state || {}) });
              if (m.lobby) lobby = Object.freeze({ ...m.lobby });
              host = m.host || null;
              setStatus("connected");
              if (first) resolve(room);
              else {
                // eigenen Stand wieder verteilen und Liegengebliebenes nachsenden
                if (lastPresence !== undefined) { lastSentJson = ""; pendingPresence = lastPresence; flushPresence(); }
                while (queue.length) sock.send(JSON.stringify(queue.shift()));
              }
              emitPeers();
              emit(stateListeners, state, null, null);
              emit(hostListeners, host);
              emit(lobbyListeners, lobby);
              break;
            }
            case "state":
              // eigene Änderung kommt als Bestätigung zurück; erneut anwenden hält alle in gleicher Reihenfolge
              if (m.d && typeof m.d === "object") applyState(m.d, m.from);
              break;
            case "host":
              setHost(m.peer);
              break;
            case "name": {
              const p = peers.get(m.peer);
              if (p) { p.name = m.name; emitPeers(); }
              break;
            }
            case "chat":
              chatLog.push(m.m);
              if (chatLog.length > 50) chatLog.shift();
              emit(chatListeners, m.m);
              break;
            case "mute":
              if (m.muted) muted.add(m.peer); else muted.delete(m.peer);
              emitPeers();
              break;
            case "lobby":
              lobby = Object.freeze({ ...m.d });
              emit(lobbyListeners, lobby);
              break;
            case "error":
              console.warn("[Multiplayer]", m.code, m.max ? `(max ${m.max} bytes)` : "");
              if (m.state) { state = Object.freeze({ ...m.state }); emit(stateListeners, state, null, null); }
              if (m.code === "muted" || m.code === "chat_too_fast")
                emit(chatListeners, { system: true, code: m.code, text: m.code === "muted" ? "The host muted you." : "Slow down a little." });
              break;
            case "join":
              peers.set(m.peer, { peer: m.peer, name: m.name, presence: null });
              emitPeers();
              break;
            case "leave":
              peers.delete(m.peer);
              emitPeers();
              break;
            case "presence": {
              const p = peers.get(m.peer) || { peer: m.peer };
              p.presence = m.d;
              peers.set(m.peer, p);
              emitPeers();
              break;
            }
            case "msg": {
              const set = msgListeners.get(m.type);
              if (set) for (const fn of set) try { fn(m.d, m.from); } catch (e) { console.error(e); }
              break;
            }
          }
        };

        sock.onerror = () => {};
        sock.onclose = (ev) => {
          if (ws !== sock) return;
          if (!me) { // erste Verbindung hat nicht geklappt
            closed = true; setStatus("closed");
            const code = CODE_NAMES[ev.code] || "connect_failed";
            const text = { full: "Room is full", locked: "Game already started", gone: "Game not found", kicked: "Removed from this room",
              game_full: "This game is full right now", rooms_full: "No free room in this game right now", server_full: "Server is busy, try again in a minute" }[code];
            reject(Object.assign(new Error(text || ev.reason || "Verbindung zum Server fehlgeschlagen"), { code }));
            return;
          }
          if (closed) { emitClose("left"); return; }
          if (FINAL_CODES.has(ev.code)) { closed = true; queue.length = 0; setStatus("closed"); emitClose(ev.code === 4010 ? "kicked" : ev.code === 4008 ? "idle" : "disconnected"); return; }
          // Unerwarteter Abbruch: automatisch neu verbinden, die anderen sehen uns solange weiter
          if (!offlineSince) offlineSince = Date.now();
          if (Date.now() - offlineSince > RETRY_FOR_MS) { closed = true; queue.length = 0; setStatus("closed"); emitClose("disconnected"); return; }
          setStatus("reconnecting");
          scheduleRetry();
        };
      }

      function scheduleRetry(now) {
        if (closed || retryTimer || status !== "reconnecting") return;
        const wait = now ? 0 : Math.min(5000, 300 * 2 ** attempt) * (0.8 + Math.random() * 0.4);
        attempt++;
        retryTimer = setTimeout(connect, wait);
      }
      // Wieder online oder Tab wieder sichtbar: sofort versuchen statt auf den Timer zu warten
      const retryNow = () => { if (status === "reconnecting" && retryTimer) { clearTimeout(retryTimer); retryTimer = null; scheduleRetry(true); } };
      global.addEventListener && global.addEventListener("online", retryNow);
      global.document && global.document.addEventListener("visibilitychange", () => { if (!document.hidden) retryNow(); });
      // Tab wird geschlossen oder verlassen: sofort abmelden, damit die anderen nicht 20 s warten.
      // (persisted = Seite kommt in den Zurück-Cache, z. B. beim App-Wechsel auf iOS: dann nicht abmelden)
      global.addEventListener && global.addEventListener("pagehide", (e) => {
        if (!e.persisted && ws && ws.readyState === WebSocket.OPEN) try { ws.send('{"t":"bye"}'); } catch { /* egal */ }
      });

      connect();
    });
  }

  // ======================================================================================
  // Fertige Oberfläche (optional): Lobby und Chat. Spiele müssen sie nicht nutzen, sparen sich damit aber
  // Raumcode, Einladen, Namen, Spielerliste, Host-Rechte, Moderation und Chat.
  //
  //   const room = await Multiplayer.lobby({ title: "Quiz Night", minPlayers: 2, maxPlayers: 8,
  //                                          onStart: (room) => startRound() });
  //   room.setLobby({ started: false })   // (Host) zurück in die Lobby, z. B. nach Spielende
  //   Multiplayer.chatBox(room)           // Chat-Fenster ohne Lobby
  // ======================================================================================
  const UI_CSS = `
    :host { all: initial; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1c2420; }
    * { box-sizing: border-box; }
    .ov { position: fixed; inset: 0; background: rgba(28,36,32,.55); display: flex; align-items: center; justify-content: center; padding: 16px; }
    .card { background: #fbfaf6; border-radius: 16px; width: min(440px, 100%); max-height: 100%; overflow: auto; padding: 20px;
            box-shadow: 0 10px 40px rgba(0,0,0,.25); border: 1px solid rgba(28,36,32,.12); }
    h2 { margin: 0 0 4px; font-size: 20px; }
    .muted { color: #5f6a63; font-size: 13px; }
    .code { font: 700 34px/1 ui-monospace, monospace; letter-spacing: .12em; margin: 12px 0 6px; }
    .row { display: flex; gap: 8px; align-items: center; }
    .row > input { flex: 1; min-width: 0; }
    input { font: inherit; padding: 8px 10px; border: 1px solid #cfcdc2; border-radius: 8px; background: #fff; color: inherit; }
    button { font: 600 13px/1.2 inherit; font-family: inherit; border: 1px solid #1c2420; border-radius: 8px; padding: 8px 12px; background: #fff; color: #1c2420; cursor: pointer; }
    button.primary { background: #a9dc76; }
    button.small { padding: 3px 7px; font-size: 12px; border-color: #cfcdc2; }
    button:disabled { opacity: .5; cursor: default; }
    ul { list-style: none; margin: 8px 0; padding: 0; }
    li { display: flex; align-items: center; gap: 6px; padding: 6px 0; border-bottom: 1px solid rgba(28,36,32,.08); }
    li .n { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tag { font-size: 11px; padding: 1px 6px; border-radius: 99px; background: #eceade; color: #3b463f; }
    .tag.host { background: #a9dc76; color: #1c2420; }
    .sec { margin-top: 16px; }
    .msg { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: #fff3d6; }
    .chat { position: fixed; left: 12px; bottom: 12px; width: min(300px, calc(100vw - 24px)); background: rgba(251,250,246,.96);
            border-radius: 12px; border: 1px solid rgba(28,36,32,.15); box-shadow: 0 4px 18px rgba(0,0,0,.15); }
    .chat .head { display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; cursor: pointer; font-weight: 600; font-size: 13px; }
    .chat .body { display: none; padding: 0 10px 10px; }
    .chat.open .body { display: block; }
    .lines { height: 180px; overflow-y: auto; font-size: 13px; margin-bottom: 6px; }
    .line { padding: 2px 0; word-wrap: break-word; }
    .line b { margin-right: 4px; }
    .line .sys { color: #8a5a00; }
    .line a { color: #8b938e; font-size: 11px; margin-left: 4px; text-decoration: none; }
    .badge { background: #a9dc76; border-radius: 99px; padding: 0 6px; font-size: 11px; }
  `;
  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (k in e) e[k] = v; else e.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) e.append(k);
    return e;
  }
  function mount(id, z) {
    let host = document.getElementById(id);
    if (host) host.remove();
    host = el("div", { id });
    host.style.cssText = `position:fixed;z-index:${z};inset:auto`;
    const root = host.attachShadow({ mode: "open" });
    root.append(el("style", { textContent: UI_CSS }));
    (document.body || document.documentElement).append(host);
    return { host, root };
  }
  const whenBody = () => document.body ? Promise.resolve() : new Promise(r => document.addEventListener("DOMContentLoaded", r, { once: true }));
  function newRoomUrl(code) {
    const u = new URL(location.href);
    if (code) u.searchParams.set("room", code.trim().toUpperCase()); else u.searchParams.delete("room");
    return u.toString();
  }
  async function copy(text, btn, label) {
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copied!"; }
    catch { window.prompt && window.prompt("Copy this link:", text); }
    setTimeout(() => { btn.textContent = label; }, 1500);
  }

  // ---------- Chat-Fenster ----------
  function chatBox(room, opts = {}) {
    if (!room || !room.chat) return null;
    let open = !!opts.open, unread = 0;
    const { host, root } = mount("__mp_chat", 2147483602); // über der Lobby, damit man dort schon schreiben kann
    const lines = el("div", { className: "lines", role: "log", "aria-live": "polite" });
    const count = el("span", { className: "badge", hidden: true });
    const input = el("input", { placeholder: "Say something…", maxLength: 300, "aria-label": "Chat message" });
    const box = el("div", { className: "chat" + (open ? " open" : "") },
      el("div", { className: "head", on: { click: () => { open = !open; box.classList.toggle("open", open); if (open) { unread = 0; count.hidden = true; input.focus(); } } } },
        el("span", {}, "Chat ", count), el("span", { className: "muted" }, "▾")),
      el("div", { className: "body" }, lines,
        el("form", { className: "row", on: { submit: (e) => { e.preventDefault(); room.chat.send(input.value); input.value = ""; } } },
          input, el("button", { type: "submit", className: "primary" }, "Send"))));
    root.append(box);
    const report = (global.HOST_INFO || {}).report;
    function line(m) {
      if (m.system) return el("div", { className: "line" }, el("span", { className: "sys" }, m.text));
      const mine = room.me && m.from === room.me.id;
      const d = el("div", { className: "line" }, el("b", {}, (m.name || "?") + ":"), m.text);
      if (!mine && report) {
        const u = new URL(report); u.searchParams.set("text", `Chat message from "${m.name}" in room ${room.code}: ${m.text}`);
        d.append(el("a", { href: u.toString(), target: "_blank", rel: "noopener", title: "Report this message" }, "report"));
      }
      return d;
    }
    function add(m) {
      const atEnd = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 4;
      lines.append(line(m));
      while (lines.children.length > 60) lines.firstChild.remove();
      if (atEnd) lines.scrollTop = lines.scrollHeight;
      if (!open && !m.system) { unread++; count.textContent = String(unread); count.hidden = false; }
    }
    room.chat.messages().forEach(add); unread = 0; count.hidden = true;
    const off = room.chat.onMessage(add);
    return { element: host, open() { if (!open) box.querySelector(".head").click(); }, remove() { off(); host.remove(); } };
  }

  // ---------- Lobby ----------
  async function lobby(opts = {}) {
    await whenBody();
    const { host: overlay, root } = mount("__mp_lobby", 2147483601);
    const card = el("div", { className: "card", role: "dialog", "aria-modal": "true" });
    root.append(el("div", { className: "ov" }, card));
    const title = opts.title || document.title || "Game lobby";

    let room = opts.room;
    if (!room) {
      card.replaceChildren(el("h2", {}, title), el("p", { className: "muted" }, "Connecting…"));
      try { room = await join(opts); }
      catch (err) {
        if (err.code === "full" || err.code === "locked" || err.code === "kicked") {
          const text = { full: "This room is full.", locked: "This game has already started.", kicked: "You were removed from this room." }[err.code];
          card.replaceChildren(el("h2", {}, title), el("p", { className: "msg" }, text),
            el("div", { className: "row sec" }, el("button", { className: "primary", on: { click: () => { location.href = newRoomUrl(); } } }, "Start a new room")));
          return new Promise(() => {}); // bleibt hier; der Knopf lädt die Seite neu
        }
        overlay.remove();
        throw err; // keine Verbindung (z. B. Chat-Vorschau): Spiel entscheidet selbst, z. B. allein spielen
      }
    }
    const minPlayers = opts.minPlayers || 1;
    if (room.isHost && opts.maxPlayers) room.setLobby({ maxPlayers: opts.maxPlayers });
    const chat = opts.chat === false ? null : chatBox(room, { open: false });

    let resolveStart, firstStart = true;
    const started = new Promise(r => { resolveStart = r; });

    function render() {
      if (room.lobby.started) { overlay.style.display = "none"; return; }
      overlay.style.display = "";
      const players = [{ peer: room.me.id, name: room.me.name, me: true }, ...room.peers()];
      const n = players.length, max = room.lobby.maxPlayers;
      const nameIn = el("input", { value: room.me.name || "", maxLength: 24, "aria-label": "Your name" });
      const linkBtn = el("button", { type: "button", on: { click: () => copy(room.inviteLink(), linkBtn, "Copy invite link") } }, "Copy invite link");
      const codeIn = el("input", { placeholder: "Code", maxLength: 12, "aria-label": "Room code", style: "text-transform:uppercase" });
      const list = el("ul", {}, ...players.map(p => {
        const isHost = room.host === p.peer;
        const li = el("li", {}, el("span", { className: "n" }, p.name || "Player"),
          isHost ? el("span", { className: "tag host" }, "host") : null,
          p.me ? el("span", { className: "tag" }, "you") : null,
          p.muted ? el("span", { className: "tag" }, "muted") : null);
        if (room.isHost && !p.me) {
          li.append(
            el("button", { type: "button", className: "small", title: "Make host", on: { click: () => room.setHost(p.peer) } }, "Make host"),
            el("button", { type: "button", className: "small", on: { click: () => room.mute(p.peer, !p.muted) } }, p.muted ? "Unmute" : "Mute"),
            el("button", { type: "button", className: "small", title: "Remove from room", on: { click: () => room.kick(p.peer) } }, "Remove"));
        }
        return li;
      }));
      const startBtn = room.isHost
        ? el("button", { type: "button", className: "primary", disabled: n < minPlayers, on: { click: () => room.setLobby({ started: true, locked: opts.lockOnStart !== false }) } },
            n < minPlayers ? `Waiting for ${minPlayers - n} more…` : "Start game")
        : el("p", { className: "muted" }, "Waiting for the host to start…");
      card.replaceChildren(
        el("h2", {}, title),
        el("p", { className: "muted" }, "Room code"),
        el("div", { className: "code" }, room.code),
        el("div", { className: "row" }, linkBtn),
        el("div", { className: "sec" }, el("p", { className: "muted" }, "Your name"),
          el("form", { className: "row", on: { submit: (e) => { e.preventDefault(); room.setName(nameIn.value); } } },
            nameIn, el("button", { type: "submit" }, "Save"))),
        el("div", { className: "sec" }, el("p", { className: "muted" }, `Players ${n}${max < 16 ? " / " + max : ""}`), list),
        el("div", { className: "sec row" }, startBtn,
          room.isHost ? el("button", { type: "button", title: "No new players can join", on: { click: () => room.setLobby({ locked: !room.lobby.locked }) } },
            room.lobby.locked ? "Unlock room" : "Lock room") : (room.lobby.locked ? el("span", { className: "tag" }, "locked") : null)),
        el("div", { className: "sec" }, el("p", { className: "muted" }, "Join another room"),
          el("form", { className: "row", on: { submit: (e) => { e.preventDefault(); if (codeIn.value.trim()) location.href = newRoomUrl(codeIn.value); } } },
            codeIn, el("button", { type: "submit" }, "Join"))));
    }
    let wasStarted = room.lobby.started;
    function update() {
      // Fokus im Namensfeld nicht durch Neuzeichnen stören
      const focused = root.activeElement && root.activeElement.tagName === "INPUT";
      if (!focused || room.lobby.started) render();
      if (room.lobby.started && !wasStarted || (room.lobby.started && firstStart)) {
        const first = firstStart; firstStart = false;
        if (first) resolveStart(room);
        if (opts.onStart) try { opts.onStart(room); } catch (e) { console.error(e); }
      }
      wasStarted = room.lobby.started;
    }
    room.onPeers(update, () => { overlay.remove(); chat && chat.remove(); });
    room.onHost(update); room.onLobby(update);
    room.onStatus && room.onStatus(() => update());
    root.addEventListener("focusout", () => setTimeout(() => { if (!root.activeElement) render(); }, 0));
    update();
    return started;
  }

  global.Multiplayer = { join, lobby, chatBox };
})(window);
