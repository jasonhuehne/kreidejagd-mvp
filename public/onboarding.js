// Onboarding as an overlay on top of the dashboard (Jason 2026-12-13), not a page of its own.
// Short steps one after another, the mascot talks along. Skippable at any time ("Skip for now", ×, Esc),
// and back any time via "Continue setup" on the dashboard or "Welcome tour" in the footer (/dashboard?welcome=start).
// Steps and their state come from the server (lib/onboarding.js). In the beta there is no "What's free" step.
(function (global) {
  "use strict";
  const el = UI.el;
  const H = { "x-requested-with": "app" };
  const SITE = document.title.split("–").pop().trim() || "Hostjam";
  const TITLES = { name: "Your name", ai: "Connect your AI", game: "First game", plan: "What's free" };

  let dlg = null, me = null, ob = null, idx = 0, poll = null, opts = {};
  const $ = (s) => dlg.querySelector(s);

  async function api(path, o = {}) {
    const r = await fetch(path, { ...o, headers: { ...H, ...(o.headers || {}) } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || "That didn't work. Please try again."), { status: r.status });
    return d;
  }
  const post = (body) => api("/api/onboarding", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  function build() {
    dlg = el("dialog", { class: "ob-dlg", id: "onboarding" });
    dlg.setAttribute("aria-labelledby", "obTitle");
    dlg.append(
      el("div", { class: "obtop" },
        el("span", { class: "count", id: "obCount" }),
        el("div", { class: "dots", id: "obDots", "aria-label": "Steps" }),
        el("span", { class: "spacer" }),
        el("button", { class: "btn ghost small", type: "button", id: "obSkip", textContent: "Skip for now", onclick: (e) => skip(e.currentTarget) }),
        el("button", { class: "ob-x", type: "button", id: "obClose", "aria-label": "Close", title: "Close (you can come back any time)", textContent: "×", onclick: () => skip() })),
      el("div", { class: "stage" },
        el("div", { class: "side" }, el("img", { id: "obBuddy", src: "/img/mascot-wave.svg", alt: "" })),
        el("div", { id: "obStep", "aria-live": "polite" })));
    // Esc = skip for now (the dashboard card stays, so nothing is lost)
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); skip(); });
    document.body.append(dlg);
  }

  function face(name, hop) {
    const b = $("#obBuddy");
    b.src = `/img/mascot-${name}.svg`;
    if (hop) { b.classList.remove("hop"); void b.offsetWidth; b.classList.add("hop"); }
  }
  function markDone(step) {
    if (ob.steps[step]) return;
    ob.steps[step] = true; ob.doneCount++;
    renderDots();
  }
  function renderDots() {
    $("#obCount").textContent = `Step ${idx + 1} of ${ob.order.length}`;
    $("#obDots").replaceChildren(...ob.order.map((s, i) => {
      const b = el("button", { type: "button", class: (ob.steps[s] ? "done " : "") + (i === idx ? "here" : ""), title: TITLES[s] + (ob.steps[s] ? " (done)" : "") });
      b.setAttribute("aria-label", `Step ${i + 1}: ${TITLES[s]}${ob.steps[s] ? ", done" : ""}`);
      if (i === idx) b.setAttribute("aria-current", "step");
      b.onclick = () => go(i);
      return b;
    }));
  }
  function go(i) {
    clearInterval(poll); poll = null;
    idx = Math.max(0, Math.min(ob.order.length - 1, i));
    renderDots();
    const box = $("#obStep");
    box.replaceChildren(STEPS[ob.order[idx]]());
    box.firstChild.classList.add("step");
    dlg.scrollTop = 0;
    const f = box.querySelector("input, .tabs button"); if (f && innerWidth > 720) f.focus({ preventScroll: true });
  }
  const next = () => idx < ob.order.length - 1 ? go(idx + 1) : finish();
  function nav(primaryLabel, onPrimary, { later = true } = {}) {
    const row = el("div", { class: "nav" });
    if (idx > 0) row.append(el("button", { type: "button", class: "btn ghost", textContent: "← Back", onclick: () => go(idx - 1) }));
    row.append(el("span", { class: "spacer" }));
    if (later) row.append(el("button", { type: "button", class: "btn ghost", id: "later", textContent: "I'll do this later", onclick: next }));
    const p = el("button", { type: "button", class: "btn primary big", id: "next", textContent: idx === ob.order.length - 1 && primaryLabel === "Next" ? "Done" : primaryLabel });
    p.onclick = () => onPrimary(p);
    row.append(p);
    return row;
  }
  const say = (text) => el("p", { class: "bubble", textContent: text });
  const h1 = (text) => el("h1", { id: "obTitle", textContent: text });

  const STEPS = {};

  // ---------- Your name (same field as the public profile) ----------
  function suggest() {
    const base = (me.email.split("@")[0] || "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20);
    return base.length >= 3 && !/^\d+$/.test(base) ? base : "";
  }
  STEPS.name = () => {
    face("wave");
    const input = el("input", { type: "text", id: "handle", maxLength: 20, autocomplete: "nickname", spellcheck: false, value: me.handle || suggest(), placeholder: "your_name" });
    input.setAttribute("aria-label", "Your name");
    const hint = el("div", { class: "hint", id: "handleHint" });
    const page = () => { hint.className = "hint"; hint.textContent = input.value ? `Your page: ${location.host}/u/${input.value}` : "3 to 20 letters, numbers or _"; };
    input.addEventListener("input", () => { input.value = input.value.toLowerCase().replace(/[^a-z0-9_]/g, ""); page(); });
    page();
    const save = async (btn) => {
      if (input.value === me.handle) return next();
      UI.busy(btn, true);
      try {
        await api("/api/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: input.value }) });
        me.handle = input.value; markDone("name"); UI.busy(btn, false); UI.done(btn, "Saved"); face("cheer", true);
        UI.toast(`Nice to meet you, ${input.value}!`);
        setTimeout(next, 650);
      } catch (e) { UI.busy(btn, false); hint.className = "hint err"; hint.textContent = e.message; UI.fail(btn, e.message); input.focus(); }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") $("#next").click(); });
    return el("div", {},
      say("Hi! I'll help you get your first game online. It only takes a minute."),
      h1("What should we call you?"),
      el("p", { class: "muted", textContent: "Other players see this name on your games and comments. You can change it later." }),
      el("div", { class: "handle" }, el("span", { textContent: "@" }), input), hint,
      nav("Save and continue", save));
  };

  // ---------- Connect the AI app (connector) ----------
  const strong = (t) => el("strong", { textContent: t });
  const APPS = {
    claude: { label: "Claude", steps: () => [
      ["Open ", strong("claude.ai"), " and go to ", strong("Customize → Connectors"), "."],
      ["Click ", strong("Add"), ", then ", strong("Add custom connector"), ". Paste the address below and name it ", strong(SITE), "."],
      ["Click ", strong("Continue"), ", ", strong("Add"), " and ", strong("Connect"), ", and sign in with this email."],
    ], note: "Works on the free Claude plan too (one custom connector there)." },
    chatgpt: { label: "ChatGPT", steps: () => [
      ["Open ", strong("chatgpt.com/plugins"), " in your browser."],
      ["Click ", strong("+"), ", then ", strong("Add custom MCP server"), ". Name it ", strong(SITE), " and paste the address below as the server URL."],
      ["Choose ", strong("OAuth"), ", create it, install it and sign in with this email."],
    ], note: "Custom connectors aren't available on every ChatGPT plan. If you can't find the button, use the skill below." },
    other: { label: "Other AI", steps: () => [
      ["Look for ", strong("Connectors"), ", ", strong("Apps"), " or ", strong("MCP"), " in your AI app's settings."],
      ["Add a custom connector named ", strong(SITE), " and paste the address below."],
      ["Connect and sign in with this email."],
    ], note: "Gemini supports this only in some countries so far." },
  };
  let appTab = /chatgpt/i.test(document.referrer) ? "chatgpt" : "claude";
  STEPS.ai = () => {
    face(ob.steps.ai ? "cheer" : "wave");
    const url = location.origin + "/mcp";
    const howBox = el("div");
    const tabs = el("div", { class: "tabs", role: "tablist" });
    const showTab = (k) => {
      appTab = k;
      for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.k === k));
      const a = APPS[k];
      howBox.replaceChildren(el("ol", { class: "how" }, ...a.steps().map((s) => el("li", {}, ...s))), el("p", { class: "hint", textContent: a.note }));
    };
    for (const k of Object.keys(APPS)) { const b = el("button", { type: "button", role: "tab", textContent: APPS[k].label, onclick: () => showTab(k) }); b.dataset.k = k; tabs.append(b); }
    showTab(appTab);
    const copyBtn = el("button", { type: "button", class: "btn small primary", id: "copyMcp", textContent: "Copy" });
    copyBtn.onclick = () => UI.copy(url, copyBtn, "Address");
    const status = el("div", { id: "aiStatus" });
    const renderStatus = (apps) => {
      if (apps && apps.length) {
        status.replaceChildren(el("div", { class: "ok-line", textContent: `Connected with ${apps[0].name}. From now on, just say “put it online” in your chat.` }));
        const was = ob.steps.ai; markDone("ai");
        if (!was) { face("cheer", true); UI.toast(`${apps[0].name} is connected!`); const n = $("#next"); if (n) n.textContent = "Continue"; }
      } else if (ob.steps.ai) status.replaceChildren(el("div", { class: "ok-line", textContent: "You're connected with a personal key. You can still add your AI app here." }));
      else status.replaceChildren(el("div", { class: "wait", textContent: "Waiting for your AI to connect…" }));
    };
    const check = () => api("/api/oauth/grants").then((d) => renderStatus(d.apps)).catch(() => {});
    renderStatus(null); check();
    poll = setInterval(check, 3000);
    return el("div", {},
      say("Connect your AI once. After that you never have to upload anything yourself."),
      h1("Connect your AI"),
      tabs, howBox,
      el("div", { class: "copybox" }, el("code", { textContent: url, id: "mcpUrl" }), copyBtn),
      status,
      el("p", { class: "alt" }, "No connectors in your app? ", el("a", { href: "/SKILL.md", download: "SKILL.md", textContent: "Download the skill" }),
        " and add it to your AI. It knows how to build games for " + SITE + " and you upload them in the next step."),
      nav(ob.steps.ai ? "Continue" : "Next", next));
  };

  // ---------- First game online ----------
  STEPS.game = () => {
    face("wave");
    const prompt = `Put my game online with ${SITE}.`;
    const copyBtn = el("button", { type: "button", class: "btn small primary", id: "copyPrompt", textContent: "Copy" });
    copyBtn.onclick = () => UI.copy(prompt, copyBtn, "Sentence");
    const file = el("input", { type: "file", id: "obFile", accept: ".html,.htm,.zip,text/html,application/zip", hidden: true });
    const folder = el("input", { type: "file", id: "obFolder", hidden: true, multiple: true }); folder.setAttribute("webkitdirectory", "");
    const msg = el("div", { id: "gameMsg" });
    const drop = el("div", { class: "drop", id: "obDrop" }, el("img", { src: "/img/icon-paste.svg", alt: "" }),
      el("span", {}, strong("Drop your game here"), el("br"),
        el("span", { class: "muted small" }, el("button", { type: "button", class: "pick", textContent: "choose file", onclick: () => file.click() }), " or ",
          el("button", { type: "button", class: "pick", textContent: "choose folder", onclick: () => folder.click() }), " · HTML, ZIP or a folder with index.html")),
      file, folder);
    const result = el("div", { id: "won" });
    const showGame = (g, fresh) => {
      markDone("game");
      const review = g.status === "review";
      result.replaceChildren(el("div", { class: "won" }, el("img", { class: "th", src: g.cover || UI.thumb(g.id), alt: "" }),
        el("div", { style: "flex:1;min-width:0" }, el("div", { class: "t", textContent: review ? `“${g.title}” is waiting for a quick check` : `“${g.title}” is online!` }),
          el("a", { class: "l", href: g.url, target: "_blank", rel: "noopener", textContent: g.url })),
        el("button", { type: "button", class: "btn small", textContent: "Copy link", onclick: (e) => UI.copy(g.url, e.currentTarget) })),
        // Vor dem Teilen mit mehreren Spielern ausprobieren (die Chat-Vorschau spielt nur allein)
        g.type === "multiplayer" && !review ? el("p", { class: "hint" }, "Try it with several players first: ",
          el("a", { href: `/test/${g.address || g.id}?players=3`, target: "_blank", rel: "noopener", textContent: "Test with 3 players" }), ".") : "");
      if (fresh) { face("cheer", true); if (!review) UI.toast(`“${g.title}” is online! Send the link to your friends.`); if (opts.onChange) opts.onChange(); }
      const n = $("#next"); if (n && n.textContent === "Next") n.textContent = "Continue";
    };
    const upload = async (picked) => {
      if (!picked.length) return;
      msg.replaceChildren(el("div", { class: "notice", textContent: picked.length === 1 ? `Uploading “${picked[0].file.name}” …` : `Uploading ${picked.length} files …` }));
      try { const g = await Upload.send("/api/games", "POST", picked, me.limits, api); msg.replaceChildren(); showGame(g, true); }
      catch (e) { msg.replaceChildren(el("div", { class: "notice err", textContent: e.message })); UI.fail(null, e.message); }
    };
    file.onchange = () => { upload(Upload.pickedFrom(file)); file.value = ""; };
    folder.onchange = () => { upload(Upload.pickedFrom(folder)); folder.value = ""; };
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", async (e) => upload(await Upload.droppedFiles(e.dataTransfer)));
    // A game published from the chat shows up here by itself
    let known = null;
    const check = () => api("/api/games").then(({ games }) => {
      if (known === null) { known = new Set(games.map((g) => g.id)); if (games.length) showGame(games[0], false); return; }
      const added = games.find((g) => !known.has(g.id));
      if (added) { known.add(added.id); showGame(added, true); }
    }).catch(() => {});
    check(); poll = setInterval(check, 4000);
    return el("div", {},
      say(ob.steps.ai ? "Made a game in your chat? Send this sentence there and I'll put it online." : "Got a game file? Drop it here. Or, if your AI is connected, just ask it."),
      h1("Put your first game online"),
      el("p", { class: "muted", textContent: "Say this in the chat where you made your game:" }),
      el("div", { class: "copybox prompt" }, el("code", { textContent: prompt, id: "prompt" }), copyBtn),
      el("div", { class: "or", textContent: "or upload it yourself" }),
      drop, msg, result,
      el("p", { class: "alt", textContent: "No game yet? No problem. Ask your AI for “a small multiplayer party game” and come back." }),
      // Grenzen früh zeigen (Jasons KI-Test 2026-12-14): nicht erst im Chat merken, dass ein Shooter nicht geht
      el("p", { class: "alt", id: "goodToKnow", textContent: "Good to know: party, quiz, card and turn-based games work best. Fast shooters or racing games don't. Games can't save progress between visits, and new games are shared by link only until you make them public." }),
      newsletterBox(),
      nav("Next", next));
  };

  // ---------- What's free (only outside the beta) ----------
  STEPS.plan = () => {
    face("cheer");
    post({ action: "seen", step: "plan" }).then((s) => { ob = s; renderDots(); }).catch(() => {});
    const l = me.limits, pro = l.plan === "pro";
    const gb = (b) => b >= 1073741824 ? Math.round(b / 1073741824) + " GB" : Math.round(b / 1048576) + " MB";
    return el("div", {},
      say(pro ? "You're on Pro. Here's what you have." : "Everything here is free to start. Players never pay and never need an account."),
      h1(pro ? "Your Pro plan" : "What's free"),
      el("div", { class: "tiles", id: "tiles" },
        el("div", { class: "tile" }, el("i"), el("b", { textContent: String(l.maxGames) }), el("span", { textContent: `games, ${gb(l.maxAccountBytes)} space` })),
        el("div", { class: "tile" }, el("i"), el("b", { textContent: String(l.maxPlayersPerRoom) }), el("span", { textContent: "players per lobby" })),
        el("div", { class: "tile" }, el("i"), el("b", { textContent: String(l.leaderboards) }), el("span", { textContent: l.leaderboards === 1 ? "leaderboard per game" : "leaderboards per game" }))),
      el("p", { class: "muted" }, pro ? "" : `Free games show a small “Hosted with ${SITE}” bar. Pro gives you more lobbies, bigger games, private games and your own address. `,
        el("a", { href: "/#pricing", textContent: "Compare plans" })),
      nav("Go to my dashboard", finish, { later: false }));
  };

  // Newsletter: off unless the person ticks it (opt-in), saved right away
  function newsletterBox() {
    const box = el("input", { type: "checkbox", id: "newsletter", checked: !!me.newsletter });
    box.onchange = async () => {
      const on = box.checked;
      try {
        await api("/api/me/email", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ newsletter: on, via: "onboarding" }) });
        me.newsletter = on;
        UI.toast(on ? "You'll get our updates by email. Unsubscribe anytime." : "No update emails. You can switch them on later.");
      } catch (e) { box.checked = !on; UI.fail(null, e.message); }
    };
    return el("label", { class: "news" }, box, el("span", {}, strong("Send me updates by email"),
      el("span", { class: "muted small", textContent: " New features and tips, about once a month. Unsubscribe with one click." })));
  }

  function close(state, text) {
    clearInterval(poll); poll = null;
    if (dlg.open) dlg.close();
    if (text) UI.toast(text, "info");
    if (opts.onClose) opts.onClose(state);
  }
  async function finish(btn) {
    if (btn) UI.busy(btn, true);
    const s = await post({ action: "finish" }).catch(() => ob);
    if (btn) UI.busy(btn, false);
    close(s, ob.doneCount >= ob.total ? "You're all set. Have fun!" : "Welcome aboard! You can finish setup from here anytime.");
  }
  async function skip(btn) {
    if (btn) UI.busy(btn, true);
    const s = await post({ action: "skip" }).catch(() => ob);
    if (btn) UI.busy(btn, false);
    close(s, "No problem. You can finish setup from your dashboard anytime.");
  }

  // open({ me, step, onClose(state), onChange() }): step = name of a step, "start" (from the beginning) or empty (first open step)
  async function open(o = {}) {
    opts = o;
    me = o.me || await api("/api/me");
    if (!dlg) build();
    ob = await post({ action: "restart" }).catch(() => me.onboarding); // opened again: the dashboard card comes back until everything is done
    if (!ob || !ob.order || !ob.order.length) return;
    const first = ob.order.findIndex((s) => !ob.steps[s]);
    const want = o.step;
    if (!dlg.open) dlg.showModal();
    go(want === "start" ? 0 : ob.order.includes(want) ? ob.order.indexOf(want) : first < 0 ? 0 : first);
  }

  global.Onboarding = { open };
})(window);
