/*
 * host.js – wird vom Hosting automatisch in jedes hochgeladene Spiel eingesetzt (nach multiplayer.js).
 *
 * 1. Adapter für die Room-API von Claude-Artifacts: window.claude.use("room").
 *    Spiele, die im Claude-Chat als Artifact gebaut wurden, laufen dadurch ohne Änderung.
 * 2. Dezente Leiste unten rechts: „Hosted with …“ (Link zur Plattform), „Melden“ und, sobald das Spiel
 *    einem Raum beigetreten ist, „Mitspieler einladen“. Kein Wrapper: das Spiel bleibt vollflächig.
 */
(function (global) {
  "use strict";
  const MP = global.Multiplayer;
  if (!MP || MP.__hosted) return;

  // ---------- Raum mitschneiden, damit der Einladen-Knopf den Link kennt ----------
  let joined = null;
  const origJoin = MP.join;
  MP.join = function (opts) {
    const p = origJoin.call(MP, opts);
    p.then((room) => {
      joined = room; showBadge();
      if (room.onStatus) room.onStatus(showStatus);
    }, (err) => { if (err && (err.code === "full" || err.code === "locked")) showRefused(err); });
    return p;
  };
  MP.__hosted = true;

  // ---------- Artifact-Adapter ----------
  // Artifacts liefern Peers mit sameTab/kind; über den Relay kommen nur echte Mitspieler.
  const asArtifactPeer = (p) => ({ peer: p.peer, presence: p.presence, sameTab: false, kind: "viewer" });
  let roomPromise = null;
  function artifactRoom() {
    if (!roomPromise) {
      roomPromise = MP.join().then((room) => ({
        presence: (state) => room.presence(state),
        peers: () => room.peers().map(asArtifactPeer),
        onPeers: (onChange, onClose) => room.onPeers((l) => onChange && onChange(l.map(asArtifactPeer)), onClose),
        // Erweiterungen unseres SDKs bleiben erreichbar
        send: room.send, on: room.on, inviteLink: room.inviteLink, leave: room.leave,
        get me() { return room.me; },
        get state() { return room.state; }, setState: room.setState, onState: room.onState,
        get host() { return room.host; }, get isHost() { return room.isHost; }, onHost: room.onHost, setHost: room.setHost,
        get lobby() { return room.lobby; }, onLobby: room.onLobby, setLobby: room.setLobby, kick: room.kick, mute: room.mute,
        get code() { return room.code; }, get singleRoom() { return room.singleRoom; }, chat: room.chat, setName: room.setName,
        get status() { return room.status; }, onStatus: room.onStatus,
      })).catch(() => null); // ohne Verbindung: Spiel läuft allein weiter
    }
    return roomPromise;
  }
  global.claude = global.claude || {};
  if (typeof global.claude.use !== "function") {
    global.claude.use = (name) => Promise.resolve(name === "room" ? artifactRoom() : null);
  }

  // ---------- Leiste: Hosted with … · Melden · Mitspieler einladen ----------
  const cfg = global.HOST_INFO || {};
  const site = cfg.name || "Hostjam";
  let root = null;
  function showBar() {
    if (location.hash === "#__mp_look" && global.parent !== global) return; // Vorschau im Konfigurator: ohne Leiste
    if (!document.body) { document.addEventListener("DOMContentLoaded", showBar, { once: true }); return; }
    if (document.getElementById("__hostbar")) return;
    const host = document.createElement("div");
    host.id = "__hostbar";
    host.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:2147483647";
    root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { all: initial; font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; }
        .bar { display:flex; align-items:center; gap:2px; background:rgba(255,255,255,.92); color:#1c2420; border-radius:10px;
               padding:3px; box-shadow:0 1px 2px rgba(0,0,0,.12), 0 4px 14px rgba(0,0,0,.12); border:1px solid rgba(28,36,32,.12);
               -webkit-backdrop-filter:blur(8px); backdrop-filter:blur(8px); opacity:.82; transition:opacity .15s; }
        .bar:hover, .bar:focus-within { opacity:1; }
        a { color:#1c2420; text-decoration:none; display:inline-flex; align-items:center; gap:6px; padding:5px 8px; border-radius:7px; }
        a:hover { background:rgba(28,36,32,.07); }
        .report, .page { color:#5f6a63; }
        .make { font-weight:600; }
        /* Banner (Free, bzw. solange nicht ausgeblendet; Jason 2026-12-12): größer, voll deckend, Marke in Signalgrün */
        .bar.banner { font-size:14px; gap:4px; padding:5px; border-radius:12px; opacity:1; background:#fff; border:1.5px solid #1c2420; box-shadow:0 3px 0 #1c2420, 0 6px 18px rgba(0,0,0,.14); }
        .bar.banner a { padding:7px 10px; border-radius:8px; }
        .bar.banner .brand { background:#56a758; font-weight:700; padding:7px 12px; }
        .bar.banner .brand:hover { background:#b6e486; }
        .bar.banner .brand svg { width:18px; height:18px; }
        .bar.banner button { font-size:14px; padding:7px 12px; border-radius:8px; }
        .bar.banner .status { padding:7px 10px; }
        .brand[hidden], .make[hidden], .page[hidden] { display:none; }
        @media (max-width: 480px) { .brand .long { display:none; } .bar.banner { font-size:13px; } .bar.banner a { padding:6px 8px; } }
        .status { padding:5px 8px; color:#8a5a00; font-weight:600; }
        .status[hidden] { display:none; }
        svg { image-rendering:pixelated; flex:none; }
        button { font:600 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; border:1px solid #1c2420; border-radius:7px; padding:5px 10px; background:#56a758; color:#1c2420; cursor:pointer; margin-left:2px; }
        button:hover { background:#b6e486; }
        button[hidden] { display:none; }
        .pop { display:none; position:absolute; right:0; bottom:42px; width:300px; background:#fff; color:#1c2420;
               border-radius:12px; padding:12px; box-shadow:0 8px 24px rgba(0,0,0,.18); border:1px solid rgba(28,36,32,.12); font-size:13px; }
        .pop.open { display:block; }
        input { width:100%; box-sizing:border-box; font:12px ui-monospace, monospace; padding:7px; border:1px solid #cfcdc2; border-radius:6px; }
        p { margin:0 0 8px; }
        .qr { width:180px; margin:0 auto 8px; }
        .qr[hidden] { display:none; }
        .qr svg { display:block; width:100%; height:auto; image-rendering:pixelated; }
      </style>
      <div class="pop" role="dialog" aria-label="Invite link">
        <p>Scan with a phone or send this link to the people you want to play with:</p>
        <div class="qr" hidden></div>
        <input readonly>
      </div>
      <div class="bar">
        <a class="brand" target="_blank" rel="noopener"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges" width="14" height="14" aria-hidden="true"><rect x="1" y="0" width="2" height="1" fill="#1f2a22"/><rect x="5" y="0" width="2" height="1" fill="#1f2a22"/><rect x="0" y="1" width="1" height="1" fill="#1f2a22"/><rect x="1" y="1" width="1" height="1" fill="#b5e38f"/><rect x="2" y="1" width="1" height="1" fill="#56a758"/><rect x="3" y="1" width="2" height="1" fill="#1f2a22"/><rect x="5" y="1" width="1" height="1" fill="#56a758"/><rect x="6" y="1" width="1" height="1" fill="#b5e38f"/><rect x="7" y="1" width="1" height="1" fill="#1f2a22"/><rect x="1" y="2" width="2" height="1" fill="#1f2a22"/><rect x="3" y="2" width="2" height="1" fill="#3d8541"/><rect x="5" y="2" width="2" height="1" fill="#1f2a22"/><rect x="3" y="3" width="2" height="1" fill="#1f2a22"/><rect x="0" y="4" width="8" height="1" fill="#1f2a22"/><rect x="0" y="5" width="1" height="1" fill="#1f2a22"/><rect x="1" y="5" width="1" height="1" fill="#56a758"/><rect x="2" y="5" width="1" height="1" fill="#ffffff"/><rect x="3" y="5" width="2" height="1" fill="#56a758"/><rect x="5" y="5" width="1" height="1" fill="#ffffff"/><rect x="6" y="5" width="1" height="1" fill="#56a758"/><rect x="7" y="5" width="1" height="1" fill="#1f2a22"/><rect x="0" y="6" width="1" height="1" fill="#1f2a22"/><rect x="1" y="6" width="6" height="1" fill="#56a758"/><rect x="7" y="6" width="1" height="1" fill="#1f2a22"/><rect x="0" y="7" width="8" height="1" fill="#1f2a22"/></svg><span><span class="long">Hosted with </span><b class="name"></b></span></a>
        <span class="status" role="status" hidden></span>
        <a class="make" target="_blank" rel="noopener" hidden>✦ Make your own</a>
        <a class="page" target="_blank" rel="noopener" hidden>♥ Like</a>
        <a class="report" target="_blank" rel="noopener">Report</a>
        <button type="button" hidden>Invite players</button>
      </div>`;
    const brand = root.querySelector(".brand");
    brand.querySelector(".name").textContent = site;
    // Pro hat den Banner für dieses Spiel ausgeblendet: nur noch Report (und Einladen/Verbindungsstatus) in der kleinen Leiste
    if (cfg.banner === false) brand.hidden = true; else root.querySelector(".bar").classList.add("banner");
    brand.href = (cfg.app || "") + "/" + (global.MULTIPLAYER_GAME ? "?ref=" + encodeURIComponent(global.MULTIPLAYER_GAME) : "");
    root.querySelector(".report").href = cfg.report || "/report";
    if (cfg.make) { const mk = root.querySelector(".make"); mk.href = cfg.make; mk.hidden = false; mk.title = "Build a game like this with your AI"; }
    if (cfg.page) { const pg = root.querySelector(".page"); pg.href = cfg.page; pg.hidden = false; pg.title = "Like this game and read the comments"; }
    const btn = root.querySelector("button"), pop = root.querySelector(".pop"), input = root.querySelector("input");
    // Einladen: Popup mit QR-Code (vom Handy scannen) und Link; der Link landet nach Möglichkeit gleich in der Zwischenablage
    btn.addEventListener("click", async () => {
      if (pop.classList.contains("open")) { pop.classList.remove("open"); return; }
      const link = joined ? joined.inviteLink() : location.href;
      input.value = link;
      const qr = root.querySelector(".qr");
      if (global.QR) { try { qr.innerHTML = global.QR.svg(link, { title: "QR code to join" }); qr.hidden = false; } catch { qr.hidden = true; } }
      pop.classList.add("open");
      try {
        await navigator.clipboard.writeText(link);
        btn.textContent = "Link copied!";
        setTimeout(() => { btn.textContent = "Invite players"; }, 1600);
      } catch { input.focus(); input.select(); } // in der Sandbox ist die Zwischenablage oft gesperrt: Link zum Markieren
    });
    document.addEventListener("pointerdown", (e) => { if (!e.composedPath().includes(host)) pop.classList.remove("open"); });
    document.body.appendChild(host);
    if (joined) btn.hidden = false;
  }
  function showBadge() {
    showBar();
    if (root) root.querySelector("button").hidden = false;
  }
  // Verbindung kurz weg: dezent anzeigen, das SDK verbindet selbst neu
  function showStatus(s, why) {
    showBar();
    if (!root) return;
    const el = root.querySelector(".status");
    el.textContent = s === "reconnecting" ? (why === "server_restart" ? "Server update, reconnecting…" : "Reconnecting…") : s === "closed" ? "Offline" : "";
    el.hidden = s === "connected";
    root.querySelector(".bar").style.opacity = s === "connected" ? "" : "1";
  }
  // Raum voll oder Spiel läuft schon: Hinweis mit Link zu einem neuen Raum
  function showRefused(err) {
    showBar();
    if (!root) return;
    const el = root.querySelector(".status");
    el.textContent = (err.code === "full" ? "Room is full" : "Game already started") + " · ";
    const a = document.createElement("a");
    const u = new URL(location.href); u.searchParams.set("room", Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b % 31]).join("")); // neue Lobby
    a.href = u.toString(); a.textContent = "Start a new room"; a.style.padding = "0"; a.style.textDecoration = "underline";
    el.appendChild(a);
    el.hidden = false;
    root.querySelector(".bar").style.opacity = "1";
  }
  showBar();
})(window);
