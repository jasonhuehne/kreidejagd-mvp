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
 *   room.leave()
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

  function join(opts = {}) {
    const url = new URL(location.href);
    let roomId = opts.room || url.searchParams.get("room");
    if (!roomId) {
      roomId = randomRoomId();
      url.searchParams.set("room", roomId);
      try { history.replaceState(null, "", url); } catch { /* manche Sandboxen erlauben das nicht */ }
    }
    const server = opts.server || global.MULTIPLAYER_SERVER || defaultServer();

    return new Promise((resolve, reject) => {
      const game = opts.game || global.MULTIPLAYER_GAME; // vom Hosting gesetzt: Räume gehören zu diesem Spiel
      const ws = new WebSocket(`${server}?room=${encodeURIComponent(roomId)}${game ? `&game=${encodeURIComponent(game)}` : ""}`);
      const peers = new Map();            // peerId -> { peer, presence }
      const peerListeners = [];           // [onChange, onClose]
      const msgListeners = new Map();     // type -> Set(fn)
      let me = null;
      let closed = false;

      // Presence wird gebündelt: nur der jeweils letzte Stand geht raus.
      let pendingPresence, lastSentJson = "", flushTimer = null, lastFlush = 0;
      function flushPresence() {
        flushTimer = null;
        if (pendingPresence === undefined || ws.readyState !== WebSocket.OPEN) return;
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

      const room = {
        get id() { return roomId; },
        get me() { return me; },
        peers: list,
        presence(state) {
          pendingPresence = state;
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
        send(type, data, to) {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(JSON.stringify({ t: "msg", type, d: data ?? null, ...(to ? { to } : {}) }));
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
        leave() { closed = true; ws.close(); },
      };

      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        switch (m.t) {
          case "welcome":
            me = { id: m.id };
            for (const p of m.peers) peers.set(p.peer, { peer: p.peer, presence: p.presence });
            resolve(room);
            emitPeers();
            break;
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

      ws.onerror = () => { if (!me) reject(new Error("Verbindung zum Server fehlgeschlagen")); };
      ws.onclose = (ev) => {
        if (!me) { reject(new Error(ev.reason || "Verbindung abgelehnt")); return; }
        peers.clear();
        for (const [, onClose] of peerListeners) try { onClose && onClose(closed ? "left" : "disconnected"); } catch (e) { console.error(e); }
      };
    });
  }

  global.Multiplayer = { join };
})(window);
