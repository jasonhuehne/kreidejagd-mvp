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

  function randomRoomId() {
    const abc = "abcdefghjkmnpqrstuvwxyz23456789";
    let s = "";
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    for (const b of bytes) s += abc[b % abc.length];
    return s;
  }

  function defaultServer() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws`;
  }

  // Nach diesen Schließ-Codes nicht neu verbinden (siehe lib/relay.js): falsche ID, Raum voll,
  // fremde Seite, Spiel weg/gesperrt, von neuer Verbindung ersetzt, Wartung (Notschalter)
  const FINAL_CODES = new Set([4000, 4001, 4003, 4004, 4009, 4503]);
  const RETRY_FOR_MS = 2 * 60 * 1000; // so lange wird nach einem Abbruch versucht, wieder reinzukommen
  const QUEUE_MAX = 100;              // Nachrichten, die während eines Abbruchs gesendet werden, warten hier

  function join(opts = {}) {
    const url = new URL(location.href);
    let roomId = opts.room || url.searchParams.get("room");
    if (!roomId) {
      roomId = randomRoomId();
      url.searchParams.set("room", roomId);
      try { history.replaceState(null, "", url); } catch { /* manche Sandboxen erlauben das nicht */ }
    }
    const server = opts.server || global.MULTIPLAYER_SERVER || defaultServer();
    const game = opts.game || global.MULTIPLAYER_GAME; // vom Hosting gesetzt: Räume gehören zu diesem Spiel
    const baseUrl = `${server}?room=${encodeURIComponent(roomId)}${game ? `&game=${encodeURIComponent(game)}` : ""}`;

    return new Promise((resolve, reject) => {
      const peers = new Map();            // peerId -> { peer, presence }
      const peerListeners = [];           // [onChange, onClose]
      const msgListeners = new Map();     // type -> Set(fn)
      const statusListeners = new Set();  // fn(status)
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
        return [...peers.values()].map(p => ({ peer: p.peer, presence: p.presence }));
      }
      function emitPeers() {
        const l = list();
        for (const [onChange] of peerListeners) try { onChange && onChange(l); } catch (e) { console.error(e); }
      }
      function emitClose(reason) {
        peers.clear();
        for (const [, onClose] of peerListeners) try { onClose && onClose(reason); } catch (e) { console.error(e); }
      }
      function rawSend(obj) {
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
        else if (!closed && me && queue.length < QUEUE_MAX) queue.push(obj);
      }

      const room = {
        get id() { return roomId; },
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
        const resume = me && myKey ? `&peer=${encodeURIComponent(me.id)}&key=${encodeURIComponent(myKey)}` : "";
        const sock = new WebSocket(baseUrl + resume);
        ws = sock;

        sock.onmessage = (ev) => {
          let m;
          try { m = JSON.parse(ev.data); } catch { return; }
          switch (m.t) {
            case "welcome": {
              const first = !me;
              if (!m.resumed) me = { id: m.id }; // neuer Platz (z. B. zu lange weg): neue ID
              myKey = m.key;
              attempt = 0; offlineSince = 0;
              peers.clear();
              for (const p of m.peers) peers.set(p.peer, { peer: p.peer, presence: p.presence });
              setStatus("connected");
              if (first) resolve(room);
              else {
                // eigenen Stand wieder verteilen und Liegengebliebenes nachsenden
                if (lastPresence !== undefined) { lastSentJson = ""; pendingPresence = lastPresence; flushPresence(); }
                while (queue.length) sock.send(JSON.stringify(queue.shift()));
              }
              emitPeers();
              break;
            }
            case "join":
              peers.set(m.peer, { peer: m.peer, presence: null });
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
            reject(new Error(ev.reason || "Verbindung zum Server fehlgeschlagen"));
            return;
          }
          if (closed) { emitClose("left"); return; }
          if (FINAL_CODES.has(ev.code)) { closed = true; queue.length = 0; setStatus("closed"); emitClose("disconnected"); return; }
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

  global.Multiplayer = { join };
})(window);
