// Customize: Schalter für die fertige Lobby, den Chat und die Bestenliste eines Spiels, mit Vorschau im Look des Spiels.
// Lebt auf der Edit-Seite des Spiels (/games/<adresse>/edit#customize). Customize.mount(box, game, { api })
(function (global) {
  "use strict";
  const el = (...a) => UI.el(...a);
  // Nur Schalter fürs Verhalten. [Schlüssel, Titel, Hinweis, Optionen] – ohne Optionen = an/aus
  const OPTIONS = {
    lobby: [
      ["invite", "Invite players with", "", [["code", "Room code and link"], ["link", "Link only (no code shown)"]]],
      ["newLobby", "Players can open a new lobby", "Shows “New lobby” and “Join with a code”. Needs a plan with more than one lobby."],
      ["lockOnStart", "Lock the lobby when the game starts", "Nobody new can join mid-game. Players who drop out still get back in."],
      ["chat", "Chat in the lobby", "Players can talk while they wait. Stays available during the game."],
    ],
    chat: [
      ["open", "Chat starts open", "Otherwise it is a small bar players can click to open."],
    ],
    leaderboard: [
      ["scope", "Scores count for", "", [["game", "Whole game: all lobbies, kept permanently"], ["lobby", "This lobby only: gone when the lobby closes"], ["both", "Both: tabs “This lobby” and “All time”"]]],
      ["show", "Show", "", [["manual", "When the game opens it (e.g. after a round)"], ["always", "Always on screen, in the corner"]]],
    ],
  };
  const TITLES = { lobby: "Lobby", chat: "Chat", leaderboard: "Leaderboard" };

  function mount(box, g, { api }) {
    const D = Multiplayer.UI_DEFAULTS;
    const used = ["lobby", "chat", "leaderboard"].filter((b) => (g.blocks || []).includes(b));
    if (!used.length) { box.replaceChildren(el("p", { class: "muted small", id: "msg", textContent: "This game doesn't use a ready-made lobby, chat or leaderboard, so there is nothing to customize. Once a new version uses one of them, it shows up here." })); return; }
    let block = used[0], ui = g.ui || {}, look = null;
    const $ = (s) => box.querySelector(s);
    const tabs = el("div", { class: "tabs", role: "tablist" }, ...used.map((b) => el("button", { type: "button", class: "btn small", role: "tab", "data-block": b, textContent: TITLES[b], onclick: () => { block = b; render(); } })));
    const save = el("button", { class: "btn primary", type: "submit", id: "save", textContent: "Save" });
    const reset = el("button", { class: "btn", type: "button", id: "reset", textContent: "Reset to default" });
    const form = el("form", { class: "card czform" }, tabs, el("div", { class: "opts", id: "opts" }), el("div", { class: "actions" }, save, reset));
    const stage = el("div", { class: "stage", id: "stage" }, el("div", { class: "fake", textContent: "Your game" }),
      el("iframe", { id: "gameFrame", title: "Your game (preview)", "aria-hidden": "true", tabIndex: -1, sandbox: "allow-scripts", hidden: true }));
    box.replaceChildren(el("div", { id: "msg" }), el("div", { class: "cz" }, form, el("div", {}, stage, el("p", { class: "note", id: "lookNote", textContent: "Preview with example players and scores. The blocks take on your game's font and colors." }))));

    const current = () => { const c = {}; for (const b of Object.keys(D)) c[b] = { ...D[b], ...(ui[b] || {}) }; return c; };
    const set = (k, v) => { ui[block] = { ...(ui[block] || {}), [k]: v }; render(); };
    function render() {
      const c = current()[block];
      box.querySelectorAll("[role=tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.block === block)));
      $("#opts").replaceChildren(...OPTIONS[block].map(([k, label, hint, choices]) => {
        if (choices) {
          const sel = el("select", { id: "opt-" + k });
          choices.forEach(([v, t]) => sel.append(el("option", { value: v, textContent: t })));
          sel.value = c[k];
          sel.addEventListener("change", () => set(k, sel.value));
          return el("label", { class: "opt" }, el("span", { textContent: label }), sel, hint ? el("small", { textContent: hint }) : "");
        }
        const cb = el("input", { type: "checkbox", id: "opt-" + k });
        cb.checked = c[k] !== false;
        cb.addEventListener("change", () => set(k, cb.checked));
        return el("label", { class: "opt switch" }, cb, el("span", {}, el("strong", { textContent: label }), el("small", { textContent: " " + hint, style: "display:block" })));
      }));
      Multiplayer.preview(stage, block, current(), { title: g.title, theme: look });
    }
    async function store(value) {
      const btn = value ? save : reset;
      try {
        const saved = await api(`/api/games/${g.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ui: value }) });
        ui = saved.ui || {}; render(); $("#msg").replaceChildren();
        UI.done(btn, value ? "Saved" : "Reset");
        UI.toast(value ? "Saved. Players get the new settings the next time they open the game." : "Back to the default settings.");
      } catch (e) { $("#msg").replaceChildren(el("div", { class: "notice err", textContent: e.message })); UI.fail(btn, e.message); }
    }
    form.addEventListener("submit", (e) => { e.preventDefault(); store(ui); });
    reset.addEventListener("click", () => store(null));
    render();

    // Das echte Spiel im Hintergrund der Vorschau: läuft ohne Verbindung (#__mp_look) und schickt seinen Look
    // (Schrift, Farben, Ecken), damit Lobby, Chat und Bestenliste hier so aussehen wie im Spiel.
    const frame = $("#gameFrame"), note = $("#lookNote");
    if (!g.url || (g.status && g.status !== "active")) { note.textContent = "Your game isn't online right now, so the preview uses a neutral look. In the game, the blocks use your game's font and colors."; return; }
    const fit = () => { frame.style.transform = `scale(${stage.clientWidth / 1280})`; };
    new ResizeObserver(fit).observe(stage); fit();
    addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow || !e.data || e.data.type !== "mp-look") return;
      look = e.data.theme; render();
      note.textContent = "Preview on your game's start screen with example players. The blocks use your game's font and colors, just like in the game.";
    });
    setTimeout(() => { if (!look) note.textContent = "We couldn't read your game's look, so the preview uses a neutral look. In the game, the blocks use your game's font and colors."; }, 8000);
    frame.addEventListener("load", () => { stage.querySelector(".fake").hidden = true; });
    frame.src = g.url.split("#")[0] + "#__mp_look";
    frame.hidden = false;
  }

  global.Customize = { mount };
})(window);
