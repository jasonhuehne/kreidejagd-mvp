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
 *   room.status / room.onStatus((s, why) => …)     // "connected" | "reconnecting" | "closed"
 *   room.statusReason                              // beim Wiederverbinden: "server_restart" (Update) oder "network"
 *   room.leave()
 *   room.settings                                  // Spiel-Einstellungen aus dem Dashboard ("Game settings"), z. B.
 *     // { players: { min: 2, max: 6 }, join: "code", afterStart: "watch", chat: "lobby", fixed: ["players"] }
 *     // Zahlen wie Spielerzahl hier lesen statt fest einbauen: der Ersteller kann sie ohne neuen Upload ändern.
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
 * Party-Bausteine (Bildschirm + Handys, Timer, Geheimes, Abgaben):
 *   const room = await Multiplayer.join({ as: "screen" })  // Fernseher/Laptop: zählt nicht als Spieler, wird Host
 *   room.role / room.isScreen                      // "player" | "screen"
 *   room.players()                                 // nur Spieler (ohne Bildschirme), inkl. dir selbst (me: true)
 *   room.code / room.joinPage / room.joinUrl       // Code + Beitrittsseite fürs Handy
 *   room.qrUrl / room.qrSvg()                      // QR-Code zu joinUrl: als Bild-Adresse (<img src>) oder als <svg>-Text
 *   room.now()                                     // Serverzeit in ms, für alle gleich
 *   room.startTimer("answer", 30) / pauseTimer / resumeTimer / stopTimer
 *   room.timeLeft("answer")  // ms · room.onTimer((name) => …) wenn ein Timer abläuft
 *   room.setSecret(peerId, { role: "spy" })        // nur Host: nur dieser Spieler bekommt die Daten
 *   room.secret / room.onSecret(d => …)            // eigene geheime Daten
 *   room.submit("answer", "Paris")                 // Abgabe: Host sieht den Wert, andere nur DASS abgegeben wurde
 *   room.vote("best", peerId)                      // Stimme (= submit)
 *   room.submissions("answer")                     // { peerId: wert } (Host / nach reveal) bzw. { peerId: true }
 *   room.waitingFor("answer") / room.allSubmitted("answer")
 *   room.onSubmit((key, from, value) => …) / room.reveal("answer") / room.onReveal((key, all) => …)
 *   room.tally("best")                             // [{ choice, count, voters }] meiste Stimmen zuerst
 *   room.clearSubmissions("answer")                // nur Host; ohne Schlüssel: alle
 *   Multiplayer.keepAwake() / Multiplayer.vibrate(200)  // Handy als Controller: Bildschirm bleibt an, kurze Vibration
 *   Multiplayer.device                             // { touch, phone, ios, android, landscape, canFullscreen, canVibrate }
 *   Multiplayer.fullscreen() / fullscreen(false)   // Vollbild nach einem Tippen (nicht auf dem iPhone)
 *   Multiplayer.orientation("landscape")           // Handy falsch herum: Hinweis "Turn your phone"; im Vollbild festhalten
 *   Multiplayer.join({ as: "spectator" })          // Zuschauer: zählt nicht als Spieler, auch in volle/gestartete Räume
 *   room.isSpectator / room.spectators()
 *   peers()/players(): away: true                  // Verbindung kurz weg oder Tab/Handy im Hintergrund
 *   room.setTeam(peerId, "red") / room.joinTeam("red") / room.teamOf(id) / room.teams()   // { red: [ids], … }
 *   room.makeTeams(["red", "blue"])                // nur Host: Spieler gleichmäßig und zufällig verteilen
 *   room.teamNames()                               // ["red", "blue", "green"]: so viele Teams wie in den Game settings
 *   room.newSeed() / room.random("deck") / room.shuffle(array, "deck")  // gemeinsamer Zufall, überall gleich
 *   room.setTurnOrder(ids?) / room.turn / room.isMyTurn / room.nextTurn() / room.onTurn(id => …)
 *     // Game settings "Time per turn": Timer "turn" läuft automatisch, danach ist der Nächste dran (room.timeLeft("turn"))
 *     // Ohne Sekunden nimmt room.startTimer(name) die Rundenzeit aus den Game settings; makeTeams() deren Anzahl Teams
 *
 * Bestenliste (dauerhaft, pro Spiel, ohne Account; pro Name zählt der Bestwert):
 *   const lb = Multiplayer.leaderboard("main", { order: "desc" })   // "asc" z. B. für Zeiten
 *   await lb.submit(1234, { name: "Lea" })        // -> { rank, best, improved }
 *   lb.start()                                    // neue Runde: Spielzeit für "Punkte pro Sekunde" zählt ab jetzt
 *   lb.event("star")                               // Punkte-Regeln: Ereignis melden, der Server zählt die Punkte
 *   await lb.submit({ name: "Lea" })              // ... und trägt am Rundenende seinen Stand ein (lb.points = Zwischenstand)
 *   await lb.top(10)                               // -> { entries: [{ rank, name, score }] }
 *   Multiplayer.leaderboardBox("main")             // fertige Anzeige (Overlay)
 *
 * Multiplayer.join() lehnt mit err.code "full" | "locked" | "gone" ab, wenn man nicht in den Raum kommt.
 *
 * Reißt die Verbindung kurz ab (Handy-Bildschirm aus, WLAN-Wechsel), verbindet das SDK selbst neu und
 * behält die Spieler-ID; die anderen sehen solange den letzten Stand. onClose kommt erst, wenn es endgültig
 * nicht mehr klappt (nach etwa 2 Minuten) oder das Spiel offline genommen wurde.
 * Startet der Server neu (Update), kommt Schließ-Code 1012: Status "reconnecting" mit statusReason "server_restart",
 * das SDK verbindet neu, sobald der neue Server läuft, und der Host stellt Raumzustand und Lobby wieder her.
 *
 * Die Schnittstelle lehnt sich an die Room-API von Claude-Artifacts an
 * (presence / peers / onPeers), damit Spiele aus dem Chat fast unverändert laufen.
 */
