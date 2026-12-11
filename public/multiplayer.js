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
 * Bestenliste (dauerhaft, pro Spiel, ohne Account; pro Name zählt der Bestwert):
 *   const lb = Multiplayer.leaderboard("main", { order: "desc" })   // "asc" z. B. für Zeiten
 *   await lb.submit(1234, { name: "Lea" })        // -> { rank, best, improved }
 *   await lb.top(10)                               // -> { entries: [{ rank, name, score }] }
 *   Multiplayer.leaderboardBox("main")             // fertige Anzeige (Overlay)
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

  const PRESENCE_INTERVAL_MS = 50; // höchstens 20 Presence-Updates pro Sekunde (oder weniger, wenn der Plan weniger erlaubt)

  // Kurzer Raumcode ohne verwechselbare Zeichen (kein I, L, O, 0, 1), gut am Handy einzutippen
  const DEFAULT_ROOM = "MAIN";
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

  let lastRoom = null; // für Namen in der Bestenliste

  function join(opts = {}) {
    const url = new URL(location.href);
    let roomId = opts.room || opts.code || url.searchParams.get("room");
    if (roomId) roomId = String(roomId).trim().toUpperCase(); // Codes gelten ohne Groß-/Kleinschreibung
    // Ohne Raum im Link landen alle in der Standard-Lobby des Spiels ("MAIN"). Eine weitere Lobby mit eigenem Code
    // gibt es nur auf Wunsch (join({ newRoom: true })), begrenzt durch die Anzahl Lobbys pro Spiel (Plan).
    if (!roomId && opts.newRoom) {
      roomId = randomRoomId();
      url.searchParams.set("room", roomId);
      try { history.replaceState(null, "", url); } catch { /* manche Sandboxen erlauben das nicht */ }
    }
    if (!roomId) roomId = DEFAULT_ROOM;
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
      let chatLog = [], muted = new Set(), singleRoom = false;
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
      // Presence nie schneller schicken, als der Server erlaubt (sonst gehen Stände verloren). Die Hälfte des
      // Nachrichtenbudgets bleibt für send/setState/Chat; das Budget gilt pro Spieler und pro Raum (geteilt).
      let presenceInterval = PRESENCE_INTERVAL_MS, rate = null;
      function applyRate(r = rate, players = peers.size + 1) {
        rate = r;
        if (!r || !r.perSecond) return;
        const perPlayer = Math.min(r.perSecond, r.room ? r.room / Math.max(1, players) : Infinity);
        presenceInterval = Math.max(PRESENCE_INTERVAL_MS, Math.ceil(1000 / (perPlayer * 0.5)));
      }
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
        get singleRoom() { return singleRoom; }, // Spiel hat nur einen Raum: kein Code nötig, der Link reicht
        get me() { return me; },
        // "connected", "reconnecting" (Verbindung kurz weg, wird automatisch wiederhergestellt) oder "closed"
        get status() { return status; },
        peers: list,
        presence(state) {
          pendingPresence = state;
          lastPresence = state;
          if (!flushTimer) {
            const wait = Math.max(0, presenceInterval - (performance.now() - lastFlush));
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
          if (roomId === DEFAULT_ROOM) u.searchParams.delete("room"); else u.searchParams.set("room", roomId);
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
              applyRate(m.rate, (m.peers || []).length + 1);
              myKey = m.key;
              singleRoom = !!m.singleRoom;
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
              if (first) { lastRoom = room; resolve(room); lbListeners.forEach((fn) => fn(null)); }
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
              applyRate();
              emitPeers();
              break;
            case "leave":
              peers.delete(m.peer);
              applyRate();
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
  // Fertige Ansichten (optional): Lobby, Chat, Bestenliste. Wer eine eigene Oberfläche baut, braucht sie nicht
  // und nutzt nur die Daten-Funktionen oben. Das Aussehen kommt NICHT aus dem Code, sondern aus dem
  // Baustein-Konfigurator im Dashboard (window.HOST_INFO.ui): Variante, Position, Farben, Schrift, Ecken.
  // Feinschliff per CSS des Spiels ist über ::part() möglich, z. B. #__mp_lobby::part(start):hover { … }.
  //
  //   const room = await Multiplayer.lobby({ title: "Quiz Night", minPlayers: 2, onStart: (room) => startRound() });
  //   Multiplayer.chatBox(room);
  //   Multiplayer.leaderboardBox("main");
  // ======================================================================================
  const UI_DEFAULTS = {
    theme: { accent: "#a9dc76", background: "#f6f5f0", text: "#1c2420", font: "system", radius: 12 },
    lobby: { variant: "card" },          // card | sidebar | bar
    leaderboard: { variant: "list", scope: "game", show: "manual" }, // list | podium | compact · game | lobby | both · manual | always
    chat: { variant: "panel", position: "left" }, // panel | bubbles · left | right
  };
  const FONTS = {
    system: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", "Quicksand", system-ui, sans-serif',
    serif: 'ui-serif, Georgia, "Times New Roman", serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  };
  // Einstellungen eines Bausteins: Standard < Dashboard (HOST_INFO.ui) < Vorschau im Konfigurator (opts.ui)
  function uiFor(block, override) {
    const saved = (global.HOST_INFO && global.HOST_INFO.ui) || {};
    const src = override || saved;
    return { theme: { ...UI_DEFAULTS.theme, ...(src.theme || {}) }, ...UI_DEFAULTS[block], ...(src[block] || {}) };
  }

  const UI_CSS = `
    :host { all: initial; font: 14px/1.45 var(--mp-font); color: var(--mp-ink); }
    * { box-sizing: border-box; font-family: inherit; }
    :host(.inline) .ov, :host(.inline) .chat, :host(.inline) .corner { position: absolute; }
    .muted { color: color-mix(in srgb, var(--mp-ink) 62%, transparent); }
    .ov { position: fixed; inset: 0; display: flex; padding: 16px; }
    .ov.card { background: color-mix(in srgb, var(--mp-ink) 60%, transparent); align-items: center; justify-content: center; }
    .ov.sidebar { justify-content: flex-end; padding: 0; pointer-events: none; }
    .ov.bar { align-items: flex-start; justify-content: center; pointer-events: none; }
    .box { background: var(--mp-bg); color: var(--mp-ink); border: 2px solid var(--mp-ink); border-radius: var(--mp-radius); overflow: auto; pointer-events: auto; }
    .ov.card .box { width: min(400px, 100%); max-height: 100%; box-shadow: 6px 6px 0 var(--mp-ink); }
    .ov.sidebar .box { width: min(320px, 100%); height: 100%; border-radius: 0; border-width: 0 0 0 2px; }
    .ov.bar .box { width: min(760px, 100%); display: flex; align-items: center; gap: 14px; padding: 10px 12px; box-shadow: 0 4px 0 var(--mp-ink); }
    .top { background: var(--mp-ink); color: var(--mp-bg); padding: 14px 18px 16px; }
    .eyebrow { font: 700 11px/1 ${FONTS.mono}; letter-spacing: .14em; text-transform: uppercase; color: var(--mp-accent); }
    h2 { margin: 6px 0 0; font-size: 21px; font-weight: 800; letter-spacing: -.02em; line-height: 1.15; }
    .body { padding: 16px 18px 18px; }
    .label { font: 700 11px/1 ${FONTS.mono}; letter-spacing: .1em; text-transform: uppercase; margin: 0 0 8px; opacity: .65; }
    .invite { display: flex; gap: 10px; align-items: stretch; }
    .tiles { display: flex; gap: 4px; }
    .tile { width: 32px; height: 40px; display: grid; place-items: center; background: #fff; color: #1c2420; border: 2px solid var(--mp-ink);
            border-radius: calc(var(--mp-radius) / 2); font: 800 21px/1 ${FONTS.mono}; }
    button { font: 700 13px/1 inherit; font-family: inherit; border: 2px solid var(--mp-ink); border-radius: calc(var(--mp-radius) * .66); padding: 9px 12px;
             background: var(--mp-bg); color: var(--mp-ink); cursor: pointer; transition: transform .06s, filter .12s, background .12s; }
    button:hover:not(:disabled) { filter: brightness(.95); }
    button:active:not(:disabled) { transform: translateY(1px); }
    button:focus-visible { outline: 3px solid var(--mp-accent); outline-offset: 2px; }
    button.primary { background: var(--mp-accent); color: #1c2420; }
    button.wide { width: 100%; padding: 13px; font-size: 15px; }
    button.ghost { border: 0; background: none; padding: 4px 6px; opacity: .7; }
    button.ghost:hover { opacity: 1; filter: none; }
    button.chip { padding: 5px 8px; font-size: 12px; border-width: 1.5px; }
    button:disabled { opacity: .5; cursor: default; }
    .grow { flex: 1; }
    input { font: inherit; padding: 9px 10px; border: 2px solid color-mix(in srgb, var(--mp-ink) 25%, transparent); border-radius: calc(var(--mp-radius) * .66);
            background: #fff; color: #1c2420; min-width: 0; }
    input:focus { outline: none; border-color: var(--mp-ink); }
    .row { display: flex; gap: 8px; align-items: center; }
    .row > input { flex: 1; }
    .sec { margin-top: 16px; }
    ul, ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
    li { background: color-mix(in srgb, var(--mp-ink) 4%, var(--mp-bg)); border: 1.5px solid color-mix(in srgb, var(--mp-ink) 12%, transparent);
         border-radius: calc(var(--mp-radius) * .8); padding: 7px 8px; }
    li.me { border-color: var(--mp-accent); background: color-mix(in srgb, var(--mp-accent) 18%, var(--mp-bg)); }
    .p { display: flex; align-items: center; gap: 9px; }
    .av { width: 26px; height: 26px; border-radius: calc(var(--mp-radius) / 2); flex: none; display: grid; place-items: center;
          font: 800 13px/1 ${FONTS.mono}; color: #1c2420; border: 1.5px solid var(--mp-ink); }
    .n { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .n input { width: 100%; padding: 4px 6px; border-width: 1.5px; font-weight: 600; }
    .tag { font: 700 10px/1 ${FONTS.mono}; letter-spacing: .06em; text-transform: uppercase; padding: 4px 6px; border-radius: 5px;
           background: color-mix(in srgb, var(--mp-ink) 8%, transparent); }
    .tag.host { background: var(--mp-ink); color: var(--mp-accent); }
    .acts { display: flex; gap: 6px; margin: 8px 0 1px 35px; flex-wrap: wrap; }
    .empty { border-style: dashed; background: transparent; text-align: center; font-size: 13px; padding: 9px; opacity: .7; }
    .wait { text-align: center; padding: 10px; border: 2px dashed color-mix(in srgb, var(--mp-ink) 25%, transparent); border-radius: calc(var(--mp-radius) * .8); font-weight: 600; }
    .dots::after { content: "…"; }
    .foot { display: flex; justify-content: space-between; align-items: center; margin-top: 10px; font-size: 12px; }
    .msg { margin: 0; padding: 10px 12px; border-radius: calc(var(--mp-radius) * .8); background: #fbf3e2; color: #1c2420; border: 1.5px solid #e9d6a8; font-weight: 600; }
    /* Lobby als schmale Leiste oben */
    .ov.bar .top { background: none; color: inherit; padding: 0; }
    .ov.bar .top .eyebrow { display: none; }
    .ov.bar h2 { margin: 0; font-size: 16px; white-space: nowrap; }
    .ov.bar .body { padding: 0; display: flex; align-items: center; gap: 12px; flex: 1; flex-wrap: wrap; }
    .ov.bar .label, .ov.bar .foot, .ov.bar .acts, .ov.bar .empty { display: none; }
    .ov.bar .sec { margin: 0; }
    .ov.bar ul { display: flex; gap: 4px; }
    .ov.bar li { padding: 0; border: 0; background: none; }
    .ov.bar li .n, .ov.bar li .tag, .ov.bar li button { display: none; }
    .ov.bar .tile { width: 24px; height: 30px; font-size: 16px; }
    .ov.bar .invite button { padding: 7px 10px; }
    .ov.bar .wide { width: auto; padding: 9px 16px; font-size: 14px; }
    .ov.bar .wait { padding: 7px 10px; font-size: 13px; }
    /* Bestenliste */
    .score { font: 800 14px/1 ${FONTS.mono}; }
    .podium { display: grid; grid-template-columns: 1fr 1.15fr 1fr; align-items: end; gap: 8px; margin-bottom: 12px; text-align: center; }
    .podium .col { display: grid; gap: 6px; justify-items: center; }
    .podium .step { width: 100%; border: 2px solid var(--mp-ink); border-radius: calc(var(--mp-radius) * .66) calc(var(--mp-radius) * .66) 0 0;
                    background: var(--mp-accent); color: #1c2420; font: 800 20px/1 ${FONTS.mono}; display: grid; place-items: center; }
    .podium .s1 .step { height: 74px; } .podium .s2 .step { height: 52px; } .podium .s3 .step { height: 38px; }
    .podium .nm { font-weight: 700; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .corner { position: fixed; top: 12px; right: 12px; width: min(260px, calc(100vw - 24px)); }
    .corner .top { padding: 10px 12px; display: flex; justify-content: space-between; align-items: center; }
    .corner h2 { font-size: 15px; margin: 0; }
    .corner .body { padding: 10px; }
    .corner li { padding: 5px 7px; }
    .corner .x { color: var(--mp-bg); }
    .tabs { display: flex; gap: 4px; margin-bottom: 10px; }
    .tabs button { flex: 1; padding: 6px 8px; font-size: 13px; background: transparent; }
    .tabs button.on { background: var(--mp-ink); color: var(--mp-bg); }
    /* Chat */
    .chat { position: fixed; bottom: 12px; width: min(300px, calc(100vw - 24px)); background: var(--mp-bg); border-radius: var(--mp-radius);
            border: 2px solid var(--mp-ink); box-shadow: 3px 3px 0 var(--mp-ink); overflow: hidden; }
    .chat.left { left: 12px; } .chat.right { right: 12px; }
    .chat .head { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; cursor: pointer; font-weight: 700; font-size: 13px;
                  background: var(--mp-ink); color: var(--mp-bg); }
    .chat .cbody { display: none; padding: 8px 10px 10px; }
    .chat.open .cbody { display: block; }
    .lines { height: 180px; overflow-y: auto; font-size: 13px; margin-bottom: 8px; display: flex; flex-direction: column; gap: 3px; }
    .line { word-wrap: break-word; }
    .line b { margin-right: 4px; }
    .line .sys { color: #9a6a12; }
    .line a { opacity: .6; font-size: 11px; margin-left: 4px; text-decoration: none; color: inherit; }
    .chat.bubbles .line { align-self: flex-start; max-width: 85%; padding: 5px 9px; border-radius: calc(var(--mp-radius) * .9);
                          background: color-mix(in srgb, var(--mp-ink) 7%, var(--mp-bg)); }
    .chat.bubbles .line.mine { align-self: flex-end; background: var(--mp-accent); color: #1c2420; }
    .chat.bubbles .line b { display: block; font-size: 11px; opacity: .7; }
    .chat.bubbles .line.mine b { display: none; }
    .badge { background: var(--mp-accent); color: #1c2420; border-radius: 99px; padding: 1px 7px; font-size: 11px; }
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
  // Ansicht in eigenem Shadow-DOM (Spiel-CSS und Ansicht beeinflussen sich nicht, außer über ::part).
  // container: in ein Element statt über die ganze Seite (Vorschau im Konfigurator).
  function mount(id, z, ui, container) {
    let host = (container || document).querySelector ? (container || document).querySelector("#" + id) : null;
    if (host) host.remove();
    host = el("div", { id });
    const t = ui.theme;
    const font = t.font === "game" ? (getComputedStyle(document.body).fontFamily || FONTS.system) : (FONTS[t.font] || FONTS.system);
    host.style.cssText = (container ? "position:absolute;inset:0;pointer-events:none;" : `position:fixed;z-index:${z};inset:auto;`) +
      `--mp-accent:${t.accent};--mp-bg:${t.background};--mp-ink:${t.text};--mp-radius:${Number(t.radius) || 0}px;--mp-font:${font}`;
    if (container) host.className = "inline";
    const root = host.attachShadow({ mode: "open" });
    root.append(el("style", { textContent: UI_CSS }));
    (container || document.body || document.documentElement).append(host);
    return { host, root };
  }
  const whenBody = () => document.body ? Promise.resolve() : new Promise(r => document.addEventListener("DOMContentLoaded", r, { once: true }));
  function newRoomUrl(code) {
    const u = new URL(location.href);
    u.searchParams.set("room", code ? code.trim().toUpperCase() : randomRoomId()); // ohne Code: neue Lobby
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
    const ui = uiFor("chat", opts.ui);
    let open = !!opts.open, unread = 0;
    const { host, root } = mount("__mp_chat", 2147483602, ui, opts.container); // über der Lobby, damit man dort schon schreiben kann
    const lines = el("div", { className: "lines", role: "log", "aria-live": "polite", part: "chat-lines" });
    const count = el("span", { className: "badge", hidden: true });
    const input = el("input", { placeholder: "Say something…", maxLength: 300, "aria-label": "Chat message", part: "chat-input" });
    const box = el("div", { className: `chat ${ui.variant === "bubbles" ? "bubbles" : "panel"} ${ui.position === "right" ? "right" : "left"}` + (open ? " open" : ""), part: "chat" },
      el("div", { className: "head", part: "chat-head", on: { click: () => { open = !open; box.classList.toggle("open", open); if (open) { unread = 0; count.hidden = true; input.focus(); } } } },
        el("span", {}, "Chat ", count), el("span", {}, "▾")),
      el("div", { className: "cbody" }, lines,
        el("form", { className: "row", on: { submit: (e) => { e.preventDefault(); room.chat.send(input.value); input.value = ""; } } },
          input, el("button", { type: "submit", className: "primary", part: "chat-send" }, "Send"))));
    box.style.pointerEvents = "auto";
    root.append(box);
    const report = (global.HOST_INFO || {}).report;
    function line(m) {
      if (m.system) return el("div", { className: "line" }, el("span", { className: "sys" }, m.text));
      const mine = room.me && m.from === room.me.id;
      const d = el("div", { className: "line" + (mine ? " mine" : ""), part: mine ? "chat-message mine" : "chat-message" }, el("b", {}, (m.name || "?") + (ui.variant === "bubbles" ? "" : ":")), m.text);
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
  // Farbe pro Spieler aus der ID: gleiche Person = gleiche Farbe auf allen Geräten
  const AV_COLORS = ["#a9dc76", "#f3d36b", "#8fc7e8", "#f2a6a0", "#c9b2ee", "#f6b878", "#9fdcc8", "#e8e3a0"];
  function avatar(p) {
    let h = 0; for (const ch of String(p.peer)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const a = el("span", { className: "av", textContent: (p.name || "?").trim().charAt(0).toUpperCase() || "?", part: "avatar" });
    a.style.background = AV_COLORS[h % AV_COLORS.length];
    return a;
  }

  async function lobby(opts = {}) {
    if (!opts.container) await whenBody();
    const ui = uiFor("lobby", opts.ui);
    const variant = ["card", "sidebar", "bar"].includes(ui.variant) ? ui.variant : "card";
    const { host: overlay, root } = mount("__mp_lobby", 2147483601, ui, opts.container);
    const card = el("div", { className: "box", role: "dialog", "aria-label": "Lobby", part: "lobby" });
    root.append(el("div", { className: "ov " + variant }, card));
    const title = opts.title || document.title || "Game lobby";
    const head = () => el("div", { className: "top", part: "lobby-header" }, el("div", { className: "eyebrow" }, "Lobby"), el("h2", { part: "lobby-title" }, title));

    // opts.room: ein schon verbundener Raum (Objekt) oder ein Raumcode (Text) für join
    let room = opts.room && typeof opts.room === "object" ? opts.room : null;
    if (!room) {
      card.replaceChildren(head(), el("div", { className: "body" }, el("div", { className: "wait dots" }, "Connecting")));
      try { room = await join(opts); }
      catch (err) {
        const texts = { full: "This room is full.", locked: "This game has already started.", kicked: "You were removed from this room.",
          game_full: "This game is full right now. Try again in a few minutes.", rooms_full: "There is no free room right now. Try again in a few minutes." };
        if (texts[err.code]) {
          const again = err.code === "game_full" || err.code === "rooms_full";
          card.replaceChildren(head(), el("div", { className: "body" }, el("p", { className: "msg" }, texts[err.code]),
            el("div", { className: "sec" }, el("button", { className: "primary wide", part: "button primary", on: { click: () => { location.href = again ? location.href : newRoomUrl(); } } },
              again ? "Try again" : "Start a new room"))));
          return new Promise(() => {}); // bleibt hier; der Knopf lädt die Seite neu
        }
        overlay.remove();
        throw err; // keine Verbindung (z. B. Chat-Vorschau): Spiel entscheidet selbst, z. B. allein spielen
      }
    }
    const minPlayers = opts.minPlayers || 1;
    if (room.isHost && opts.maxPlayers) room.setLobby({ maxPlayers: opts.maxPlayers });
    const chat = opts.chat === false ? null : chatBox(room, { open: false, ui: opts.ui, container: opts.container });

    let resolveStart, firstStart = true, openActs = null, editing = false;
    const started = new Promise(r => { resolveStart = r; });

    function playerRow(p) {
      const isHost = room.host === p.peer;
      let nameEl;
      if (p.me && editing) {
        const inp = el("input", { value: room.me.name || "", maxLength: 24, "aria-label": "Your name" });
        nameEl = el("form", { className: "n", on: { submit: (e) => { e.preventDefault(); editing = false; room.setName(inp.value); render(); } } }, inp);
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
        inp.addEventListener("blur", () => { if (editing) { editing = false; room.setName(inp.value); render(); } });
      } else nameEl = el("span", { className: "n", title: p.name || "" }, p.name || "Player");
      const row = el("div", { className: "p" }, avatar(p), nameEl,
        p.muted ? el("span", { className: "tag" }, "muted") : null,
        isHost ? el("span", { className: "tag host", part: "host-tag" }, "Host") : null,
        p.me && !editing ? el("button", { type: "button", className: "ghost", title: "Change your name", on: { click: () => { editing = true; render(); } } }, "Edit") : null,
        room.isHost && !p.me ? el("button", { type: "button", className: "ghost", "aria-label": "Player options", on: { click: () => { openActs = openActs === p.peer ? null : p.peer; render(); } } }, "•••") : null);
      const li = el("li", { className: p.me ? "me" : "", part: p.me ? "player me" : "player" }, row);
      if (room.isHost && !p.me && openActs === p.peer) {
        li.append(el("div", { className: "acts" },
          el("button", { type: "button", className: "chip", on: { click: () => { openActs = null; room.setHost(p.peer); } } }, "Make host"),
          el("button", { type: "button", className: "chip", on: { click: () => room.mute(p.peer, !p.muted) } }, p.muted ? "Unmute in chat" : "Mute in chat"),
          el("button", { type: "button", className: "chip", on: { click: () => { openActs = null; room.kick(p.peer); } } }, "Remove")));
      }
      return li;
    }

    function render() {
      if (room.lobby.started) { overlay.style.display = "none"; return; }
      overlay.style.display = "";
      const players = [{ peer: room.me.id, name: room.me.name, me: true }, ...room.peers()];
      const n = players.length, max = room.lobby.maxPlayers;
      const linkBtn = el("button", { type: "button", className: "grow", part: "button invite", on: { click: () => copy(room.inviteLink(), linkBtn, "Copy invite link") } }, "Copy invite link");
      const invite = room.singleRoom || room.code === "MAIN"
        ? el("div", { className: "invite" }, linkBtn)
        : el("div", { className: "invite" }, el("div", { className: "tiles", "aria-label": "Room code " + room.code, part: "code" }, ...[...room.code].map(ch => el("span", { className: "tile" }, ch))), linkBtn);
      const list = el("ul", { part: "players" }, ...players.map(playerRow));
      if (n < minPlayers) list.append(el("li", { className: "empty" }, `Waiting for ${minPlayers - n} more player${minPlayers - n > 1 ? "s" : ""}`));
      const action = room.isHost
        ? el("button", { type: "button", className: "primary wide", part: "button primary start", disabled: n < minPlayers, on: { click: () => room.setLobby({ started: true, locked: opts.lockOnStart !== false }) } }, "Start game")
        : el("div", { className: "wait", part: "waiting" }, el("span", { className: "dots" }, "Waiting for the host to start"));
      const foot = el("div", { className: "foot" },
        room.isHost
          ? el("button", { type: "button", className: "ghost", title: "When locked, nobody new can join", on: { click: () => room.setLobby({ locked: !room.lobby.locked }) } },
              room.lobby.locked ? "🔒 Room locked · unlock" : "Lock room")
          : el("span", {}, room.lobby.locked ? "🔒 Room locked" : ""),
        room.singleRoom ? el("span", {}) : el("span", {},
          el("button", { type: "button", className: "ghost", on: { click: () => { location.href = newRoomUrl(); } } }, "New lobby"),
          el("button", { type: "button", className: "ghost", on: { click: () => {
            const code = window.prompt ? window.prompt("Room code") : ""; if (code && code.trim()) location.href = newRoomUrl(code);
          } } }, "Join with a code")));
      card.replaceChildren(head(), el("div", { className: "body" },
        el("div", {}, el("p", { className: "label" }, room.singleRoom || room.code === "MAIN" ? "Invite friends" : "Room code"), invite),
        el("div", { className: "sec" }, el("p", { className: "label" }, `Players · ${n}${max < 99 ? " / " + max : ""}`), list),
        el("div", { className: "sec" }, action), foot));
    }
    let wasStarted = room.lobby.started;
    function update() {
      if (!editing || room.lobby.started) render();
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
    update();
    return started;
  }


  // ---------- Bestenliste ----------
  // scope: "game" = dauerhaft für das ganze Spiel (lobbyübergreifend), "lobby" = nur diese Lobby (verfällt mit ihr),
  // "both" = Ergebnisse zählen in beiden, die Anzeige hat zwei Reiter. Standard aus dem Dashboard, Code darf überschreiben.
  const lbListeners = new Set(); // Anzeigen, die nach einem eigenen Eintrag neu laden
  const pinned = new Map();      // board -> dauerhaft sichtbare Anzeige
  function leaderboard(board = "main", opts = {}) {
    const game = opts.game || global.MULTIPLAYER_GAME;
    const cfg = uiFor("leaderboard");
    const scope = ["game", "lobby", "both"].includes(opts.scope) ? opts.scope : (cfg.scope || "game");
    const base = `${location.protocol}//${location.host}/g/${encodeURIComponent(game || "")}/_lb/${encodeURIComponent(board)}`;
    const roomCode = () => opts.room || (lastRoom && lastRoom.code) || null;
    async function call(method, body, query = "") {
      if (!game) throw Object.assign(new Error("Leaderboards work only on the hosted game"), { code: "unavailable" });
      // text/plain: kein CORS-Vorab-Request nötig (Spiele laufen in der Sandbox)
      const r = await fetch(base + query, body ? { method, headers: { "content-type": "text/plain" }, body: JSON.stringify(body) } : { method });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(d.error || "Leaderboard error"), { code: r.status === 429 ? "too_fast" : r.status === 409 ? "too_many_boards" : r.status === 404 ? "closed" : "error" });
      return d;
    }
    const q = (s, extra = "") => {
      if (s !== "lobby") return extra ? "?" + extra : "";
      return "?room=" + encodeURIComponent(roomCode()) + (extra ? "&" + extra : "");
    };
    const lb = {
      board, scope,
      async submit(score, o = {}) {
        const name = o.name || (lastRoom && lastRoom.me && lastRoom.me.name) || loadName() || "Player";
        const body = { score, name, order: opts.order };
        let res;
        if (scope === "lobby") {
          if (!roomCode()) throw Object.assign(new Error("Join a lobby first"), { code: "no_room" });
          res = await call("POST", body, q("lobby"));
        } else {
          res = await call("POST", body);
          if (scope === "both" && roomCode()) res.lobby = await call("POST", body, q("lobby")).catch(() => null);
        }
        lbListeners.forEach((fn) => fn(board));
        return res;
      },
      // o.scope: welche Liste ("game" oder "lobby"); bei scope "both" ohne Angabe die dauerhafte
      async top(limit = 10, o = {}) {
        const s = o.scope || (scope === "lobby" ? "lobby" : "game");
        if (s === "lobby" && !roomCode()) return { board, order: opts.order || "desc", entries: [] };
        return call("GET", null, q(s, "limit=" + encodeURIComponent(limit)));
      },
    };
    // Im Dashboard "immer sichtbar" eingestellt: Anzeige erscheint von selbst, sobald das Spiel die Liste benutzt
    if (cfg.show === "always" && !opts.noPin && !pinned.has(board) && game) leaderboardBox(board, { ...opts, noPin: true });
    return lb;
  }
  async function leaderboardBox(board = "main", opts = {}) {
    if (!opts.container) await whenBody();
    const ui = uiFor("leaderboard", opts.ui);
    const variant = ["list", "podium", "compact"].includes(ui.variant) ? ui.variant : "list";
    const scope = ["game", "lobby", "both"].includes(opts.scope) ? opts.scope : (ui.scope || "game");
    const always = (opts.show || ui.show) === "always";
    // Schon dauerhaft sichtbar: nur neu laden statt ein zweites Fenster zu öffnen
    if (always && !opts.container && pinned.has(board)) { const p = pinned.get(board); p.refresh(); return p; }
    const corner = variant === "compact" || always;
    const { host, root } = mount("__mp_lb" + (always && !opts.container ? "_" + board : ""), 2147483603, ui, opts.container);
    const title = opts.title || document.title || "Best scores";
    const list = el("ol", { part: "leaderboard-list" }, el("li", { className: "empty" }, "Loading…"));
    const extra = el("div", {});
    let timer = null;
    const close = () => { host.remove(); clearInterval(timer); lbListeners.delete(onSubmit); if (pinned.get(board) === api) pinned.delete(board); };
    let tab = scope === "game" ? "game" : "lobby"; // bei "both" zuerst die eigene Lobby
    const tabs = scope === "both" ? el("div", { className: "tabs", role: "tablist", part: "leaderboard-tabs" }) : null;
    const drawTabs = () => tabs && tabs.replaceChildren(...[["lobby", "This lobby"], ["game", "All time"]].map(([k, label]) =>
      el("button", { type: "button", role: "tab", "aria-selected": String(tab === k), className: tab === k ? "on" : "",
        part: tab === k ? "leaderboard-tab active" : "leaderboard-tab", on: { click: () => { tab = k; drawTabs(); load(); } } }, label)));
    drawTabs();
    let box;
    if (corner) {
      box = el("div", { className: "box corner", role: "region", "aria-label": "Leaderboard", part: "leaderboard" },
        el("div", { className: "top" }, el("h2", { part: "leaderboard-title" }, title),
          always ? null : el("button", { type: "button", className: "ghost x", "aria-label": "Close", on: { click: close } }, "✕")),
        el("div", { className: "body" }, tabs, extra, list));
      root.append(box);
    } else {
      box = el("div", { className: "box", role: "dialog", "aria-label": "Leaderboard", part: "leaderboard" },
        el("div", { className: "top" }, el("div", { className: "eyebrow" }, "Leaderboard"), el("h2", { part: "leaderboard-title" }, title)),
        el("div", { className: "body" }, tabs, extra, list,
          el("div", { className: "sec" }, el("button", { type: "button", className: "primary wide", part: "button primary close", on: { click: close } }, "Close"))));
      root.append(el("div", { className: "ov card", on: { click: (e) => { if (e.target === e.currentTarget) close(); } } }, box));
    }
    box.style.pointerEvents = "auto";
    const fmt = opts.format || String;
    const limit = variant === "compact" ? Math.min(5, opts.limit || 5) : (opts.limit || (always ? 5 : 10));
    function render(d) {
      const me = (lastRoom && lastRoom.me && lastRoom.me.name) || opts.me || "";
      let rest = d.entries;
      extra.replaceChildren();
      if (variant === "podium" && d.entries.length) {
        const top3 = d.entries.slice(0, 3);
        rest = d.entries.slice(3);
        const col = (e, cls) => e ? el("div", { className: "col " + cls, part: "podium-place" }, el("span", { className: "nm" }, e.name), el("span", { className: "score" }, fmt(e.score)),
          el("div", { className: "step" }, String(e.rank))) : el("div", { className: "col " + cls });
        extra.replaceChildren(el("div", { className: "podium", part: "podium" }, col(top3[1], "s2"), col(top3[0], "s1"), col(top3[2], "s3")));
      }
      const empty = tab === "lobby" ? "No scores in this lobby yet." : "No scores yet. Be the first!";
      list.replaceChildren(...(d.entries.length ? rest.map(e => el("li", { className: e.name === me ? "me" : "", part: e.name === me ? "entry me" : "entry" },
        el("div", { className: "p" }, el("span", { className: "av", textContent: String(e.rank), part: "rank" }), el("span", { className: "n" }, e.name),
          el("span", { className: "score", part: "score" }, fmt(e.score))))) : [el("li", { className: "empty" }, empty)]));
      list.hidden = variant === "podium" && !rest.length && d.entries.length > 0;
    }
    async function load() {
      try {
        const sample = opts.entries && (tab === "lobby" && opts.lobbyEntries ? opts.lobbyEntries : opts.entries);
        render(sample ? { entries: sample } : await leaderboard(board, { ...opts, scope, noPin: true }).top(limit, { scope: tab }));
      } catch (err) { list.replaceChildren(el("li", { className: "empty" }, err.message)); }
    }
    const onSubmit = (b) => { if (!b || b === board) load(); }; // null = Lobby betreten
    const api = { element: host, close, refresh: load };
    if (!opts.entries) lbListeners.add(onSubmit);
    if (always && !opts.container) {
      pinned.set(board, api);
      timer = setInterval(() => { if (!document.hidden) load(); }, opts.refreshMs || 15000); // andere Spieler tragen auch ein
    }
    await load();
    return api;
  }

  // ---------- Vorschau für den Baustein-Konfigurator im Dashboard ----------
  // Zeigt eine Ansicht mit Beispieldaten in einem Element, ohne Server. ui = gespeicherte Einstellungen des Spiels.
  function sampleRoom(opts = {}) {
    const names = ["You", "Mia", "Noah", "Lea"];
    const peers = names.slice(1, opts.players || 3).map((n, i) => ({ peer: "p" + i, name: n, presence: null }));
    const noop = () => () => {};
    const msgs = [{ id: 1, from: "p0", name: "Mia", text: "ready when you are!" }, { id: 2, from: "me", name: "You", text: "let's go" }, { id: 3, from: "p1", name: "Noah", text: "gl hf" }];
    return {
      code: opts.code || "KXQPA", singleRoom: false, me: { id: "me", name: "You" }, host: "me", isHost: true,
      lobby: { maxPlayers: 8, locked: false, started: false }, status: "connected",
      peers: () => peers.slice(), onPeers: noop, onHost: noop, onLobby: noop, onStatus: noop,
      setName() {}, setLobby() {}, setHost() {}, kick() {}, mute() {}, inviteLink: () => location.href,
      chat: { messages: () => msgs.slice(), onMessage: noop, send() {} },
    };
  }
  function preview(container, block, ui, opts = {}) {
    container.querySelectorAll("#__mp_lobby, #__mp_chat, #__mp_lb").forEach((n) => n.remove());
    if (block === "lobby") lobby({ room: sampleRoom(opts), container, ui, title: opts.title || "Your game", minPlayers: 2, chat: false });
    else if (block === "chat") { const c = chatBox(sampleRoom(opts), { container, ui, open: true }); c && c.open(); }
    else if (block === "leaderboard") leaderboardBox("main", { container, ui, title: opts.title || "Your game", me: "You",
      lobbyEntries: [{ rank: 1, name: "You", score: 1975 }, { rank: 2, name: "Mia", score: 1210 }, { rank: 3, name: "Noah", score: 860 }], entries: [
      { rank: 1, name: "Mia", score: 2480 }, { rank: 2, name: "Noah", score: 2110 }, { rank: 3, name: "You", score: 1975 },
      { rank: 4, name: "Lea", score: 1620 }, { rank: 5, name: "Sam", score: 1340 }, { rank: 6, name: "Kai", score: 990 }] });
  }

  global.Multiplayer = { join, lobby, chatBox, leaderboard, leaderboardBox, preview, UI_DEFAULTS };
})(window);
