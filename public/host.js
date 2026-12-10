/*
 * host.js – wird vom Hosting automatisch in jedes hochgeladene Spiel eingesetzt (nach multiplayer.js).
 *
 * 1. Adapter für die Room-API von Claude-Artifacts: window.claude.use("room").
 *    Spiele, die im Claude-Chat als Artifact gebaut wurden, laufen dadurch ohne Änderung.
 * 2. Ein kleiner Knopf „Mitspieler einladen“, sobald das Spiel einem Raum beigetreten ist.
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
    p.then((room) => { joined = room; showBadge(); }, () => {});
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
      })).catch(() => null); // ohne Verbindung: Spiel läuft allein weiter
    }
    return roomPromise;
  }
  global.claude = global.claude || {};
  if (typeof global.claude.use !== "function") {
    global.claude.use = (name) => Promise.resolve(name === "room" ? artifactRoom() : null);
  }

  // ---------- Einladen-Knopf ----------
  const site = (global.SPIELHAFEN && global.SPIELHAFEN.name) || "Spielhafen";
  function showBadge() {
    if (!document.body) { document.addEventListener("DOMContentLoaded", showBadge, { once: true }); return; }
    if (document.getElementById("__spielhafen")) return;
    const host = document.createElement("div");
    host.id = "__spielhafen";
    host.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:2147483647";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { all: initial; font: 14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; }
        .bar { display:flex; align-items:center; gap:8px; background:#14171f; color:#fff; border-radius:999px;
               padding:6px 6px 6px 12px; box-shadow:0 4px 14px rgba(0,0,0,.25); }
        .brand { opacity:.7; font-size:12px; }
        button { font:inherit; border:0; border-radius:999px; padding:6px 12px; background:#ffd54a; color:#14171f; font-weight:600; cursor:pointer; }
        .pop { display:none; position:absolute; right:0; bottom:46px; width:300px; background:#fff; color:#14171f;
               border-radius:12px; padding:12px; box-shadow:0 8px 24px rgba(0,0,0,.25); }
        .pop.open { display:block; }
        input { width:100%; box-sizing:border-box; font:13px ui-monospace, monospace; padding:6px; border:1px solid #ccd; border-radius:6px; }
        p { margin:0 0 8px; }
      </style>
      <div class="pop" role="dialog" aria-label="Einladungslink">
        <p>Schick diesen Link an deine Mitspieler:</p>
        <input readonly>
      </div>
      <div class="bar"><span class="brand">${site}</span><button type="button">Mitspieler einladen</button></div>`;
    const btn = root.querySelector("button"), pop = root.querySelector(".pop"), input = root.querySelector("input");
    btn.addEventListener("click", async () => {
      const link = joined ? joined.inviteLink() : location.href;
      input.value = link;
      try {
        await navigator.clipboard.writeText(link);
        btn.textContent = "Link kopiert!";
        setTimeout(() => { btn.textContent = "Mitspieler einladen"; }, 1600);
      } catch {
        // In der Sandbox ist die Zwischenablage oft gesperrt: Link zum Markieren anzeigen
        pop.classList.toggle("open");
        input.focus(); input.select();
      }
    });
    document.body.appendChild(host);
  }
})(window);