(function (global) {
  "use strict";
  if (global.Multiplayer) return; // schon geladen (z. B. vom Hosting automatisch eingefügt)

  // Mehrspieler-Test (Testansicht /test/<spiel> der Plattform): jeder Rahmen bekommt Test-Raum, Marke und Namen im Link.
  // Alle join()-Aufrufe landen dann in diesem Test-Raum; Bestenlisten-Einträge werden im Test nicht gespeichert.
  const TEST = (() => {
    try { const u = new URL(location.href), t = u.searchParams.get("hjtest"); return t ? { token: t, room: (u.searchParams.get("room") || "").toUpperCase(), name: u.searchParams.get("hjname") || "" } : null; } catch { return null; }
  })();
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
  const FINAL_CODES = new Set([4000, 4001, 4002, 4003, 4004, 4008, 4009, 4010, 4011, 4012, 4014, 4503]);
  const CODE_NAMES = { 4000: "bad_room", 4001: "full", 4002: "locked", 4003: "origin", 4004: "gone", 4008: "idle", 4010: "kicked",
    4011: "game_full", 4012: "rooms_full", 4013: "server_full", 4014: "singleplayer", 4029: "too_many", 4503: "maintenance" };
  // Erklärungen für Ersteller in der Browser-Konsole: welche Grenze gegriffen hat und warum (Transparenz)
  const DEV_HINTS = {
    singleplayer: "This game was uploaded as singleplayer: no Multiplayer.join(), lobby, chat or shared state was found in its code, so it doesn't get a room. Singleplayer games may be bigger; multiplayer games get rooms. To add multiplayer, upload a version that calls Multiplayer.join() or Multiplayer.lobby() in its own files.",
    full: "The room has reached its player limit for this plan.",
    game_full: "All players allowed for this game at the same time are in (plan limit).",
    rooms_full: "All lobbies this game may have at the same time are in use. Try again in a moment.",
    server_full: "The server is at capacity. Try again shortly.",
    too_many: "Too many connections from this network at once.",
    too_fast: (m) => `Messages are being dropped: more than ${m.max} per second ${m.scope === "room" ? "in this room (all players together)" : "from this player"}. Send moves and state changes, not every frame.`,
    message_too_large: (m) => `A message was dropped: larger than ${m.max} bytes.`,
    presence_too_large: (m) => `Presence was dropped: larger than ${m.max} bytes.`,
    state_too_large: (m) => `The shared state change was rejected: state would be larger than ${m.max} bytes.`,
    not_used: (m) => `The ${m.block} block isn't enabled for this game, because its code doesn't call it. Upload a version that uses it.`,
    secret_too_large: (m) => `room.setSecret was rejected: more than ${m.max} bytes for one player.`,
    submit_too_large: (m) => `room.submit was rejected: a value may have at most ${m.max} bytes.`,
    too_many_keys: (m) => `room.submit was rejected: at most ${m.max} different submission keys per room. Call room.clearSubmissions(key) when a round is over.`,
    submit_closed: (m) => `room.submit("${m.key}") was rejected: this round was already revealed. The host calls room.clearSubmissions("${m.key}") to start a new one.`,
    not_player: "Screens can't submit or vote; only players can.",
    name_not_allowed: "That name was rejected by the word filter.",
    chat_off: "Chat is turned off for this game (Game settings on the game's edit page).",
    chat_lobby_only: "Chat is only open in the lobby for this game; it closes when the game starts (Game settings).",
    not_enough_players: (m) => `The game can't start yet: it needs at least ${m.min} players (Game settings).`,
    not_allowed: (m) => m.what === "pick teams" ? "Only the host can pick teams in this game (Game settings)." : m.what === "chat as a watcher" ? "Watchers can't chat in this game (Game settings)." : `The host isn't allowed to ${m.what} players in this game (Game settings).`,
    too_many_teams: (m) => `This game allows at most ${m.max} teams (Game settings). Use room.settings.teams.count.`,
    team_full: (m) => `That team is full: teams are kept even, at most ${m.max} players each (Game settings).`,
  };
  // Spiel-Einstellungen, die die Plattform vor dem Beitritt mitgibt (window.HOST_INFO.settings); im Raum kommen sie vom Server
  const hostSettings = () => ((global.HOST_INFO && global.HOST_INFO.settings) || null);
  const fixedPlayers = (s) => !!(s && s.players && (s.fixed || []).includes("players"));
  function devHint(code, m = {}) {
    const h = DEV_HINTS[code];
    if (h) console.warn(`[Multiplayer] ${code}: ${typeof h === "function" ? h(m) : h}`);
  }
  // So lange wird nach einem Abbruch versucht, wieder reinzukommen (länger, wenn das Spiel den Platz länger freihält)
  const retryForMs = () => Math.max(2 * 60 * 1000, ((hostSettings() || {}).reconnect || 0) * 1000);
  const QUEUE_MAX = 100;              // Nachrichten, die während eines Abbruchs gesendet werden, warten hier

  // Name merken, wo der Browser es erlaubt (in der Sandbox oft nicht)
  function loadName() { try { return sessionStorage.getItem("mp_name") || localStorage.getItem("mp_name") || ""; } catch { return ""; } }
  function saveName(n) { try { sessionStorage.setItem("mp_name", n); localStorage.setItem("mp_name", n); } catch { /* egal */ } }

  let lastRoom = null; // für Namen in der Bestenliste

  function join(opts = {}) {
    const url = new URL(location.href);
    let roomId = TEST ? TEST.room : opts.room || opts.code || url.searchParams.get("room");
    if (roomId) roomId = String(roomId).trim().toUpperCase(); // Codes gelten ohne Groß-/Kleinschreibung
    // Ohne Raum im Link landen alle in der Standard-Lobby des Spiels ("MAIN"). Eine weitere Lobby mit eigenem Code
    // gibt es nur auf Wunsch (join({ newRoom: true })), begrenzt durch die Anzahl Lobbys pro Spiel (Plan).
    const asScreen = opts.as === "screen", asRole = opts.as === "screen" || opts.as === "spectator" ? opts.as : null;
    // Ein Bildschirm macht ohne Code im Link seinen eigenen Raum auf (wie beim Fernseher-Partyspiel)
    if (!roomId && (opts.newRoom || asScreen)) {
      roomId = randomRoomId();
      url.searchParams.set("room", roomId);
      try { history.replaceState(null, "", url); } catch { /* manche Sandboxen erlauben das nicht */ }
    }
    if (!roomId) roomId = DEFAULT_ROOM;
    const server = opts.server || global.MULTIPLAYER_SERVER || defaultServer();
    const game = opts.game || global.MULTIPLAYER_GAME; // vom Hosting gesetzt: Räume gehören zu diesem Spiel
    let myName = opts.name || (TEST && TEST.name) || loadName();
    const accessKey = opts.key || global.MULTIPLAYER_KEY; // private Spiele: geheimer Schlüssel aus dem Link (vom Hosting gesetzt)
    const baseUrl = `${server}?room=${encodeURIComponent(roomId)}${game ? `&game=${encodeURIComponent(game)}` : ""}${accessKey ? `&key=${encodeURIComponent(accessKey)}` : ""}${asRole ? `&as=${asRole}` : ""}${TEST ? `&test=${encodeURIComponent(TEST.token)}` : ""}`;

    return new Promise((resolve, reject) => {
      const peers = new Map();            // peerId -> { peer, presence }
      const peerListeners = [];           // [onChange, onClose]
      const msgListeners = new Map();     // type -> Set(fn)
      const statusListeners = new Set();  // fn(status)
      const stateListeners = new Set(), hostListeners = new Set(), lobbyListeners = new Set();
      let state = {}, host = null, lobby = { maxPlayers: 16, locked: false, started: false };
      let chatLog = [], muted = new Set(), singleRoom = false;
      let settings = hostSettings();
      let role = asRole || "player", joinCode = null, clockOffset = 0, bestRtt = Infinity, secret = null;
      const subs = new Map();             // key -> { revealed, d: { peerId: wert }, hidden: Set(peerId) } (hidden = abgegeben, Wert verdeckt)
      const turnListeners = new Set(); let lastTurn;
      const secretListeners = new Set(), submitListeners = new Set(), revealListeners = new Set(), timerListeners = new Set();
      const timerFired = new Map(), timerTimeouts = new Map(); // name -> Ende, für das onTimer schon kam / lokaler Wecker
      const chatListeners = new Set(), errorListeners = new Set();
      let namePrev = null;
      let ws = null;
      let me = null, myKey = null;
      let status = "connecting";          // connecting | connected | reconnecting | closed
      let closed = false;                 // bewusst verlassen oder endgültig getrennt
      let retryTimer = null, attempt = 0, offlineSince = 0, statusReason = null;
      const queue = [];                   // gesendet während eines Abbruchs

      function setStatus(s, why = null) {
        if (s === status && why === statusReason) return;
        status = s; statusReason = s === "reconnecting" ? why : null;
        for (const fn of statusListeners) try { fn(s, statusReason); } catch (e) { console.error(e); }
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
        return [...peers.values()].map(p => ({ peer: p.peer, name: p.name, presence: p.presence, role: p.role || "player",
          ...(teamOf(p.peer) ? { team: teamOf(p.peer) } : {}), ...(p.away ? { away: true } : {}), ...(muted.has(p.peer) ? { muted: true } : {}) }));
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
        armTimers();
        checkTurn();
      }
      // ----- Timer: liegen im Raumzustand unter "$timer:<name>" ({ ends } in Serverzeit oder { left, paused }) -----
      const TIMER = "$timer:";
      const serverNow = () => Date.now() + clockOffset;
      function timerLeft(name) {
        const t = state[TIMER + name];
        if (!t || typeof t !== "object") return 0;
        if (t.paused) return Math.max(0, t.left || 0);
        return Math.max(0, (t.ends || 0) - serverNow());
      }
      // Jeder Spieler stellt sich einen eigenen Wecker; onTimer kommt pro Timer-Lauf genau einmal
      function armTimers() {
        for (const [, h] of timerTimeouts) clearTimeout(h);
        timerTimeouts.clear();
        for (const [k, t] of Object.entries(state)) {
          if (!k.startsWith(TIMER) || !t || t.paused || !t.ends) continue;
          const name = k.slice(TIMER.length);
          if (timerFired.get(name) === t.ends) continue;
          timerTimeouts.set(name, setTimeout(function ring() {
            const cur = state[TIMER + name];
            if (!cur || cur.paused || cur.ends !== t.ends) return;
            const left = cur.ends - serverNow();
            if (left > 5) { timerTimeouts.set(name, setTimeout(ring, left)); return; } // Uhr wurde nachjustiert
            timerFired.set(name, t.ends);
            emit(timerListeners, name);
            if (name === "turn" && turnTime() && host === (me && me.id) && state[TURN]) room.nextTurn();
          }, Math.max(0, t.ends - serverNow())));
        }
      }
      // Game settings "Time per turn": der Host startet bei jedem Zugwechsel den Timer "turn"; läuft er ab, geht es weiter
      const turnTime = () => (settings && settings.turnTime > 0 ? settings.turnTime : 0);
      function checkTurn() {
        const t = currentTurn();
        if (t === lastTurn) return;
        lastTurn = t;
        if (t && turnTime() && host === (me && me.id)) room.startTimer("turn", turnTime());
        if (t) emit(turnListeners, t);
      }
      // ----- Abgaben -----
      function subOf(key) { let s = subs.get(key); if (!s) { s = { revealed: false, d: {}, hidden: new Set() }; subs.set(key, s); } return s; }
      const subFrom = (v) => ({ revealed: !!v.revealed, d: { ...(v.d || {}) }, hidden: new Set(v.hidden || []) });
      const hasSub = (s, id) => !!s && (Object.prototype.hasOwnProperty.call(s.d, id) || s.hidden.has(id));
      // ----- Teams ("$team:<peerId>" im Raumzustand, ein Schlüssel pro Spieler: keine Überschneidungen) -----
      const TEAM = "$team:", TEAM_NAMES = ["red", "blue", "green", "yellow", "purple", "orange", "pink", "teal"];
      const teamOf = (id) => state[TEAM + id] || null;
      // ----- Gemeinsamer Zufall: gleicher Name + gleicher Seed = gleiche Zahlen auf allen Geräten -----
      const seedOf = (label) => `${state.$seed || roomId}:${label || ""}`;
      // ----- Zugreihenfolge ("$turn": { order, i }) -----
      const TURN = "$turn";
      const present = (id) => (me && id === me.id) || peers.has(id);
      function currentTurn() { const t = state[TURN]; return t && Array.isArray(t.order) && t.order.length ? t.order[t.i % t.order.length] : null; }
      const playerIds = () => [...(me && role === "player" ? [me.id] : []), ...[...peers.values()].filter(p => (p.role || "player") === "player").map(p => p.peer)];
      function setHost(id) { if (id !== host) { host = id; emit(hostListeners, host); } }
      function rawSend(obj) {
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
        else if (!closed && me && queue.length < QUEUE_MAX) queue.push(obj);
      }

      const room = {
        get id() { return roomId; },
        get code() { return joinCode || roomId; },
        get singleRoom() { return singleRoom; }, // Spiel hat nur einen Raum: kein Code nötig, der Link reicht
        get me() { return me; },
        // "connected", "reconnecting" (Verbindung kurz weg, wird automatisch wiederhergestellt) oder "closed"
        get status() { return status; },
        get statusReason() { return statusReason; }, // "server_restart" | "network" | null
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
        get role() { return role; },
        get isScreen() { return role === "screen"; },
        get isSpectator() { return role === "spectator"; },
        get settings() { return settings; },
        players() {
          const mine = me && role === "player" ? [{ peer: me.id, name: me.name, presence: lastPresence === undefined ? null : lastPresence, role, me: true, ...(teamOf(me.id) ? { team: teamOf(me.id) } : {}) }] : [];
          return [...mine, ...list().filter(p => p.role === "player")];
        },
        spectators() {
          const mine = me && role === "spectator" ? [{ peer: me.id, name: me.name, role, me: true }] : [];
          return [...mine, ...list().filter(p => p.role === "spectator")];
        },
        // Teams
        setTeam(peerId, team) { room.setState({ [TEAM + peerId]: team == null || team === "" ? null : String(team).slice(0, 32) }); },
        joinTeam(team) { if (me) room.setTeam(me.id, team); },
        teamOf(peerId) { return teamOf(peerId || (me && me.id)); },
        teams() {
          const out = {};
          for (const id of playerIds()) { const t = teamOf(id); if (t) (out[t] || (out[t] = [])).push(id); }
          return out;
        },
        // Teamnamen passend zur Anzahl aus den Game settings (sonst zwei): eigene Namen zuerst, dann Standardnamen.
        // Spiele bauen ihre Team-Knöpfe hieraus, dann gilt eine geänderte Anzahl ohne neuen Upload.
        teamNames(own = []) {
          const n = Math.max(2, (settings && settings.teams && settings.teams.count) || own.length || 2);
          const out = own.map(String).slice(0, n);
          for (const t of TEAM_NAMES) { if (out.length >= n) break; if (!out.includes(t)) out.push(t); }
          return out;
        },
        // Ohne Namen: so viele Teams wie in den Game settings (room.settings.teams.count), sonst zwei. Mit Namen: hat der
        // Ersteller die Anzahl festgelegt, höchstens so viele (sonst lehnt der Server mit too_many_teams ab).
        makeTeams(names) {
          const fixedCount = settings && settings.teams && (settings.fixed || []).includes("teamCount") ? settings.teams.count : 0;
          names = !Array.isArray(names) || !names.length ? room.teamNames() : fixedCount ? names.slice(0, fixedCount) : names;
          const ids = room.shuffle(playerIds(), "teams:" + Date.now()), changes = {};
          for (const k of Object.keys(state)) if (k.startsWith(TEAM)) changes[k] = null;
          ids.forEach((id, i) => { changes[TEAM + id] = String(names[i % names.length]); });
          room.setState(changes);
        },
        // Gemeinsamer Zufall
        newSeed() { room.setState({ $seed: Math.random().toString(36).slice(2, 10) }); },
        random(label) { return seededRandom(seedOf(label)); },
        shuffle(arr, label) { return shuffleWith(arr, seededRandom(seedOf(label))); },
        // Zugreihenfolge
        setTurnOrder(ids) { const order = (ids || room.shuffle(playerIds(), "turns:" + Date.now())).map(String); room.setState({ [TURN]: { order, i: 0 } }); },
        get turn() { return currentTurn(); },
        get isMyTurn() { return !!me && currentTurn() === me.id; },
        // Weiter zum nächsten, der noch im Raum ist (und nicht abwesend, wenn skipAway). Nur Host oder wer gerade dran ist.
        nextTurn(o = {}) {
          const t = state[TURN];
          if (!t || !Array.isArray(t.order) || !t.order.length || !me) return;
          if (!room.isHost && currentTurn() !== me.id) return;
          const away = (id) => o.skipAway !== false && peers.has(id) && peers.get(id).away;
          for (let step = 1; step <= t.order.length; step++) {
            const i = (t.i + step) % t.order.length, id = t.order[i];
            if (present(id) && !away(id)) { room.setState({ [TURN]: { order: t.order, i } }); return id; }
          }
        },
        onTurn(fn) { turnListeners.add(fn); return () => turnListeners.delete(fn); },
        // Beitritt am Handy: Beitrittsseite der Plattform + Code, oder direkt per Link/QR-Code
        get joinPage() { return `${(global.HOST_INFO && global.HOST_INFO.app) || location.origin}/join`; },
        get joinUrl() { return `${room.joinPage}/${room.code}`; },
        get qrUrl() { return `${room.joinUrl}.svg`; },
        qrSvg() { return global.QR ? global.QR.svg(room.joinUrl, { title: "QR code to join" }) : ""; }, // QR-Code als <svg>-Text
        now() { return serverNow(); },
        // Ohne Sekunden: Rundenzeit aus den Game settings. Hat der Ersteller sie festgelegt, gilt sie für den Timer "round" immer.
        startTimer(name, seconds) {
          const rt = settings && settings.roundTime > 0 ? settings.roundTime : 0;
          if (rt && (seconds == null || (name === "round" && (settings.fixed || []).includes("roundTime")))) seconds = rt;
          if (seconds == null) seconds = 60; // keine Rundenzeit eingestellt (oder Vorschau): eine Minute statt sofort abgelaufen
          const ms = Math.max(0, Number(seconds) || 0) * 1000; room.setState({ [TIMER + name]: { ends: Math.round(serverNow() + ms), duration: ms } }); },
        pauseTimer(name) { const t = state[TIMER + name]; if (t && !t.paused) room.setState({ [TIMER + name]: { paused: true, left: timerLeft(name), duration: t.duration } }); },
        resumeTimer(name) { const t = state[TIMER + name]; if (t && t.paused) room.setState({ [TIMER + name]: { ends: Math.round(serverNow() + (t.left || 0)), duration: t.duration } }); },
        stopTimer(name) { room.setState({ [TIMER + name]: null }); },
        timeLeft(name) { return timerLeft(name); },
        timer(name) { const t = state[TIMER + name]; return t ? { left: timerLeft(name), duration: t.duration || 0, paused: !!t.paused, running: !t.paused && timerLeft(name) > 0 } : null; },
        onTimer(fn) { timerListeners.add(fn); return () => timerListeners.delete(fn); },
        setSecret(peerId, data) { rawSend({ t: "secret", peer: peerId, d: data ?? null }); },
        get secret() { return secret; },
        onSecret(fn) { secretListeners.add(fn); return () => secretListeners.delete(fn); },
        submit(key, value) { rawSend({ t: "submit", key: String(key), d: value ?? null }); },
        vote(key, choice) { room.submit(key, choice); },
        submissions(key) { const s = subs.get(key); if (!s) return {}; const out = { ...s.d }; for (const id of s.hidden) out[id] = true; return out; },
        submitted(key, peerId) { return hasSub(subs.get(key), peerId || (me && me.id)); },
        isRevealed(key) { const s = subs.get(key); return !!s && s.revealed; },
        waitingFor(key) { const s = subs.get(key); return playerIds().filter(id => !hasSub(s, id)); },
        allSubmitted(key) { return playerIds().length > 0 && room.waitingFor(key).length === 0; },
        onSubmit(fn) { submitListeners.add(fn); return () => submitListeners.delete(fn); },
        reveal(key) { rawSend({ t: "reveal", key: String(key) }); },
        onReveal(fn) { revealListeners.add(fn); return () => revealListeners.delete(fn); },
        clearSubmissions(key) { rawSend({ t: "clear", ...(key !== undefined ? { key: String(key) } : {}) }); },
        tally(key) {
          const s = subs.get(key), out = new Map();
          if (!s) return [];
          for (const [voter, v] of Object.entries(s.d)) {
            const k = typeof v === "object" ? JSON.stringify(v) : String(v);
            const e = out.get(k) || { choice: v, count: 0, voters: [] };
            e.count++; e.voters.push(voter); out.set(k, e);
          }
          return [...out.values()].sort((a, b) => b.count - a.count);
        },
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
        // Fehler vom Server, z. B. { code: "name_not_allowed" } oder "state_too_large"
        onError(fn) { errorListeners.add(fn); return () => errorListeners.delete(fn); },
        setLobby(opts) { rawSend({ t: "lobby", d: { ...(opts || {}) } }); },
        kick(peerId, o = {}) { rawSend({ t: "kick", peer: peerId, ban: !!o.ban }); },
        mute(peerId, on = true) { rawSend({ t: "mute", peer: peerId, muted: !!on }); },
        isMuted(peerId) { return muted.has(peerId || (me && me.id)); },
        // ---- Namen ----
        setName(name) {
          name = String(name || "").trim().slice(0, 24);
          if (!name) return;
          namePrev = { mine: myName, shown: me && me.name }; // falls der Server den Namen ablehnt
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
              const before = { state, lobby }; // Stand vor dem Abbruch
              if (!m.resumed) me = { id: m.id, name: m.name }; // neuer Platz (z. B. zu lange weg): neue ID
              else me.name = m.name;
              applyRate(m.rate, (m.peers || []).length + 1);
              myKey = m.key;
              if (m.role) role = m.role; // z. B. Zuschauer, wenn das Spiel schon läuft (Einstellung "watch")
              if (m.settings) settings = m.settings;
              joinCode = m.code || null;
              if (typeof m.now === "number") { clockOffset = m.now - Date.now(); bestRtt = Infinity; syncClock(sock); }
              secret = m.secret === undefined ? null : m.secret;
              subs.clear();
              for (const [k, v] of Object.entries(m.subs || {})) subs.set(k, subFrom(v));
              singleRoom = !!m.singleRoom;
              if (m.room) roomId = m.room; // der Server kann einen anderen Raum zuweisen (z. B. ein Raum pro Spiel)
              attempt = 0; offlineSince = 0;
              peers.clear();
              for (const p of m.peers) peers.set(p.peer, { peer: p.peer, name: p.name, presence: p.presence, role: p.role || "player", away: !!p.away });
              chatLog = Array.isArray(m.chat) ? m.chat.slice() : [];
              muted = new Set(m.muted || []);
              // Server-Stand gewinnt (auch nach einem Abbruch)
              state = Object.freeze({ ...(m.state || {}) });
              if (m.lobby) lobby = Object.freeze({ ...m.lobby });
              host = m.host || null;
              setStatus("connected");
              if (first) {
                lastRoom = room; resolve(room); lbListeners.forEach((fn) => fn(null));
                // Game settings: Chat nachgerüstet (Spiel hat keinen im Code) -> fertiges Chatfenster, sobald das Spiel im Raum ist
                if (room.settings && room.settings.addChat && room.settings.chat !== "off") setTimeout(() => { if (!document.getElementById("__mp_chat")) whenBody().then(() => chatBox(room)); }, 0);
              }
              else {
                // eigenen Stand wieder verteilen und Liegengebliebenes nachsenden
                if (lastPresence !== undefined) { lastSentJson = ""; pendingPresence = lastPresence; flushPresence(); }
                while (queue.length) sock.send(JSON.stringify(queue.shift()));
                // Server wurde neu gestartet (z. B. Update): der Raum ist leer und frisch, das Spiel lief aber schon.
                // Wer zuerst zurück ist, stellt Zustand und Lobby wieder her, damit nicht mitten im Spiel die Lobby aufgeht.
                // Kurz offen lassen, damit die anderen (mit neuer ID) wieder hineinkommen, dann wieder sperren.
                const fresh = !m.resumed && !(m.peers || []).length && !Object.keys(m.state || {}).length;
                if (fresh && before.lobby && before.lobby.started && !(m.lobby && m.lobby.started)) {
                  if (Object.keys(before.state || {}).length) { sock.send(JSON.stringify({ t: "state", d: before.state })); state = before.state; }
                  sock.send(JSON.stringify({ t: "lobby", d: { started: true, locked: false, maxPlayers: before.lobby.maxPlayers } }));
                  lobby = Object.freeze({ ...lobby, started: true, locked: false });
                  if (before.lobby.locked) setTimeout(() => { if (host === me.id && lobby.started) rawSend({ t: "lobby", d: { locked: true } }); }, 30000);
                }
              }
              emitPeers();
              emit(stateListeners, state, null, null);
              emit(hostListeners, host);
              emit(lobbyListeners, lobby);
              emit(secretListeners, secret);
              armTimers();
              checkTurn();
              if (global.document && document.hidden) sock.send('{"t":"away","d":true}');
              break;
            }
            case "time":
              // Uhr nachstellen: die Antwort mit der kürzesten Laufzeit ist am genauesten
              if (typeof m.c === "number" && typeof m.now === "number") {
                const rtt = Date.now() - m.c;
                if (rtt >= 0 && rtt < bestRtt) { bestRtt = rtt; clockOffset = m.now + rtt / 2 - Date.now(); armTimers(); }
              }
              break;
            case "secret":
              secret = m.d === undefined ? null : m.d;
              emit(secretListeners, secret);
              break;
            case "submit": {
              const s = subOf(m.key);
              delete s.d[m.from]; s.hidden.delete(m.from);
              if (m.hidden) s.hidden.add(m.from); else if (m.d !== null && m.d !== undefined) s.d[m.from] = m.d;
              emit(submitListeners, m.key, m.from, m.hidden || m.d === null ? undefined : m.d);
              break;
            }
            case "subs": // als neuer Host: alle verdeckten Abgaben
              for (const [k, v] of Object.entries(m.d || {})) subs.set(k, subFrom(v));
              break;
            case "reveal": {
              const s = subOf(m.key);
              s.revealed = true; s.d = { ...(m.d || {}) }; s.hidden.clear();
              emit(revealListeners, m.key, { ...s.d });
              break;
            }
            case "clear":
              if (m.key === undefined) subs.clear(); else subs.delete(m.key);
              break;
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
              if (DEV_HINTS[m.code]) devHint(m.code, m); else console.warn("[Multiplayer]", m.code, m.max ? `(max ${m.max} bytes)` : "");
              if (m.state) { state = Object.freeze({ ...m.state }); emit(stateListeners, state, null, null); }
              if (m.code === "muted" || m.code === "chat_too_fast" || m.code === "name_not_allowed")
                emit(chatListeners, { system: true, code: m.code, text: { muted: "The host muted you.", chat_too_fast: "Slow down a little.",
                  name_not_allowed: "That name isn't allowed. Please pick another one." }[m.code] });
              if (m.code === "name_not_allowed" && namePrev) {
                myName = namePrev.mine; if (me && namePrev.shown) me.name = namePrev.shown; saveName(myName || ""); namePrev = null; emitPeers();
              }
              emit(errorListeners, { code: m.code, max: m.max });
              break;
            case "join":
              peers.set(m.peer, { peer: m.peer, name: m.name, presence: null, role: m.role || "player" });
              applyRate();
              emitPeers();
              break;
            case "leave":
              peers.delete(m.peer);
              applyRate();
              emitPeers();
              // Host räumt das Team des Gegangenen auf (spart Platz im Raumzustand)
              if (host === (me && me.id) && state[TEAM + m.peer] !== undefined) rawSend({ t: "state", d: { [TEAM + m.peer]: null } });
              break;
            case "away": {
              const p = peers.get(m.peer);
              if (p) { p.away = !!m.away; emitPeers(); }
              break;
            }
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
            devHint(code);
            const text = { full: "Room is full", locked: "Game already started", gone: "Game not found", kicked: "Removed from this room",
              game_full: "This game is full right now", rooms_full: "No free room in this game right now", server_full: "Server is busy, try again in a minute",
              singleplayer: "Multiplayer is off for this game (uploaded as singleplayer)" }[code];
            reject(Object.assign(new Error(text || ev.reason || "Verbindung zum Server fehlgeschlagen"), { code }));
            return;
          }
          if (closed) { emitClose("left"); return; }
          if (FINAL_CODES.has(ev.code)) { closed = true; queue.length = 0; setStatus("closed"); emitClose(ev.code === 4010 ? "kicked" : ev.code === 4008 ? "idle" : "disconnected"); return; }
          // Unerwarteter Abbruch: automatisch neu verbinden, die anderen sehen uns solange weiter
          if (!offlineSince) offlineSince = Date.now();
          if (Date.now() - offlineSince > retryForMs()) { closed = true; queue.length = 0; setStatus("closed"); emitClose("disconnected"); return; }
          // 1012 = Server startet neu (Update): kurz warten, bis der neue Server läuft, statt sofort anzuklopfen
          const restart = ev.code === 1012;
          // Folgeversuche scheitern, solange der Server neu startet: der Grund bleibt "server_restart"
          setStatus("reconnecting", restart ? "server_restart" : (status === "reconnecting" && statusReason) || "network");
          if (restart && attempt < 2) attempt = 2;
          scheduleRetry();
        };
      }

      // Serverzeit: drei kurze Messungen nach dem Verbinden, die schnellste zählt
      function syncClock(sock) {
        [0, 400, 1200].forEach((d) => setTimeout(() => { if (ws === sock && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ t: "time", c: Date.now() })); }, d));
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
      global.document && global.document.addEventListener("visibilitychange", () => {
        if (!document.hidden) retryNow();
        // Abwesend-Status: Tab im Hintergrund oder Handy gesperrt (nur wenn verbunden, wird nicht nachgeholt)
        if (ws && ws.readyState === WebSocket.OPEN && me && !closed) try { ws.send(JSON.stringify({ t: "away", d: document.hidden })); } catch { /* egal */ }
      });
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
  // und nutzt nur die Daten-Funktionen oben. Die Ansichten übernehmen Schrift und Farben des Spiels; Schalter fürs
  // Verhalten (Code oder nur Link, neue Lobby, Chat, Bestenliste) kommen aus dem Dashboard (window.HOST_INFO.ui).
  // Feinschliff per CSS des Spiels ist über ::part() möglich, z. B. #__mp_lobby::part(start):hover { … }.
  //
  //   const room = await Multiplayer.lobby({ title: "Quiz Night", minPlayers: 2, onStart: (room) => startRound() });
  //   Multiplayer.chatBox(room);
  //   Multiplayer.leaderboardBox("main");
  // ======================================================================================
  // Einstellungen pro Baustein. Kein Design: das Aussehen übernehmen die Ansichten vom Spiel (Schrift, Farben, Ecken).
  // Auf der Edit-Seite ("Game settings") gibt es nur Regeln, kein Design. Reihenfolge: Standard < Code (opts) < Dashboard.
  const UI_DEFAULTS = {
    lobby: { invite: "code", newLobby: true, lockOnStart: true, chat: true }, // invite: code | link
    chat: { open: false },
    leaderboard: { scope: "game", show: "manual" },                          // game | lobby | both · manual | always
  };
  const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  function uiFor(block, override, code = {}) {
    const saved = override || ((global.HOST_INFO && global.HOST_INFO.ui) || {});
    const out = { ...UI_DEFAULTS[block] };
    for (const k of Object.keys(out)) {
      if (code[k] !== undefined) out[k] = code[k];
      if (saved[block] && saved[block][k] !== undefined) out[k] = saved[block][k];
    }
    return out;
  }

  // Look des Spiels lesen: Schrift und Farben der Seite, Akzent aus CSS-Variablen oder den Knöpfen des Spiels
  const transparent = (c) => !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
  function toRgb(c) {
    const m = String(c).match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
    if (m) return [+m[1], +m[2], +m[3]];
    const h = String(c).match(/^#([0-9a-f]{6})$/i);
    return h ? [0, 2, 4].map(i => parseInt(h[1].slice(i, i + 2), 16)) : null;
  }
  const light = (c) => { const v = toRgb(c); return !v || (0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2]) > 150; };
  function gameTheme() {
    const html = getComputedStyle(document.documentElement), body = document.body ? getComputedStyle(document.body) : html;
    const bg = [body.backgroundColor, html.backgroundColor].find(c => !transparent(c)) || "#ffffff";
    const ink = body.color || (light(bg) ? "#1c2420" : "#f4f4f4");
    let accent = ["--accent", "--primary", "--color-primary", "--brand", "--accent-color", "--main-color"]
      .map(v => html.getPropertyValue(v).trim() || body.getPropertyValue(v).trim()).find(Boolean);
    let radius = 8;
    const btn = [...document.querySelectorAll("button, .btn, [role=button]")].find(b => !b.closest("[id^=__mp_], #__hostbar"));
    if (btn) {
      const b = getComputedStyle(btn);
      if (!accent && !transparent(b.backgroundColor) && b.backgroundColor !== bg) accent = b.backgroundColor;
      radius = Math.min(24, parseFloat(b.borderTopLeftRadius) || 0);
    }
    accent = accent || ink;
    return { font: body.fontFamily || "system-ui, sans-serif", bg, ink, accent, onAccent: light(accent) ? "#141414" : "#ffffff", radius };
  }

  const UI_CSS = `
    :host { all: initial; font: 14px/1.45 var(--mp-font); color: var(--mp-ink); }
    * { box-sizing: border-box; font-family: inherit; }
    :host(.inline) .ov, :host(.inline) .chat, :host(.inline) .corner { position: absolute; }
    .ov { position: fixed; inset: 0; display: flex; background: color-mix(in srgb, #000 45%, transparent); align-items: safe center; justify-content: center; overflow: auto;
          padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); }
    .box { background: var(--mp-bg); color: var(--mp-ink); border: 1px solid color-mix(in srgb, var(--mp-ink) 18%, transparent); border-radius: var(--mp-radius);
           overflow: auto; pointer-events: auto; box-shadow: 0 12px 40px rgba(0,0,0,.28); }
    .ov .box { width: min(400px, 100%); max-height: 100%; }
    .top { padding: 16px 18px 4px; }
    .eyebrow { font-size: 11px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; opacity: .6; }
    h2 { margin: 4px 0 0; font-size: 20px; font-weight: 700; line-height: 1.2; }
    .body { padding: 12px 18px 18px; }
    .label { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; margin: 0 0 8px; opacity: .6; }
    .invite { display: flex; gap: 10px; align-items: stretch; }
    .tiles { display: flex; gap: 4px; }
    .tile { width: 32px; height: 40px; display: grid; place-items: center; background: color-mix(in srgb, var(--mp-ink) 6%, var(--mp-bg));
            border: 1px solid color-mix(in srgb, var(--mp-ink) 30%, transparent); border-radius: calc(var(--mp-radius) / 2); font: 800 21px/1 ${MONO}; }
    button { font: 600 13px/1 inherit; font-family: inherit; border: 1px solid color-mix(in srgb, var(--mp-ink) 30%, transparent); border-radius: var(--mp-radius);
             padding: 9px 12px; background: transparent; color: var(--mp-ink); cursor: pointer; transition: transform .06s, filter .12s, background .12s; }
    button:hover:not(:disabled) { background: color-mix(in srgb, var(--mp-ink) 7%, transparent); }
    button:active:not(:disabled) { transform: translateY(1px); }
    button:focus-visible { outline: 2px solid var(--mp-accent); outline-offset: 2px; }
    button.primary { background: var(--mp-accent); color: var(--mp-on-accent); border-color: var(--mp-accent); }
    button.primary:hover:not(:disabled) { background: var(--mp-accent); filter: brightness(1.08); }
    button.wide { width: 100%; padding: 13px; font-size: 15px; }
    button.ghost { border: 0; background: none; padding: 4px 6px; opacity: .7; }
    button.ghost:hover { opacity: 1; background: none; }
    button.chip { padding: 5px 8px; font-size: 12px; }
    button:disabled { opacity: .5; cursor: default; }
    .grow { flex: 1; }
    .qr { width: min(200px, 70%); margin: 12px auto 0; background: #fff; padding: 4px; border-radius: calc(var(--mp-radius) / 2); }
    .qr svg { display: block; width: 100%; height: auto; }
    input { font: inherit; padding: 9px 10px; border: 1px solid color-mix(in srgb, var(--mp-ink) 25%, transparent); border-radius: var(--mp-radius);
            background: color-mix(in srgb, var(--mp-ink) 4%, var(--mp-bg)); color: var(--mp-ink); min-width: 0; }
    input:focus { outline: none; border-color: var(--mp-accent); }
    .row { display: flex; gap: 8px; align-items: center; }
    .row > input { flex: 1; }
    .sec { margin-top: 16px; }
    ul, ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
    li { background: color-mix(in srgb, var(--mp-ink) 4%, var(--mp-bg)); border: 1px solid color-mix(in srgb, var(--mp-ink) 10%, transparent);
         border-radius: var(--mp-radius); padding: 7px 8px; }
    li.me { border-color: var(--mp-accent); }
    .p { display: flex; align-items: center; gap: 9px; }
    .av { width: 26px; height: 26px; border-radius: calc(var(--mp-radius) / 2); flex: none; display: grid; place-items: center; font-weight: 800; font-size: 13px; color: #1c2420; }
    .n { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .n input { width: 100%; padding: 4px 6px; font-weight: 600; }
    .tag { font-size: 10px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; padding: 4px 6px; border-radius: 5px;
           background: color-mix(in srgb, var(--mp-ink) 8%, transparent); }
    .tag.host { background: var(--mp-accent); color: var(--mp-on-accent); }
    .acts { display: flex; gap: 6px; margin: 8px 0 1px 35px; flex-wrap: wrap; }
    .empty { border-style: dashed; background: transparent; text-align: center; font-size: 13px; padding: 9px; opacity: .7; }
    .wait { text-align: center; padding: 10px; border: 1px dashed color-mix(in srgb, var(--mp-ink) 30%, transparent); border-radius: var(--mp-radius); font-weight: 600; }
    .dots::after { content: "…"; }
    .foot { display: flex; justify-content: space-between; align-items: center; margin-top: 10px; font-size: 12px; }
    .msg { margin: 0; padding: 10px 12px; border-radius: var(--mp-radius); background: color-mix(in srgb, #e9b949 18%, var(--mp-bg)); border: 1px solid #e9b949; font-weight: 600; }
    /* Bestenliste */
    .score { font: 700 14px/1 ${MONO}; }
    .av.rank { color: var(--mp-ink); background: color-mix(in srgb, var(--mp-ink) 10%, transparent); }
    .corner { position: fixed; top: max(12px, env(safe-area-inset-top)); right: max(12px, env(safe-area-inset-right)); width: min(260px, calc(100vw - 24px)); }
    .corner .top { cursor: pointer; }
    .corner.folded .body { display: none; }
    .corner.folded .top { padding-bottom: 10px; }
    .corner .top { padding: 10px 12px 0; display: flex; justify-content: space-between; align-items: center; }
    .corner h2 { font-size: 15px; margin: 0; }
    .corner .body { padding: 10px; }
    .corner li { padding: 5px 7px; }
    .tabs { display: flex; gap: 4px; margin-bottom: 10px; }
    .tabs button { flex: 1; padding: 6px 8px; font-size: 13px; }
    .tabs button.on { background: var(--mp-accent); color: var(--mp-on-accent); border-color: var(--mp-accent); }
    /* Chat */
    .chat { position: fixed; bottom: calc(max(12px, env(safe-area-inset-bottom)) + var(--mp-kb, 0px)); left: max(12px, env(safe-area-inset-left)); width: min(300px, calc(100vw - 24px)); background: var(--mp-bg); color: var(--mp-ink); border-radius: var(--mp-radius);
            border: 1px solid color-mix(in srgb, var(--mp-ink) 18%, transparent); box-shadow: 0 8px 24px rgba(0,0,0,.22); overflow: hidden; }
    /* Handy: offener Chat über der Hostjam-Plakette (unten rechts); bei offener Tastatur direkt darüber (--mp-kb, siehe chatBox) */
    @media (max-width: 640px) { .chat.open { bottom: calc(max(12px, env(safe-area-inset-bottom)) + 52px + var(--mp-kb, 0px)); } .chat.open.kb { bottom: calc(8px + var(--mp-kb, 0px)); } }
    @media (max-height: 500px) { .lines { height: 110px; } }   /* Handy quer: Chat nimmt nicht den halben Bildschirm */
    .chat .head { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; cursor: pointer; font-weight: 700; font-size: 13px;
                  border-bottom: 1px solid color-mix(in srgb, var(--mp-ink) 10%, transparent); }
    .chat:not(.open) { width: auto; min-width: 140px; }   /* zugeklappt nur ein kleiner Knopf, verdeckt weniger vom Spiel */
    .chat:not(.open) .head { gap: 12px; }
    .chat .cbody { display: none; padding: 8px 10px 10px; }
    .chat.open .cbody { display: block; }
    .lines { height: 180px; overflow-y: auto; font-size: 13px; margin-bottom: 8px; display: flex; flex-direction: column; gap: 3px; }
    .line { word-wrap: break-word; }
    .line b { margin-right: 4px; }
    .line .sys { opacity: .7; font-style: italic; }
    .line a { opacity: .6; font-size: 11px; margin-left: 4px; text-decoration: none; color: inherit; }
    /* Touch (Handy, Tablet): Felder mit 16 px (sonst zoomt das iPhone beim Antippen hinein) und Tippflächen ab ~44 px */
    @media (pointer: coarse) {
      input { font-size: 16px; }
      button { min-height: 44px; }
      button.chip { min-height: 40px; padding: 8px 12px; font-size: 13px; }
      button.ghost { min-height: 40px; min-width: 40px; padding: 8px 10px; }
      .chat .head { padding: 12px 14px; font-size: 14px; }
      .tabs button { min-height: 40px; }
    }
    @media (max-width: 380px) { .invite { flex-wrap: wrap; } .invite .grow { flex-basis: 50%; } }
    .ov.turn { background: var(--mp-bg); color: var(--mp-ink); text-align: center; }
    .turnbox { display: grid; gap: 14px; justify-items: center; }
    .turnicon { font-size: 44px; animation: mp-turn 1.6s ease-in-out infinite; }
    .turntext { font-size: 18px; font-weight: 700; }
    @keyframes mp-turn { 0%, 30% { transform: rotate(0); } 60%, 100% { transform: rotate(90deg); } }
    @media (prefers-reduced-motion: reduce) { .turnicon { animation: none; } }
    .badge { background: var(--mp-accent); color: var(--mp-on-accent); border-radius: 99px; padding: 1px 7px; font-size: 11px; }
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
  // container: in ein Element statt über die ganze Seite.
  function mount(id, z, container) {
    let host = (container || document).querySelector ? (container || document).querySelector("#" + id) : null;
    if (host) host.remove();
    host = el("div", { id });
    const t = gameTheme();
    host.style.cssText = (container ? "position:absolute;inset:0;pointer-events:none;" : `position:fixed;z-index:${z};inset:auto;`) +
      `--mp-accent:${t.accent};--mp-on-accent:${t.onAccent};--mp-bg:${t.bg};--mp-ink:${t.ink};--mp-radius:${t.radius}px;--mp-font:${t.font}`;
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
    if (room.settings && room.settings.chat === "off") return null; // Game settings: kein Chat
    const ui = uiFor("chat", opts.ui, opts);
    let open = !!ui.open, unread = 0;
    const { host, root } = mount("__mp_chat", 2147483602, opts.container); // über der Lobby, damit man dort schon schreiben kann
    const lines = el("div", { className: "lines", role: "log", "aria-live": "polite", part: "chat-lines" });
    const count = el("span", { className: "badge", hidden: true });
    const input = el("input", { placeholder: "Say something…", maxLength: 300, "aria-label": "Chat message", part: "chat-input" });
    const box = el("div", { className: "chat" + (open ? " open" : ""), part: "chat" },
      el("div", { className: "head", part: "chat-head", on: { click: () => { open = !open; box.classList.toggle("open", open); if (open) { unread = 0; count.hidden = true; input.focus(); } } } },
        el("span", {}, "Chat ", count), el("span", {}, "▾")),
      el("div", { className: "cbody" }, lines,
        el("form", { className: "row", on: { submit: (e) => { e.preventDefault(); room.chat.send(input.value); input.value = ""; } } },
          input, el("button", { type: "submit", className: "primary", part: "chat-send" }, "Send"))));
    box.style.pointerEvents = "auto";
    root.append(box);
    // Handy-Tastatur: das Chatfeld rückt über die Tastatur statt darunter zu verschwinden (visualViewport = sichtbarer Teil)
    const vv = global.visualViewport;
    const onVv = () => {
      const kb = opts.container || !vv ? 0 : Math.max(0, Math.round(global.innerHeight - vv.height - vv.offsetTop));
      host.style.setProperty("--mp-kb", kb > 60 ? kb + "px" : "0px");
      box.classList.toggle("kb", kb > 60);
    };
    if (vv) { vv.addEventListener("resize", onVv); vv.addEventListener("scroll", onVv); }
    const report = (global.HOST_INFO || {}).report;
    function line(m) {
      if (m.system) return el("div", { className: "line" }, el("span", { className: "sys" }, m.text));
      const mine = room.me && m.from === room.me.id;
      const d = el("div", { className: "line" + (mine ? " mine" : ""), part: mine ? "chat-message mine" : "chat-message" }, el("b", {}, (m.name || "?") + ":"), m.text);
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
    // Game settings "nur in der Lobby": Chat verschwindet, sobald das Spiel startet, und kommt in der nächsten Lobby wieder
    const lobbyOnly = () => { if (room.settings && room.settings.chat === "lobby") host.style.display = room.lobby && room.lobby.started ? "none" : ""; };
    const offLobby = room.onLobby ? room.onLobby(lobbyOnly) : null; lobbyOnly();
    return { element: host, open() { if (!open) box.querySelector(".head").click(); }, remove() { off(); if (typeof offLobby === "function") offLobby(); if (vv) { vv.removeEventListener("resize", onVv); vv.removeEventListener("scroll", onVv); } host.remove(); } };
  }

  // ---------- Lobby ----------
  // Farbe pro Spieler aus der ID: gleiche Person = gleiche Farbe auf allen Geräten
  const AV_COLORS = ["#56a758", "#f3d36b", "#8fc7e8", "#f2a6a0", "#c9b2ee", "#f6b878", "#9fdcc8", "#e8e3a0"];
  function avatar(p) {
    let h = 0; for (const ch of String(p.peer)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const a = el("span", { className: "av", textContent: (p.name || "?").trim().charAt(0).toUpperCase() || "?", part: "avatar" });
    a.style.background = AV_COLORS[h % AV_COLORS.length];
    return a;
  }

  async function lobby(opts = {}) {
    if (!opts.container) await whenBody();
    const ui = uiFor("lobby", opts.ui, opts);
    const { host: overlay, root } = mount("__mp_lobby", 2147483601, opts.container);
    const card = el("div", { className: "box", role: "dialog", "aria-label": "Lobby", part: "lobby" });
    root.append(el("div", { className: "ov" }, card));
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
        // singleplayer: keine Meldung im Spiel, das Spiel läuft allein weiter (Hinweis für Ersteller steht in der Konsole)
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
    // Spielerzahl: im Dashboard festgelegt gewinnt, sonst der Code
    const st = room.settings, fixed = fixedPlayers(st);
    const minPlayers = fixed ? st.players.min : opts.minPlayers || 1;
    if (room.isHost && opts.maxPlayers && !fixed) room.setLobby({ maxPlayers: opts.maxPlayers });
    const chat = ui.chat === false || (st && st.chat === "off") ? null : chatBox(room, { ui: opts.ui, container: opts.container });

    let resolveStart, firstStart = true, openActs = null, editing = false, hint = "", showQr = false;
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
        p.away ? el("span", { className: "tag", part: "away-tag" }, "away") : null,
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
      // Bildschirme und Zuschauer sind keine Spieler und stehen nicht in der Liste
      const players = [...(room.isScreen || room.isSpectator ? [] : [{ peer: room.me.id, name: room.me.name, me: true }]), ...room.peers().filter(p => !p.role || p.role === "player")];
      const watching = room.spectators ? room.spectators().length : 0;
      const n = players.length, max = room.lobby.maxPlayers;
      const linkBtn = el("button", { type: "button", className: "grow", part: "button invite", on: { click: () => copy(room.inviteLink(), linkBtn, "Copy invite link") } }, "Copy invite link");
      const linkOnly = room.singleRoom || room.code === "MAIN" || ui.invite === "link"; // Dashboard: nur Link statt Code
      // QR-Code zum Scannen mit dem Handy (qr.js liefert die Plattform mit)
      const qrBtn = window.QR ? el("button", { type: "button", part: "button qr", title: "Show a QR code to join from a phone", "aria-pressed": String(showQr), on: { click: () => { showQr = !showQr; render(); } } }, "QR") : null;
      let qrBox = null;
      if (qrBtn && showQr) { qrBox = el("div", { className: "qr", part: "qr", role: "img", "aria-label": "QR code to join" }); try { qrBox.innerHTML = window.QR.svg(room.inviteLink()); } catch { qrBox = null; } }
      const invite = linkOnly
        ? el("div", { className: "invite" }, linkBtn, qrBtn)
        : el("div", { className: "invite" }, el("div", { className: "tiles", "aria-label": "Room code " + room.code, part: "code" }, ...[...room.code].map(ch => el("span", { className: "tile" }, ch))), linkBtn, qrBtn);
      const list = el("ul", { part: "players" }, ...players.map(playerRow));
      if (n < minPlayers) list.append(el("li", { className: "empty" }, `Waiting for ${minPlayers - n} more player${minPlayers - n > 1 ? "s" : ""}`));
      const action = room.isSpectator && !room.isHost
        ? el("div", { className: "wait", part: "waiting" }, el("span", { className: "dots" }, "You're watching. Waiting for the host to start"))
        : room.isHost
        ? el("button", { type: "button", className: "primary wide", part: "button primary start", disabled: n < minPlayers, on: { click: () => room.setLobby({ started: true, locked: ui.lockOnStart !== false }) } }, "Start game")
        : el("div", { className: "wait", part: "waiting" }, el("span", { className: "dots" }, "Waiting for the host to start"));
      const foot = el("div", { className: "foot" },
        room.isHost
          ? el("button", { type: "button", className: "ghost", title: "When locked, nobody new can join", on: { click: () => room.setLobby({ locked: !room.lobby.locked }) } },
              room.lobby.locked ? "🔒 Room locked · unlock" : "Lock room")
          : el("span", {}, room.lobby.locked ? "🔒 Room locked" : ""),
        room.singleRoom || ui.newLobby === false ? el("span", {}) : el("span", {},
          el("button", { type: "button", className: "ghost", part: "button new-lobby", on: { click: () => { location.href = newRoomUrl(); } } }, "New lobby"),
          ui.invite === "link" || room.isScreen ? null : el("button", { type: "button", className: "ghost", part: "button join-code", on: { click: () => {
            const code = window.prompt ? window.prompt("Room code") : ""; if (code && code.trim()) location.href = newRoomUrl(code);
          } } }, "Join with a code")));
      // Auf dem Bildschirm: Beitritt am Handy über die Beitrittsseite der Plattform, mit Code und QR-Code
      const screenInvite = room.isScreen && el("div", { className: "invite", part: "screen-join" },
        window.QR ? el("div", { className: "qr", part: "qr", role: "img", "aria-label": "QR code to join", style: "width:120px;margin:0;flex:none", innerHTML: room.qrSvg() }) : null,
        el("div", { style: "min-width:0" },
          el("p", { style: "margin:0 0 10px;line-height:1.4" }, "Open ", el("b", {}, room.joinPage.replace(/^https?:\/\//, "")), " and type the code, or scan the QR code."),
          el("div", { className: "tiles", "aria-label": "Room code " + room.code, part: "code" }, ...[...room.code].map(ch => el("span", { className: "tile" }, ch)))));
      card.replaceChildren(head(), el("div", { className: "body" },
        screenInvite ? el("div", {}, el("p", { className: "label" }, "Join with your phone"), screenInvite)
          : el("div", {}, el("p", { className: "label" }, linkOnly ? "Invite friends" : "Room code"), invite, qrBox),
        el("div", { className: "sec" }, el("p", { className: "label" }, `Players · ${n}${max < 99 ? " / " + max : ""}${watching ? ` · ${watching} watching` : ""}`), list,
          hint ? el("p", { className: "msg", role: "alert", part: "notice", style: "margin-top:8px" }, hint) : null),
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
    room.onError && room.onError((e) => { if (e.code === "name_not_allowed") { hint = "That name isn't allowed. Please pick another one."; render(); setTimeout(() => { hint = ""; render(); }, 5000); } });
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
  const lbRun = { p: null }; // Spiel-Token der Bestenliste (Startzeit der Runde)
  // Punkte-Regeln: Ereignisse sammeln und gebündelt senden; der Server zählt die Punkte (lib/scoring.js)
  const lbEv = { queue: {}, n: 0, timer: null, sending: Promise.resolve(), points: 0, listeners: new Set() };
  function leaderboard(board = "main", opts = {}) {
    const game = opts.game || global.MULTIPLAYER_GAME;
    const cfg = uiFor("leaderboard", null, opts);
    const scope = ["game", "lobby", "both"].includes(cfg.scope) ? cfg.scope : "game";
    const accessKey = opts.key || global.MULTIPLAYER_KEY;
    const base = `${location.protocol}//${location.host}/g/${encodeURIComponent(game || "")}${accessKey ? "/~" + encodeURIComponent(accessKey) : ""}/_lb/${encodeURIComponent(board)}`;
    const roomCode = () => opts.room || (lastRoom && lastRoom.code) || null;
    async function call(method, body, query = "") {
      if (!game) throw Object.assign(new Error("Leaderboards work only on the hosted game"), { code: "unavailable" });
      if (TEST && method === "POST") return { test: true, saved: false }; // Testlauf: echte Bestenliste bleibt sauber
      // text/plain: kein CORS-Vorab-Request nötig (Spiele laufen in der Sandbox)
      const r = await fetch(base + query, body ? { method, headers: { "content-type": "text/plain" }, body: JSON.stringify(body) } : { method });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(d.error || "Leaderboard error"), { status: r.status, code: r.status === 429 ? "too_fast" : r.status === 409 ? "too_many_boards" : r.status === 404 ? "closed" : r.status === 403 ? "rejected" : "error" });
      return d;
    }
    const q = (s, extra = "") => {
      if (s !== "lobby") return extra ? "?" + extra : "";
      return "?room=" + encodeURIComponent(roomCode()) + (extra ? "&" + extra : "");
    };
    // Spiel-Token vom Server (Startzeit der Runde): ohne Token nimmt der Server keine Punkte an
    const evUrl = `${location.protocol}//${location.host}/g/${encodeURIComponent(game || "")}${accessKey ? "/~" + encodeURIComponent(accessKey) : ""}/_lbev`;
    const runUrl = `${location.protocol}//${location.host}/g/${encodeURIComponent(game || "")}${accessKey ? "/~" + encodeURIComponent(accessKey) : ""}/_lbrun`;
    // Ein Token für die ganze Seite (alle Listen): leaderboard() darf bei jedem Eintrag neu aufgerufen werden, die Uhr läuft weiter
    const newRun = () => {
      if (!game || TEST) return (lbRun.p = Promise.resolve(null));
      return (lbRun.p = fetch(runUrl, { method: "POST" }).then((r) => r.ok ? r.json() : {}).then((d) => d.run || null).catch(() => null));
    };
    if (!lbRun.p) { if (global.MULTIPLAYER_RUN && !opts.game) lbRun.p = Promise.resolve(global.MULTIPLAYER_RUN); else newRun(); }
    const lb = {
      board, scope,
      // Neue Runde: die Spielzeit für die Prüfung "Punkte pro Sekunde" zählt ab jetzt
      // Neue Runde: offene Ereignisse gehen noch an die alte Runde, danach zählt der Server ab 0
      async start() { await lb.flush().catch(() => {}); newRun(); lbEv.points = 0; lbEv.listeners.forEach((fn) => fn(0)); },
      // Ereignis melden (Punkte-Regeln in Game settings): der Server rechnet die Punkte, nicht das Spiel
      event(name, count = 1) {
        if (!game || TEST) return;
        const n = Math.max(1, Math.floor(Number(count) || 1));
        lbEv.queue[String(name)] = (lbEv.queue[String(name)] || 0) + n; lbEv.n += n;
        if (lbEv.n >= 500) lb.flush().catch(() => {});
        else if (!lbEv.timer) lbEv.timer = setTimeout(() => lb.flush().catch(() => {}), 1000);
      },
      // Gesammelte Ereignisse jetzt senden; liefert { score } (Stand, den der Server gezählt hat)
      flush() {
        clearTimeout(lbEv.timer); lbEv.timer = null;
        const events = lbEv.queue; lbEv.queue = {}; lbEv.n = 0;
        if (!Object.keys(events).length || !game || TEST) return lbEv.sending.then(() => ({ score: lbEv.points }));
        lbEv.sending = lbEv.sending.catch(() => {}).then(async () => {
          const r = await fetch(evUrl, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ run: await lbRun.p, events }) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw Object.assign(new Error(d.error || "Leaderboard error"), { status: r.status, code: r.status === 429 ? "too_fast" : "rejected" });
          lbEv.points = d.score; lbEv.listeners.forEach((fn) => fn(d.score));
          return d;
        });
        return lbEv.sending;
      },
      // Letzter vom Server gezählter Stand der Runde
      get points() { return lbEv.points; },
      onPoints(fn) { lbEv.listeners.add(fn); return () => lbEv.listeners.delete(fn); },
      async submit(score, o = {}) {
        if (score && typeof score === "object") { o = score; score = null; } // lb.submit({ name }) bei Punkte-Regeln
        if (score === undefined) score = null;
        await lb.flush().catch(() => {});
        const name = o.name || (lastRoom && lastRoom.me && lastRoom.me.name) || loadName() || "Player";
        if (scope === "lobby" && !roomCode()) throw Object.assign(new Error("Join a lobby first"), { code: "no_room" });
        const send = async (retry) => {
          const body = { score, name, order: opts.order, run: (await lbRun.p) || (await newRun()) };
          try {
            if (scope === "lobby") return await call("POST", body, q("lobby"));
            const r = await call("POST", body);
            if (scope === "both" && roomCode()) r.lobby = await call("POST", body, q("lobby")).catch(() => null);
            return r;
          } catch (e) {
            // Token abgelaufen oder schon benutzt (z. B. Seite sehr lange offen): einmal mit neuem Token
            if (e.status === 403 && /game session|already sent|running game/.test(e.message)) { await newRun(); if (retry) return send(false); }
            throw e;
          }
        };
        const res = await send(true);
        if (res && res.next) { lbRun.p = Promise.resolve(res.next); delete res.next; }
        if (res && res.counted) { lbEv.points = 0; lbEv.listeners.forEach((fn) => fn(0)); } // nächste Runde zählt ab 0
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
    const ui = uiFor("leaderboard", opts.ui, opts);
    const scope = ["game", "lobby", "both"].includes(ui.scope) ? ui.scope : "game";
    const always = ui.show === "always";
    // Schon dauerhaft sichtbar: nur neu laden statt ein zweites Fenster zu öffnen
    if (always && !opts.container && pinned.has(board)) { const p = pinned.get(board); p.refresh(); return p; }
    const corner = always;
    const { host, root } = mount("__mp_lb" + (always && !opts.container ? "_" + board : ""), 2147483603, opts.container);
    const title = opts.title || document.title || "Best scores";
    const list = el("ol", { part: "leaderboard-list" }, el("li", { className: "empty" }, "Loading…"));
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
      // Kopf antippen klappt die Liste ein und aus; auf Handys (schmal oder quer) startet sie eingeklappt, damit sie nicht das Spiel verdeckt
      const small = global.matchMedia && global.matchMedia("(max-width: 640px), (max-height: 500px)").matches;
      const fold = el("button", { type: "button", className: "ghost", "aria-label": "Show or hide the leaderboard", "aria-expanded": String(!small),
        on: { click: (e) => { e.stopPropagation(); const f = box.classList.toggle("folded"); fold.setAttribute("aria-expanded", String(!f)); fold.textContent = f ? "▸" : "▾"; } } }, small ? "▸" : "▾");
      box = el("div", { className: "box corner" + (small ? " folded" : ""), role: "region", "aria-label": "Leaderboard", part: "leaderboard" },
        el("div", { className: "top", on: { click: (e) => { if (!e.target.closest("button")) fold.click(); } } },
          el("h2", { part: "leaderboard-title" }, title),
          el("span", {}, fold, always ? null : el("button", { type: "button", className: "ghost x", "aria-label": "Close", on: { click: close } }, "✕"))),
        el("div", { className: "body" }, tabs, list));
      root.append(box);
    } else {
      box = el("div", { className: "box", role: "dialog", "aria-label": "Leaderboard", part: "leaderboard" },
        el("div", { className: "top" }, el("div", { className: "eyebrow" }, "Leaderboard"), el("h2", { part: "leaderboard-title" }, title)),
        el("div", { className: "body" }, tabs, list,
          el("div", { className: "sec" }, el("button", { type: "button", className: "primary wide", part: "button primary close", on: { click: close } }, "Close"))));
      root.append(el("div", { className: "ov", on: { click: (e) => { if (e.target === e.currentTarget) close(); } } }, box));
    }
    box.style.pointerEvents = "auto";
    const fmt = opts.format || String;
    const limit = opts.limit || (always ? 5 : 10);
    function render(d) {
      const me = (lastRoom && lastRoom.me && lastRoom.me.name) || opts.me || "";
      const rest = d.entries;
      const empty = tab === "lobby" ? "No scores in this lobby yet." : "No scores yet. Be the first!";
      list.replaceChildren(...(d.entries.length ? rest.map(e => el("li", { className: e.name === me ? "me" : "", part: e.name === me ? "entry me" : "entry" },
        el("div", { className: "p" }, el("span", { className: "av rank", textContent: String(e.rank), part: "rank" }), el("span", { className: "n" }, e.name),
          el("span", { className: "score", part: "score" }, fmt(e.score))))) : [el("li", { className: "empty" }, empty)]));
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

  // ---------- Gemeinsamer Zufall ----------
  // Aus einem Text wird eine Zahlenfolge (xmur3 + mulberry32): gleicher Text = gleiche Folge auf jedem Gerät.
  function seededRandom(seed) {
    let h = 1779033703 ^ String(seed).length;
    for (const ch of String(seed)) { h = Math.imul(h ^ ch.charCodeAt(0), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = h >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffleWith(arr, rnd) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  // ---------- Handy als Controller ----------
  // Bildschirm bleibt an (Wake Lock), solange die Seite sichtbar ist. Gibt eine Funktion zum Beenden zurück; false, wenn der Browser es nicht kann.
  async function keepAwake() {
    if (!global.navigator || !navigator.wakeLock) return false;
    let lock = null, on = true;
    const get = async () => { try { if (on && document.visibilityState === "visible") lock = await navigator.wakeLock.request("screen"); } catch { /* nicht erlaubt */ } };
    const vis = () => { if (document.visibilityState === "visible" && (!lock || lock.released)) get(); };
    document.addEventListener("visibilitychange", vis);
    await get();
    return () => { on = false; document.removeEventListener("visibilitychange", vis); if (lock) lock.release().catch(() => {}); };
  }
  // Kurze Vibration (z. B. "du bist dran"). iPhones können das im Browser nicht: dann passiert nichts.
  function vibrate(pattern = 80) { try { return !!(global.navigator && navigator.vibrate && navigator.vibrate(pattern)); } catch { return false; } }

  // ---------- Handyspiele ----------
  // Multiplayer.device: was das Gerät kann, z. B. Touch-Knöpfe nur auf Touch-Geräten zeigen
  const mq = (q) => !!(global.matchMedia && global.matchMedia(q).matches);
  const device = {
    get touch() { return mq("(pointer: coarse)") || (global.navigator && navigator.maxTouchPoints > 0) || false; },
    get phone() { return this.touch && Math.min(screen.width, screen.height) < 600; },
    get ios() { const n = global.navigator || {}; return /iPhone|iPad|iPod/.test(n.userAgent || "") || (n.platform === "MacIntel" && n.maxTouchPoints > 1); },
    get android() { return /Android/.test((global.navigator || {}).userAgent || ""); },
    get landscape() { return global.innerWidth > global.innerHeight; },
    get canFullscreen() { return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled); },
    get canVibrate() { return !!(global.navigator && navigator.vibrate) && !this.ios; },
  };
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  let wantedOrientation = null;
  const lockOrientation = () => { if (wantedOrientation && fsElement() && screen.orientation && screen.orientation.lock) screen.orientation.lock(wantedOrientation).catch(() => {}); };
  // Vollbild (Android, Tablets, Desktop; iPhone-Safari kann es nicht): nur nach einem Tippen/Klick aufrufen.
  // fullscreen() = an, fullscreen(false) = aus. Liefert true, wenn das Spiel danach im Vollbild ist.
  async function fullscreen(on = true, elem = document.documentElement) {
    try {
      if (on && !fsElement()) {
        if (elem.requestFullscreen) await elem.requestFullscreen({ navigationUI: "hide" });
        else if (elem.webkitRequestFullscreen) elem.webkitRequestFullscreen();
        else return false;
        lockOrientation();
      } else if (!on && fsElement()) {
        if (document.exitFullscreen) await document.exitFullscreen(); else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      }
    } catch { return false; }
    return !!fsElement() === !!on;
  }
  // Ausrichtung, für die das Spiel gebaut ist ("landscape" | "portrait"; null = aus). Auf Handys erscheint
  // "Turn your phone", solange es falsch herum gehalten wird; im Vollbild wird die Ausrichtung festgehalten, wo der Browser es kann.
  let turnHint = null;
  function orientation(want) {
    wantedOrientation = want === "landscape" || want === "portrait" ? want : null;
    const check = () => {
      if (!wantedOrientation || !document.body) { if (turnHint) turnHint.host.style.display = "none"; return; }
      const wrong = device.touch && (wantedOrientation === "landscape") !== device.landscape;
      if (wrong && !turnHint) {
        turnHint = mount("__mp_turn", 2147483646);
        turnHint.root.append(el("div", { className: "ov turn", role: "alert", part: "turn-hint" },
          el("div", { className: "turnbox" }, el("div", { className: "turnicon", "aria-hidden": "true" }, "📱↻"), el("div", { className: "turntext" }))));
        turnHint.host.style.pointerEvents = "auto";
      }
      if (turnHint) {
        turnHint.root.querySelector(".turntext").textContent = wantedOrientation === "landscape" ? "Turn your phone sideways to play" : "Turn your phone upright to play";
        turnHint.host.style.display = wrong ? "" : "none";
      }
    };
    if (!orientation.bound) {
      orientation.bound = true;
      global.addEventListener("resize", check);
      global.addEventListener("orientationchange", check);
      document.addEventListener("fullscreenchange", lockOrientation);
    }
    if (document.body) check(); else document.addEventListener("DOMContentLoaded", check, { once: true });
    if (wantedOrientation) lockOrientation(); else if (screen.orientation && screen.orientation.unlock) try { screen.orientation.unlock(); } catch { /* egal */ }
    return () => orientation(null);
  }

  global.Multiplayer = { join, lobby, chatBox, leaderboard, leaderboardBox, keepAwake, vibrate, device, fullscreen, orientation, random: seededRandom, shuffle: (arr, seed) => shuffleWith(arr, seededRandom(seed)), UI_DEFAULTS, testRun: !!TEST };
})(window);
