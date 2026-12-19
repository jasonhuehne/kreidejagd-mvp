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

  // ---------- Fehlerprotokoll pro Spiel (lib/game-errors.js) ----------
  // JavaScript-Fehler gehen an den Server, der Ersteller sieht sie auf der Edit-Seite (und die KI über test_game).
  // In der Testansicht zusätzlich an das Elternfenster, das sie neben dem jeweiligen Spieler zeigt.
  (function reportErrors() {
    const gameId = global.MULTIPLAYER_GAME, key = global.MULTIPLAYER_KEY;
    if (!gameId) return;
    const sent = new Set(); let count = 0;
    const url = `${location.protocol}//${location.host}/g/${encodeURIComponent(gameId)}${key ? "/~" + encodeURIComponent(key) : ""}/_err`;
    function report(message, source, line, col, stack) {
      message = String(message || "Unknown error").slice(0, 300);
      const sig = message + "|" + source + "|" + line;
      if (MP.testRun) try { global.parent.postMessage({ hjtest: "error", message, source, line, col, stack: String(stack || "").slice(0, 1200) }, "*"); } catch { /* egal */ }
      if (sent.has(sig) || ++count > 10) return; // pro Seitenaufruf jeden Fehler einmal, höchstens 10
      sent.add(sig);
      // Im Testlauf Raum und Marke mitschicken: der Server prüft sie (nur echte Testläufe zählen als "test" und sind nicht gebremst)
      let test = false;
      if (MP.testRun) try { const u = new URL(location.href); test = { room: (u.searchParams.get("room") || "").toUpperCase(), token: u.searchParams.get("hjtest") || "" }; } catch { /* egal */ }
      const body = JSON.stringify({ message, source, line, col, stack: String(stack || "").slice(0, 1200), test });
      try { fetch(url, { method: "POST", headers: { "content-type": "text/plain" }, body, keepalive: true }).catch(() => {}); } catch { /* egal */ }
    }
    global.addEventListener("error", (e) => {
      if (!e || !e.message) return; // Ladefehler von Bildern o. Ä. (kein Skriptfehler)
      report(e.message, e.filename || "", e.lineno || 0, e.colno || 0, e.error && e.error.stack);
    });
    global.addEventListener("unhandledrejection", (e) => {
      const r = e && e.reason;
      report("Unhandled promise rejection: " + (r && r.message ? r.message : String(r)), "", 0, 0, r && r.stack);
    });
  })();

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
    if (!document.body) { document.addEventListener("DOMContentLoaded", showBar, { once: true }); return; }
    if (document.getElementById("__hostbar")) return;
    const host = document.createElement("div");
    host.id = "__hostbar";
    host.style.cssText = "position:fixed;right:max(12px, env(safe-area-inset-right));bottom:max(12px, env(safe-area-inset-bottom));z-index:2147483647";
    root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { all: initial; font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; }
        .bar { display:flex; align-items:center; gap:2px; background:rgba(255,255,255,.92); color:#1c2420; border-radius:10px;
               padding:3px; box-shadow:0 1px 2px rgba(0,0,0,.12), 0 4px 14px rgba(0,0,0,.12); border:1px solid rgba(28,36,32,.12);
               -webkit-backdrop-filter:blur(8px); backdrop-filter:blur(8px); }
        a { color:#1c2420; text-decoration:none; display:inline-flex; align-items:center; gap:6px; padding:5px 8px; border-radius:7px; }
        a:hover { background:rgba(28,36,32,.07); }
        .report, .page { color:#5f6a63; }
        .make { font-weight:600; }
        /* Banner (Free, bzw. solange nicht ausgeblendet; Jason 2026-12-12): größer, voll deckend, Marke in Signalgrün */
        .bar.banner { font-size:14px; gap:4px; padding:5px; border-radius:12px; opacity:1; background:#fff; border:1.5px solid #1c2420; box-shadow:0 3px 0 #1c2420, 0 6px 18px rgba(0,0,0,.14); }
        .bar.banner a { padding:7px 10px; border-radius:8px; }
        .bar.banner .brand { background:#56a758; font-weight:700; padding:7px 12px; }
        .bar.banner .brand:hover { background:#6bb86d; }
        .bar.banner .brand svg { width:18px; height:18px; }
        .bar.banner button { font-size:14px; padding:7px 12px; border-radius:8px; }
        .bar.banner .status { padding:7px 10px; }
        .brand[hidden], .make[hidden], .page[hidden] { display:none; }
        @media (max-width: 480px) { .brand .long { display:none; } .bar.banner { font-size:13px; } .bar.banner a { padding:6px 8px; } }
        .status { padding:5px 8px; color:#8a5a00; font-weight:600; }
        .status[hidden] { display:none; }
        svg { image-rendering:pixelated; flex:none; }
        button { font:600 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; border:1px solid #1c2420; border-radius:7px; padding:5px 10px; background:#56a758; color:#1c2420; cursor:pointer; margin-left:2px; }
        button:hover { background:#6bb86d; }
        button[hidden] { display:none; }
        /* Handy (schmal oder quer): kleine Plakette (Maskottchen + Name + ⋯), der Rest klappt als Menü auf. Verdeckt kaum Spielknöpfe unten rechts. */
        .more, .fs { display:none; }
        .bar.compact:not(.open) > :is(.make, .page, .report, .invite, .fs) { display:none; }
        .bar.compact .brand .long { display:none; }
        .bar.compact.banner { padding:3px; gap:0; }
        .bar.compact.banner .brand { padding:7px 10px; font-size:13px; }
        .bar.compact .more { display:inline-flex; align-items:center; justify-content:center; min-width:38px; min-height:38px; margin:0;
               background:transparent; border:0; color:#1c2420; font-size:18px; padding:0 6px; }
        .bar.compact.open { flex-direction:column; align-items:stretch; width:210px; padding:6px; gap:2px; }
        .bar.compact.open > :is(a, button) { min-height:42px; box-sizing:border-box; margin:0; justify-content:flex-start; align-items:center; }
        .bar.compact.open > .fs.can { display:inline-flex; align-items:center; gap:6px; background:transparent; border:0; color:#1c2420; font:inherit; padding:7px 10px; }
        .bar.compact.open > .more { align-self:flex-end; justify-content:center; }
        .bar.compact.open > .invite { justify-content:center; }
        /* Dunkler Untergrund (Jason 2026-12-19: Leiste muss auf jedem Spiel lesbar sein): helle Schrift auf deckendem Dunkel.
           Welche Variante gilt, misst pickTheme() an der Stelle unter der Leiste. Beide Varianten haben einen eigenen, fast deckenden Hintergrund. */
        .bar.dark { background:rgba(22,30,26,.94); color:#f3f5f1; border-color:rgba(255,255,255,.22); box-shadow:0 1px 2px rgba(0,0,0,.4), 0 4px 14px rgba(0,0,0,.35); }
        .bar.dark a, .bar.dark .more, .bar.dark.compact.open > .fs.can { color:#f3f5f1; }
        .bar.dark a:hover { background:rgba(255,255,255,.1); }
        .bar.dark .report, .bar.dark .page { color:#c9d3cc; }
        .bar.dark .status { color:#f4c84a; }
        .bar.dark.banner { background:#16201b; border-color:#56a758; box-shadow:0 3px 0 #56a758, 0 6px 18px rgba(0,0,0,.4); }
        .bar.dark.banner .brand { color:#1c2420; }
        .pop { display:none; position:absolute; right:0; bottom:calc(100% + 8px); width:min(300px, calc(100vw - 24px)); background:#fff; color:#1c2420;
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
        <a class="make" target="_blank" rel="noopener" hidden>✦ Host your own game</a>
        <a class="page" target="_blank" rel="noopener" hidden>♥ Like</a>
        <a class="report" target="_blank" rel="noopener">Report</a>
        <button type="button" class="invite" hidden>Invite players</button>
        <button type="button" class="fs">⛶ Full screen</button>
        <button type="button" class="more" aria-label="More" aria-expanded="false">⋯</button>
      </div>`;
    const brand = root.querySelector(".brand");
    brand.querySelector(".name").textContent = site;
    // Pro hat den Banner für dieses Spiel ausgeblendet: nur noch Report (und Einladen/Verbindungsstatus) in der kleinen Leiste
    if (cfg.banner === false) brand.hidden = true; else root.querySelector(".bar").classList.add("banner");
    brand.href = (cfg.app || "") + "/" + (global.MULTIPLAYER_GAME ? "?ref=" + encodeURIComponent(global.MULTIPLAYER_GAME) : "");
    root.querySelector(".report").href = cfg.report || "/report";
    if (cfg.make) { const mk = root.querySelector(".make"); mk.href = cfg.make; mk.hidden = false; mk.title = "Build a game like this with your AI"; }
    if (cfg.page) { const pg = root.querySelector(".page"); pg.href = cfg.page; pg.hidden = false; pg.title = "Like this game and read the comments"; }
    const btn = root.querySelector(".invite"), pop = root.querySelector(".pop"), input = root.querySelector("input");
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
    // Handy: Plakette statt ganzer Leiste; ⋯ klappt die übrigen Links auf, Antippen außerhalb klappt wieder zu
    const bar = root.querySelector(".bar"), more = root.querySelector(".more"), fsBtn = root.querySelector(".fs");
    const small = global.matchMedia ? global.matchMedia("(max-width: 640px), (max-height: 500px)") : null;
    const setCompact = () => { const c = !!(small && small.matches); bar.classList.toggle("compact", c); if (!c) setOpen(false); };
    const setOpen = (o) => { bar.classList.toggle("open", o); more.setAttribute("aria-expanded", String(o)); more.textContent = o ? "✕" : "⋯"; };
    more.addEventListener("click", () => setOpen(!bar.classList.contains("open")));
    if (small) (small.addEventListener ? small.addEventListener("change", setCompact) : small.addListener(setCompact));
    setCompact();
    // Kontrast: Farbe unter der Leiste bestimmen (Hintergrund der Elemente dort, bei Canvas/Bild ein Pixel), dann helle oder dunkle Leiste
    const lum = (r, g, b) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const rgbOf = (str) => { const m = String(str).match(/rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?/); if (!m) return null;
      const a = m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]); return a < 0.5 ? null : [+m[1], +m[2], +m[3]]; };
    const sampleCanvas = (cv, x, y) => {
      try {
        const r = cv.getBoundingClientRect(); if (!r.width || !r.height) return null;
        const px = Math.floor((x - r.left) * cv.width / r.width), py = Math.floor((y - r.top) * cv.height / r.height);
        const c2 = cv.getContext && cv.getContext("2d"); if (!c2) return null; // WebGL: nicht lesbar, Fallback unten
        const d = c2.getImageData(Math.max(0, Math.min(cv.width - 1, px)), Math.max(0, Math.min(cv.height - 1, py)), 1, 1).data;
        return d[3] < 128 ? null : [d[0], d[1], d[2]];
      } catch { return null; }
    };
    function colorUnder() {
      const r = bar.getBoundingClientRect(), pts = [[r.left + 6, r.top + r.height / 2], [r.right - 6, r.top + r.height / 2], [r.left + r.width / 2, r.top + 2]];
      let sum = 0, n = 0;
      for (const [x, y] of pts) {
        const els = (document.elementsFromPoint ? document.elementsFromPoint(x, y) : []).filter((e) => e !== host && !host.contains(e));
        let rgb = null;
        for (const e of els) {
          if (e.tagName === "CANVAS") { rgb = sampleCanvas(e, x, y); if (rgb) break; }
          rgb = rgbOf(getComputedStyle(e).backgroundColor); if (rgb) break;
          if (/^(CANVAS|IMG|VIDEO|IFRAME|SVG)$/i.test(e.tagName)) { rgb = [20, 20, 20]; break; } // unbekannter Inhalt: eher dunkel annehmen
        }
        if (!rgb) rgb = rgbOf(getComputedStyle(document.documentElement).backgroundColor) || [255, 255, 255];
        sum += lum(...rgb); n++;
      }
      return n ? sum / n : 1;
    }
    let lastDark = null;
    function pickTheme() {
      if (!host.isConnected) return;
      let dark; try { dark = colorUnder() < 0.35; } catch { dark = false; }
      if (dark !== lastDark) { bar.classList.toggle("dark", dark); lastDark = dark; }
    }
    global.addEventListener("resize", pickTheme);
    if (small) (small.addEventListener ? small.addEventListener("change", pickTheme) : small.addListener(pickTheme));
    setInterval(pickTheme, 1500); // Spiele wechseln Szenen und Farben; ein paar Lesezugriffe alle 1,5 s kosten fast nichts
    // Vollbild im Menü der Plakette, auf Touch-Geräten, wo der Browser es kann (Android; iPhone-Safari nicht)
    const MP2 = global.Multiplayer;
    if (MP2 && MP2.device && MP2.device.touch && MP2.device.canFullscreen) fsBtn.classList.add("can");
    const fsIcon = () => { fsBtn.textContent = document.fullscreenElement || document.webkitFullscreenElement ? "⛶ Exit full screen" : "⛶ Full screen"; };
    fsBtn.addEventListener("click", () => { setOpen(false); MP2.fullscreen(!(document.fullscreenElement || document.webkitFullscreenElement)).then(fsIcon); });
    document.addEventListener("fullscreenchange", fsIcon);
    document.addEventListener("pointerdown", (e) => { if (!e.composedPath().includes(host)) setOpen(false); });
    document.body.appendChild(host);
    pickTheme(); requestAnimationFrame(pickTheme); global.addEventListener("load", pickTheme, { once: true });
    if (joined) btn.hidden = false;
  }
  function showBadge() {
    showBar();
    if (root) root.querySelector(".invite").hidden = false;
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
