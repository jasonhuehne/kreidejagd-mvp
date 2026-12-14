// Game settings: Regeln pro Spiel (Spielerzahl, Beitritt, Chat, Host, Bestenliste) auf der Edit-Seite.
// Bewusst einfach: eine Vorlage passend zum Spieltyp, oben Spielerzahl und Beitritt, darunter eine Zeile pro Funktion
// (Chat, Zuschauer, Teams …) mit Schalter; Details erscheinen erst, wenn die Funktion an ist.
// Kein Design: das Aussehen baut der Ersteller per Prompt im Spiel. Darunter "Your game could also…" mit Prompt-Sätzen
// für Bausteine, die das Spiel noch nicht nutzt. GameSettings.mount(box, game, { api, limits })
(function (global) {
  "use strict";
  const el = (...a) => UI.el(...a);

  // Prompt-Sätze für Bausteine, die das Spiel noch nicht nutzt (zum Kopieren in den KI-Chat)
  const IDEAS = [
    ["screen", "Play on a TV, phones as controllers", "Turn my game into a party game: the big screen shows the game and players join with their phones by code or QR code, using Hostjam's screen mode."],
    ["lobby", "A lobby where everyone waits", "Add a lobby to my game where players see who joined and the host starts the game, using Hostjam's lobby."],
    ["leaderboard", "A leaderboard", "Add a leaderboard to my game so players can beat each other's best scores, using Hostjam's leaderboard."],
    ["teams", "Teams", "Split the players in my game into teams, using Hostjam's teams."],
    ["timer", "A round timer", "Add a round timer to my game that shows the same time for everyone, using Hostjam's timers."],
    ["submit", "Secret answers and votes", "Add a round where everyone answers or votes secretly and the answers are revealed together, using Hostjam's submissions and votes."],
    ["spectate", "Friends can watch", "Let friends watch my game as spectators without playing, using Hostjam's spectators."],
  ];
  const SOLO_IDEA = ["multiplayer", "Play together", "Make my game multiplayer: friends join with a link and play together, using Hostjam multiplayer."];

  const JOIN = [["same", "One lobby", "Everyone who opens the link lands in the same lobby."], ["code", "Room code", "Each group gets its own lobby with a short code and a link."], ["link", "Invite link", "Each group gets its own lobby; friends join with the link only."]];
  const AFTER = [["lock", "Can't join", "Once the game starts, nobody new gets in. Players who drop out still get back in."], ["watch", "Watches", "Latecomers watch until the next round."], ["open", "Plays along", "Latecomers join the running game."]];
  const CHAT = [["off", "No", "No chat in this game."], ["lobby", "In the lobby", "Players can talk while they wait. The chat closes when the game starts."], ["always", "Always", "Players can talk in the lobby and during the game."]];
  const PICK = [["players", "Players choose", "Players pick their own team."], ["host", "Host decides", "Only the host (or the game) puts players into teams."]];
  const SECS = (n) => n >= 60 ? `${n / 60} min` : `${n} s`;
  const SCOPE = [["game", "Whole game", "All lobbies, kept permanently."], ["lobby", "Each lobby", "Only this lobby, gone when it closes."], ["both", "Both", "Tabs “This lobby” and “All time”."]];

  // Einstellungen, die der Code des Spiels (noch) nicht liest: klar sagen und einen Prompt zum Nachrüsten anbieten
  const START_PROMPT = "When the host starts my game, call room.setLobby({ started: true, locked: true }) and show a message if the server answers not_enough_players, so Hostjam's Game settings for the minimum players and for latecomers work.";
  const IGNORED = {
    teamCount: (i) => [`Your game's code always makes ${i.value ? i.value + " teams" : "its own number of teams"}, so changing this here does nothing yet.`,
      "Use the number of teams from Hostjam's Game settings instead of a fixed number: build the team buttons, colors and scores from room.teamNames() and let the host split the players with room.makeTeams() without names."],
    roundTime: () => ["Your game starts its timers with its own times, so changing this here does nothing yet.",
      "Use the round time from Hostjam's Game settings: start the round timer with room.startTimer(\"round\") without seconds and show room.timeLeft(\"round\")."],
    playersMin: () => ["Your game starts without telling Hostjam, so the minimum isn't checked yet. The maximum always works.", START_PROMPT],
    afterStart: () => ["Your game never closes its lobby, so latecomers can always join for now.", START_PROMPT],
  };
  const ignoredNote = (S, key) => {
    const i = S.ignores && S.ignores[key];
    if (!i) return null;
    const [text, prompt] = IGNORED[key](i);
    return el("div", { class: "notice warn gs-ignored", "data-ignored": key, onclick: (e) => e.preventDefault() }, el("span", { textContent: text + " Copy this into the AI chat where you made your game, then put the new version online. " }),
      el("button", { type: "button", class: "btn small", textContent: "Copy prompt", title: prompt, onclick: (e) => UI.copy(prompt, e.currentTarget, "Prompt") }));
  };

  function summary(v, uses, multi, ign = {}) {
    if (!multi) return "";
    const join = { same: "everyone lands in one lobby", code: "friends join with a room code", link: "friends join with an invite link" }[v.join];
    const late = { lock: "latecomers wait for the next game", watch: "latecomers watch", open: "latecomers play along" }[v.afterStart];
    const chat = uses("chat") || v.addChat ? { off: "no chat", lobby: "chat in the lobby", always: "chat is always on" }[v.chat] + (v.kidSafe && v.chat !== "off" ? " (kid-safe)" : "") : null;
    const teams = !uses("teams") ? null : ign.teamCount ? `${ign.teamCount.value || "fixed"} teams (set in the code)` : `${v.teamCount} teams`;
    return [`${v.players.min === v.players.max ? v.players.max : `${v.players.min}–${v.players.max}`} players`, teams, join, late, chat].filter(Boolean).join(", ") + ".";
  }

  function mount(box, g, { api, limits, boards = null }) {
    const multi = g.type === "multiplayer";
    const blocks = g.blocks || [];
    const uses = (b) => blocks.includes(b);
    let S = g.settings, v = JSON.parse(JSON.stringify(S.values)), dirty = new Set();
    const cap = S.caps.maxPlayers;

    const set = (k, val) => { v[k] = val; dirty.add(k); render(); };
    const setMany = (o) => { for (const [k, val] of Object.entries(o)) { v[k] = val; dirty.add(k); } render(); };
    // Auswahl als Knopfreihe (wie die Segment-Schalter der Seite); jede Option mit kurzem Hinweis darunter
    function choice(key, opts, { hint: withHint = true } = {}) {
      const hint = !withHint ? null : el("small", { class: "gs-hint", textContent: (opts.find((o) => o[0] === v[key]) || [])[2] || "" });
      const seg = el("div", { class: "segmented gs-seg", role: "group" }, ...opts.map(([val, label]) => el("button", { type: "button", "data-val": String(val), "aria-pressed": String(v[key] === val), textContent: label, onclick: () => set(key, val) })));
      return el("div", {}, seg, hint);
    }
    const check = (key, label) => { const cb = el("input", { type: "checkbox", id: "gs-" + key, checked: !!v[key] }); cb.addEventListener("change", () => set(key, cb.checked)); return el("label", { class: "gs-check" }, cb, el("span", { textContent: label })); };
    // Auswahlliste mit Zahlen; Werte über der Grenze des Plans ausgegraut mit "(Pro)"
    function pick(key, values, label, max = Infinity) {
      const s = el("select", { id: "gs-" + key, "aria-label": key });
      for (const n of values) if (!(UI.beta && n > max)) s.append(el("option", { value: n, textContent: label(n) + (n > max ? " (Pro)" : ""), disabled: n > max })); // Beta: nur Erlaubtes
      s.value = String(v[key]);
      s.addEventListener("change", () => set(key, +s.value));
      return s;
    }
    const lock = (show, label, hint) => (show ? UI.proLock(label, hint) : null);
    const row = (q, control, note) => el("div", { class: "gs-row" }, el("div", { class: "gs-q", textContent: q }), el("div", {}, control, note ? el("small", { class: "gs-hint", textContent: note }) : null));

    // Punkte-Regeln (lbPoints): Ereignis, Punkte, höchstens pro Sekunde, höchstens pro Runde
    function pointsEditor() {
      const cur = v.lbPoints && v.lbPoints.events ? v.lbPoints.events.map((e) => ({ ...e })) : [];
      const save = (list) => {
        const events = list.filter((e) => /^[A-Za-z0-9_-]{1,32}$/.test(e.name) && Number.isFinite(e.points));
        set("lbPoints", events.length ? { board: (v.lbPoints && v.lbPoints.board) || "main", events } : null);
      };
      const field = (e, k, attrs) => {
        const i = el("input", { ...attrs, value: e[k] == null ? "" : String(e[k]), "aria-label": attrs["aria-label"] });
        i.addEventListener("change", () => {
          const raw = i.value.trim();
          e[k] = k === "name" ? raw : raw === "" ? (k === "points" ? NaN : null) : Number(raw);
          save(cur);
        });
        return i;
      };
      const rows = cur.map((e, idx) => el("div", { class: "gs-inline gs-pts" },
        field(e, "name", { type: "text", placeholder: "event, e.g. star", maxLength: 32, style: "width:110px", "aria-label": "Event name" }),
        el("span", { textContent: "=" }),
        field(e, "points", { type: "number", placeholder: "points", style: "width:64px", "aria-label": "Points" }),
        el("span", { class: "muted small", textContent: "max" }),
        field(e, "perSecond", { type: "number", min: "0", step: "any", placeholder: "any", style: "width:64px", "aria-label": "At most per second" }),
        el("span", { class: "muted small", textContent: "/ s," }),
        field(e, "perRound", { type: "number", min: "1", step: "1", placeholder: "any", style: "width:64px", "aria-label": "At most per round" }),
        el("span", { class: "muted small", textContent: "/ round" }),
        el("button", { type: "button", class: "btn small ghost", textContent: "Remove", "aria-label": `Remove event ${e.name}`, onclick: () => { cur.splice(idx, 1); save(cur); } })));
      const add = el("button", { type: "button", class: "btn small", id: "gs-lbPoints-add", textContent: "Add event", disabled: cur.length >= 20,
        onclick: () => { cur.push({ name: "event" + (cur.length + 1), points: 1, perSecond: null, perRound: null }); save(cur); } });
      return el("div", { class: "gs-ptslist" }, ...rows, add);
    }

    function players() {
      const sel = (key, from) => {
        const s = el("select", { id: "gs-players-" + key, "aria-label": key === "min" ? "At least" : "At most" });
        for (let n = from; n <= (UI.beta ? cap : 32); n++) s.append(el("option", { value: n, textContent: n > cap ? `${n} (Pro)` : String(n), disabled: n > cap }));
        s.value = String(v.players[key]);
        s.addEventListener("change", () => { const p = { ...v.players, [key]: +s.value }; if (p.min > p.max) p[key === "min" ? "max" : "min"] = p[key]; set("players", p); });
        return s;
      };
      return el("div", {}, el("div", { class: "gs-inline" }, el("span", { textContent: "From" }), sel("min", 1), el("span", { textContent: "to" }), sel("max", 1),
        cap < 32 ? UI.proLock(`Up to 32 players`, `Lobbies with up to 32 players.`) : null),
        S.saved.includes("players") || dirty.has("players") ? null : el("small", { class: "gs-hint", id: "gs-players-hint", textContent: (S.fromCode || []).includes("players") ? "From your game's code. Save here to change it without a new upload." : "Suggested for your game." }));
    }

    // Eine Funktion = eine Gruppe. Mit Schalter (sw): Details nur, wenn an. Ohne Schalter (vom Spiel genutzt): zuklappbar.
    const opened = new Set();
    const hasChat = () => (uses("chat") || v.addChat) && v.chat !== "off";
    function group(id, title, desc, { sw = null, state = "", body = () => [], note = null } = {}) {
      const on = sw ? sw.on : true;
      const head = el("div", { class: "gs-ghead" }, el("div", {}, el("div", { class: "gs-gtitle", textContent: title }), el("small", { class: "gs-hint", textContent: on && state ? state : desc })));
      if (sw) {
        const input = el("input", { type: "checkbox", role: "switch", id: "gs-sw-" + id, checked: on, "aria-label": title });
        input.addEventListener("change", () => sw.set(input.checked));
        head.append(el("label", { class: "gs-switch" }, input, el("span", { class: "gs-knob", "aria-hidden": "true" })));
        return el("div", { class: "gs-group" + (on ? " on" : ""), "data-group": id }, head, note, on ? el("div", { class: "gs-gbody" }, ...body()) : null);
      }
      // Hinweis in <summary>: auch zugeklappt sichtbar (der Knopf darin klappt nicht auf, siehe ignoredNote)
      const d = el("details", { class: "gs-group gs-fold", "data-group": id, open: opened.has(id) }, el("summary", {}, head, note), el("div", { class: "gs-gbody" }, ...body()));
      return d;
    }

    function render() {
      // Aufgeklappte Gruppen bleiben nach einer Änderung offen
      box.querySelectorAll(".gs-fold").forEach((d) => { if (d.open) opened.add(d.dataset.group); else opened.delete(d.dataset.group); });
      const parts = [], groups = [];
      if (multi) {
        parts.push(el("p", { class: "gs-sum", id: "gsSummary" }, el("span", { class: "pill gs-preset", textContent: "Set up as a " + S.preset.label }), " ", summary(v, uses, multi, S.ignores || {})));
        parts.push(row("How many players?", el("div", {}, players(), ignoredNote(S, "playersMin"))));
        parts.push(row("How do friends join?", choice("join", JOIN)));

        // Nachzügler
        groups.push(group("late", "Join after the start", "Once the game starts, nobody new gets in.", {
          sw: { on: v.afterStart !== "lock", set: (on) => set("afterStart", on ? (v.watchers ? "watch" : "open") : "lock") }, note: v.afterStart !== "open" ? ignoredNote(S, "afterStart") : null,
          state: v.afterStart === "watch" ? "Latecomers watch until the next round." : "Latecomers join the running game.",
          body: () => [choice("afterStart", AFTER.filter(([k]) => k !== "lock"), { hint: false })] }));
        // Zuschauer
        if (uses("spectate") || v.afterStart === "watch") groups.push(group("watch", "Watchers", "Nobody can watch without playing.", {
          sw: { on: v.watchers > 0, set: (on) => set("watchers", on ? Math.min(10, S.caps.maxWatchers) : 0) },
          state: `Up to ${v.watchers} people can watch each lobby.`,
          body: () => [el("div", { class: "gs-inline" }, choice("watchers", [5, 10, 20, 50].filter((n) => n <= S.caps.maxWatchers).map((n) => [n, `Up to ${n}`])), lock(S.caps.maxWatchers < 50, "Up to 50", "Up to 50 watchers per lobby.")),
            hasChat() ? check("spectatorChat", "Watchers can chat") : null] }));
        // Chat: nutzt das Spiel ihn nicht, rüsten wir das fertige Chatfenster nach (addChat), ohne neuen Upload
        const ownChat = uses("chat"), chatOn = v.chat !== "off" && (ownChat || v.addChat);
        groups.push(group("chat", "Chat", ownChat ? "No chat in this game." : "Add a ready-made chat window to your game. No new upload needed.", {
          sw: { on: chatOn, set: (on) => (ownChat ? set("chat", on ? "always" : "off") : setMany({ addChat: on, chat: on ? "always" : v.chat })) },
          state: (!ownChat ? "A chat window sits in the corner of your game." : v.chat === "lobby" ? "Players can talk while they wait." : "Players can talk in the lobby and during the game.") + (v.kidSafe ? " Kid-safe." : ""),
          body: () => [ownChat ? choice("chat", CHAT.filter(([k]) => k !== "off"), { hint: false }) : null,
            check("kidSafe", "Kid-safe chat: hide phone numbers, emails and usernames"),
            check("chatOpen", "Chat window starts open (otherwise a small bar to click)"),
            row("Slow mode", choice("slowMode", [[0, "Off"], [5, "5 s"], [10, "10 s"]]), "Time each player waits between two messages.")] }));
        // Teams
        if (uses("teams")) groups.push(group("teams", "Teams", "", { note: ignoredNote(S, "teamCount"), state: `${v.teamCount} teams, ${v.teamPick === "host" ? "the host decides" : "players choose"}${v.teamBalance ? ", same size" : ""}.`,
          body: () => [el("div", { class: "gs-inline" }, pick("teamCount", [2, 3, 4, 5, 6, 7, 8], (n) => `${n} teams`, S.caps.maxTeams), lock(S.caps.maxTeams < 8, "Up to 8 teams", "Up to 8 teams per game.")),
            el("div", { style: "margin-top:10px" }, choice("teamPick", PICK)), check("teamBalance", "Keep teams the same size")] }));
        // Rundenzeit
        if (uses("timer")) groups.push(group("round", "Round timer", "", { note: v.roundTime ? ignoredNote(S, "roundTime") : null, state: v.roundTime ? `Rounds last ${SECS(v.roundTime)}.` : "The game decides how long a round is.",
          body: () => [pick("roundTime", [0, 15, 30, 45, 60, 90, 120, 180], (n) => n ? SECS(n) : "The game decides"),
            el("small", { class: "gs-hint", textContent: "Used for timers your game starts without a time, and always for the timer called “round”." })] }));
        // Zugzeit
        if (uses("turns")) groups.push(group("turn", "Time limit per turn", "Players take as long as they need.", {
          sw: { on: v.turnTime > 0, set: (on) => set("turnTime", on ? 30 : 0) },
          state: `${SECS(v.turnTime)} per turn, then it's the next player's turn.`,
          body: () => [choice("turnTime", [[15, "15 s"], [30, "30 s"], [60, "1 min"], [120, "2 min"]])] }));
        // Bildschirme
        if (uses("screen")) groups.push(group("screens", "Big screens", "", { state: `Up to ${v.screens} big screen${v.screens > 1 ? "s" : ""} (TV, laptop) per lobby. They don't count as players.`,
          body: () => [el("div", { class: "gs-inline" }, choice("screens", [1, 2, 3, 4].filter((n) => n <= S.caps.maxScreens).map((n) => [n, String(n)])), lock(S.caps.maxScreens < 4, "Up to 4", "Up to 4 big screens per lobby."))] }));
      }
      // Bestenliste
      if (uses("leaderboard")) {
        const num = (key, ph) => { const i = el("input", { type: "number", id: "gs-" + key, placeholder: ph, value: v[key] == null ? "" : String(v[key]), style: "width:110px" });
          i.addEventListener("change", () => set(key, i.value === "" ? null : Number(i.value))); return i; };
        const scope = { game: "whole game", lobby: "each lobby", both: "each lobby and all time" }[v.lbScope];
        groups.push(group("leaderboard", "Leaderboard", "", { state: `Counts for the ${scope}${v.lbReset !== "never" ? `, starts fresh ${{ daily: "every day", weekly: "every week", monthly: "every month" }[v.lbReset]}` : ""}.`,
          body: () => [row("Counts for", choice("lbScope", SCOPE)),
            row("Best score is", choice("lbOrder", [["auto", "Game decides"], ["high", "Highest"], ["low", "Lowest"]]), v.lbOrder === "low" ? "For times: the fastest wins." : null),
            row("Start fresh", el("div", { class: "gs-inline" }, choice("lbReset", [["never", "Never"], ["daily", "Every day"], ["weekly", "Every week"], ["monthly", "Every month"]].filter(([r]) => S.caps.lbReset.includes(r))),
              lock(S.caps.lbReset.length < 4, "Daily, weekly, monthly", "Start the leaderboard fresh every day, week or month.")), v.lbReset !== "never" ? "New day starts at midnight UTC, weeks on Monday." : null),
            row("Allowed scores", el("div", { class: "gs-inline" }, el("span", { textContent: "From" }), num("lbMin", "no limit"), el("span", { textContent: "to" }), num("lbMax", "no limit")),
              "Scores outside this range are refused, which stops impossible ones."),
            row("Points per event", pointsEditor(),
              "Counted by the server: the game only reports events with lb.event(\"star\") and lb.submit() saves the server's count. Leave empty if the game sends its own score."),
            v.lbOrder !== "low" && !v.lbPoints ? row("Max points per second", el("div", { class: "gs-inline" }, num("lbRate", "no limit")),
              "Most points a player can earn per second of play. Faster scores are refused as impossible.") : null,
            el("p", { class: "muted small", textContent: "Scores are only saved from a running game, each one once. Scores come from players' browsers, so these checks make faking much harder but not impossible. Unusually high scores are marked under “Scores so far”, where you can remove single scores." }),
            row("On screen", choice("lbShow", [["manual", "When the game shows it"], ["always", "Always, in the corner"]])),
            boards ? row("Scores so far", boards) : null] }));
      }
      if (multi) {
        // Host-Rechte und Verbindungsabbruch: selten geändert, zugeklappt
        groups.push(group("host", "Host controls", "", { state: [v.hostKick ? "The host can remove players" : "The host can't remove players", hasChat() ? (v.hostMute ? "and mute them" : "or mute them") : ""].join(" ").trim() + ".",
          body: () => [check("hostKick", "Remove players"), hasChat() ? check("hostMute", "Mute players in the chat") : null] }));
        const allowed = S.caps.reconnect;
        groups.push(group("reconnect", "Dropping out", "", { state: `A player's spot is kept for ${SECS(v.reconnect)} after they lose connection.`,
          body: () => [el("div", { class: "gs-inline" }, choice("reconnect", [[20, "20 s"], [60, "1 min"], [300, "5 min"]].filter(([n]) => allowed.includes(n))),
            allowed.includes(300) ? null : UI.proLock("5 min", "Keep a player's spot for 5 minutes."))] }));
      }
      if (!parts.length && !groups.length) {
        box.replaceChildren(el("p", { class: "muted", id: "gsEmpty", textContent: "Singleplayer games have nothing to set up here. Want more? See the ideas below." }), ideas());
        return;
      }
      const save = el("button", { class: "btn primary", type: "button", id: "gsSave", textContent: "Save", disabled: !dirty.size });
      const reset = el("button", { class: "btn ghost", type: "button", id: "gsReset", textContent: "Reset to suggested", hidden: !S.saved.length && !dirty.size });
      save.addEventListener("click", () => store(save, v));
      reset.addEventListener("click", () => store(reset, null));
      box.replaceChildren(el("div", { class: "card gs" }, ...parts, groups.length ? el("div", { class: "gs-groups", id: "gsGroups" }, ...groups) : null,
        el("div", { class: "gs-actions" }, save, reset, el("span", { class: "muted small", textContent: dirty.size ? "Unsaved changes" : "" }))), ideas());
    }

    async function store(btn, values) {
      // Nur speichern, was der Ersteller angefasst hat oder schon gespeichert war (der Rest folgt weiter der Vorlage)
      const body = values === null ? null : Object.fromEntries([...new Set([...S.saved, ...dirty])].map((k) => [k, values[k]]));
      try {
        const saved = await api(`/api/games/${g.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: body }) });
        g = saved; S = saved.settings; v = JSON.parse(JSON.stringify(S.values)); dirty.clear(); render();
        UI.toast(values ? "Saved. New lobbies use these settings." : "Back to the suggested settings.");
      } catch (e) { UI.fail(btn, e.message); }
    }

    function ideas() {
      const list = (multi ? IDEAS.filter(([b]) => !uses(b)) : [SOLO_IDEA, ...IDEAS.filter(([b]) => b === "leaderboard" && !uses(b))]).slice(0, 4);
      if (!list.length) return el("span");
      return el("div", { class: "card gs-ideas", id: "gsIdeas" },
        el("div", { class: "sub", textContent: "Your game could also" }),
        el("p", { class: "muted small", textContent: "Copy a sentence into the AI chat where you made your game, then put the new version online." }),
        ...list.map(([b, title, prompt]) => el("div", { class: "gs-idea", "data-idea": b }, el("strong", { textContent: title }),
          el("button", { type: "button", class: "btn small", textContent: "Copy prompt", title: prompt, onclick: (e) => UI.copy(prompt, e.currentTarget, "Prompt") }))));
    }
    render();
  }

  global.GameSettings = { mount };
})(window);
