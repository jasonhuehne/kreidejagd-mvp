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
              if (first) { lastRoom = room; resolve(room); }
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
  // Fertige Oberfläche (optional): Lobby und Chat. Spiele müssen sie nicht nutzen, sparen sich damit aber
  // Raumcode, Einladen, Namen, Spielerliste, Host-Rechte, Moderation und Chat.
  //
  //   const room = await Multiplayer.lobby({ title: "Quiz Night", minPlayers: 2, maxPlayers: 8,
  //                                          onStart: (room) => startRound() });
  //   room.setLobby({ started: false })   // (Host) zurück in die Lobby, z. B. nach Spielende
  //   Multiplayer.chatBox(room)           // Chat-Fenster ohne Lobby
  // ======================================================================================
  const UI_CSS = `
    :host { all: initial; font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1c2420; }
    * { box-sizing: border-box; }
    .ov { position: fixed; inset: 0; background: rgba(20,26,23,.62); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px);
          display: flex; align-items: center; justify-content: center; padding: 16px; }
    .card { background: #f6f5f0; border-radius: 14px; width: min(400px, 100%); max-height: 100%; overflow: auto;
            border: 2px solid #1c2420; box-shadow: 6px 6px 0 #1c2420; }
    .top { background: #1c2420; color: #f6f5f0; padding: 14px 18px 16px; }
    .eyebrow { font: 700 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .14em; text-transform: uppercase; color: #a9dc76; }
    h2 { margin: 6px 0 0; font-size: 22px; font-weight: 800; letter-spacing: -.02em; line-height: 1.15; }
    .body { padding: 16px 18px 18px; }
    .label { font: 700 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .1em; text-transform: uppercase; color: #5f6a63; margin: 0 0 8px; }
    .invite { display: flex; gap: 10px; align-items: stretch; }
    .tiles { display: flex; gap: 4px; }
    .tile { width: 34px; height: 42px; display: grid; place-items: center; background: #fff; border: 2px solid #1c2420; border-radius: 6px;
            font: 800 22px/1 ui-monospace, SFMono-Regular, Menlo, monospace; box-shadow: 0 2px 0 #1c2420; }
    button { font: 700 13px/1 inherit; font-family: inherit; border: 2px solid #1c2420; border-radius: 8px; padding: 9px 12px; background: #fff; color: #1c2420;
             cursor: pointer; box-shadow: 0 2px 0 #1c2420; transition: transform .06s, box-shadow .06s; }
    button:active:not(:disabled) { transform: translateY(2px); box-shadow: none; }
    button.primary { background: #a9dc76; }
    button.wide { width: 100%; padding: 13px; font-size: 15px; }
    button.ghost { border: 0; box-shadow: none; background: none; padding: 4px 6px; color: #5f6a63; }
    button.ghost:hover { color: #1c2420; }
    button.chip { padding: 5px 8px; font-size: 12px; box-shadow: none; border-width: 1.5px; border-color: #cfcdc2; }
    button:disabled { opacity: .55; cursor: default; box-shadow: none; }
    .grow { flex: 1; }
    input { font: inherit; padding: 9px 10px; border: 2px solid #cfcdc2; border-radius: 8px; background: #fff; color: inherit; min-width: 0; }
    input:focus { outline: none; border-color: #1c2420; }
    .row { display: flex; gap: 8px; align-items: center; }
    .row > input { flex: 1; }
    .sec { margin-top: 18px; }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
    li { background: #fff; border: 1.5px solid #e2e1d8; border-radius: 10px; padding: 7px 8px; }
    li.me { border-color: #a9dc76; background: #f4faec; }
    .p { display: flex; align-items: center; gap: 9px; }
    .av { width: 26px; height: 26px; border-radius: 6px; flex: none; display: grid; place-items: center;
          font: 800 13px/1 ui-monospace, monospace; color: #1c2420; border: 1.5px solid #1c2420; }
    .n { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .n input { width: 100%; padding: 4px 6px; border-width: 1.5px; font-weight: 600; }
    .tag { font: 700 10px/1 ui-monospace, monospace; letter-spacing: .06em; text-transform: uppercase; padding: 4px 6px; border-radius: 5px; background: #efeee7; color: #3b463f; }
    .tag.host { background: #1c2420; color: #a9dc76; }
    .acts { display: flex; gap: 6px; margin: 8px 0 1px 35px; flex-wrap: wrap; }
    .empty { border-style: dashed; background: transparent; color: #8a938c; text-align: center; font-size: 13px; padding: 9px; }
    .wait { text-align: center; color: #5f6a63; padding: 10px; border: 2px dashed #cfcdc2; border-radius: 10px; font-weight: 600; }
    .dots::after { content: "…"; }
    .foot { display: flex; justify-content: space-between; align-items: center; margin-top: 10px; font-size: 12px; color: #5f6a63; }
    .msg { margin: 0; padding: 10px 12px; border-radius: 10px; background: #fbf3e2; border: 1.5px solid #e9d6a8; font-weight: 600; }
    .chat { position: fixed; left: 12px; bottom: 12px; width: min(300px, calc(100vw - 24px)); background: #f6f5f0;
            border-radius: 12px; border: 2px solid #1c2420; box-shadow: 3px 3px 0 #1c2420; overflow: hidden; }
    .chat .head { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; cursor: pointer; font-weight: 700; font-size: 13px; background: #1c2420; color: #f6f5f0; }
    .chat .body { display: none; padding: 8px 10px 10px; }
    .chat.open .body { display: block; }
    .lines { height: 180px; overflow-y: auto; font-size: 13px; margin-bottom: 8px; }
    .line { padding: 3px 0; word-wrap: break-word; }
    .line b { margin-right: 4px; }
    .line .sys { color: #9a6a12; }
    .line a { color: #8a938c; font-size: 11px; margin-left: 4px; text-decoration: none; }
    .badge { background: #a9dc76; color: #1c2420; border-radius: 99px; padding: 1px 7px; font-size: 11px; }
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
  // Farbe pro Spieler aus der ID: gleiche Person = gleiche Farbe auf allen Geräten
  const AV_COLORS = ["#a9dc76", "#f3d36b", "#8fc7e8", "#f2a6a0", "#c9b2ee", "#f6b878", "#9fdcc8", "#e8e3a0"];
  function avatar(p) {
    let h = 0; for (const ch of String(p.peer)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const a = el("span", { className: "av", textContent: (p.name || "?").trim().charAt(0).toUpperCase() || "?" });
    a.style.background = AV_COLORS[h % AV_COLORS.length];
    return a;
  }

  async function lobby(opts = {}) {
    await whenBody();
    const { host: overlay, root } = mount("__mp_lobby", 2147483601);
    const card = el("div", { className: "card", role: "dialog", "aria-modal": "true", "aria-label": "Lobby" });
    root.append(el("div", { className: "ov" }, card));
    const title = opts.title || document.title || "Game lobby";
    const head = () => el("div", { className: "top" }, el("div", { className: "eyebrow" }, "Lobby"), el("h2", {}, title));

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
            el("div", { className: "sec" }, el("button", { className: "primary wide", on: { click: () => { location.href = again ? location.href : newRoomUrl(); } } },
              again ? "Try again" : "Start a new room"))));
          return new Promise(() => {}); // bleibt hier; der Knopf lädt die Seite neu
        }
        overlay.remove();
        throw err; // keine Verbindung (z. B. Chat-Vorschau): Spiel entscheidet selbst, z. B. allein spielen
      }
    }
    const minPlayers = opts.minPlayers || 1;
    if (room.isHost && opts.maxPlayers) room.setLobby({ maxPlayers: opts.maxPlayers });
    const chat = opts.chat === false ? null : chatBox(room, { open: false });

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
        isHost ? el("span", { className: "tag host" }, "Host") : null,
        p.me && !editing ? el("button", { type: "button", className: "ghost", title: "Change your name", on: { click: () => { editing = true; render(); } } }, "Edit") : null,
        room.isHost && !p.me ? el("button", { type: "button", className: "ghost", "aria-label": "Player options", on: { click: () => { openActs = openActs === p.peer ? null : p.peer; render(); } } }, "•••") : null);
      const li = el("li", { className: p.me ? "me" : "" }, row);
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
      const linkBtn = el("button", { type: "button", className: "grow", on: { click: () => copy(room.inviteLink(), linkBtn, "Copy invite link") } }, "Copy invite link");
      const invite = room.singleRoom
        ? el("div", { className: "invite" }, linkBtn)
        : el("div", { className: "invite" }, el("div", { className: "tiles", "aria-label": "Room code " + room.code }, ...[...room.code].map(ch => el("span", { className: "tile" }, ch))), linkBtn);
      const list = el("ul", {}, ...players.map(playerRow));
      if (n < minPlayers) list.append(el("li", { className: "empty" }, `Waiting for ${minPlayers - n} more player${minPlayers - n > 1 ? "s" : ""}`));
      const action = room.isHost
        ? el("button", { type: "button", className: "primary wide", disabled: n < minPlayers, on: { click: () => room.setLobby({ started: true, locked: opts.lockOnStart !== false }) } }, "Start game")
        : el("div", { className: "wait" }, el("span", { className: "dots" }, "Waiting for the host to start"));
      const foot = el("div", { className: "foot" },
        room.isHost
          ? el("button", { type: "button", className: "ghost", title: "When locked, nobody new can join", on: { click: () => room.setLobby({ locked: !room.lobby.locked }) } },
              room.lobby.locked ? "🔒 Room locked · unlock" : "Lock room")
          : el("span", {}, room.lobby.locked ? "🔒 Room locked" : ""),
        room.singleRoom ? el("span", {}) : el("button", { type: "button", className: "ghost", on: { click: () => {
          const code = window.prompt ? window.prompt("Room code") : ""; if (code && code.trim()) location.href = newRoomUrl(code);
        } } }, "Join with a code"));
      card.replaceChildren(head(), el("div", { className: "body" },
        el("p", { className: "label" }, room.singleRoom ? "Invite friends" : "Room code"), invite,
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
  function leaderboard(board = "main", opts = {}) {
    const game = opts.game || global.MULTIPLAYER_GAME;
    const base = `${location.protocol}//${location.host}/g/${encodeURIComponent(game || "")}/_lb/${encodeURIComponent(board)}`;
    async function call(method, body, query = "") {
      if (!game) throw Object.assign(new Error("Leaderboards work only on the hosted game"), { code: "unavailable" });
      // text/plain: kein CORS-Vorab-Request nötig (Spiele laufen in der Sandbox)
      const r = await fetch(base + query, body ? { method, headers: { "content-type": "text/plain" }, body: JSON.stringify(body) } : { method });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(d.error || "Leaderboard error"), { code: r.status === 429 ? "too_fast" : r.status === 409 ? "too_many_boards" : "error" });
      return d;
    }
    return {
      board,
      submit(score, o = {}) {
        const name = o.name || (lastRoom && lastRoom.me && lastRoom.me.name) || loadName() || "Player";
        return call("POST", { score, name, order: opts.order });
      },
      top(limit = 10) { return call("GET", null, `?limit=${encodeURIComponent(limit)}`); },
    };
  }
  async function leaderboardBox(board = "main", opts = {}) {
    await whenBody();
    const { host, root } = mount("__mp_lb", 2147483603);
    const list = el("ul", {}, el("li", { className: "empty" }, "Loading…"));
    const card = el("div", { className: "card", role: "dialog", "aria-label": "Leaderboard" },
      el("div", { className: "top" }, el("div", { className: "eyebrow" }, "Leaderboard"), el("h2", {}, opts.title || document.title || "Best scores")),
      el("div", { className: "body" }, list,
        el("div", { className: "sec" }, el("button", { type: "button", className: "primary wide", on: { click: () => host.remove() } }, "Close"))));
    root.append(el("div", { className: "ov", on: { click: (e) => { if (e.target === e.currentTarget) host.remove(); } } }, card));
    try {
      const d = await leaderboard(board, opts).top(opts.limit || 10);
      const me = (lastRoom && lastRoom.me && lastRoom.me.name) || "";
      list.replaceChildren(...(d.entries.length ? d.entries.map(e => el("li", { className: e.name === me ? "me" : "" },
        el("div", { className: "p" }, el("span", { className: "av", textContent: String(e.rank) }), el("span", { className: "n" }, e.name),
          el("strong", {}, (opts.format || String)(e.score))))) : [el("li", { className: "empty" }, "No scores yet. Be the first!")]));
    } catch (err) { list.replaceChildren(el("li", { className: "empty" }, err.message)); }
    return { element: host, close() { host.remove(); } };
  }

  global.Multiplayer = { join, lobby, chatBox, leaderboard, leaderboardBox };
})(window);
