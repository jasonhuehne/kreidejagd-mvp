// Bausteine für die Verwaltung eines eigenen Spiels, gemeinsam für die Edit-Seite (/games/<adresse>/edit),
// das Dashboard (schlanke Karte) und die Spielseite (Quick Edit, Boost für eigene Spiele).
// ctx = { api(path, opts), limits (aus /api/me), reload() nach einer Änderung }
(function (global) {
  "use strict";
  const el = (...a) => UI.el(...a);
  const size = UI.size; // shared in ui.js
  const num = UI.num;
  const json = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const hoursLeft = (t) => { const h = Math.max(1, Math.round((t - Date.now()) / 3600000)); return h >= 48 ? `${Math.round(h / 24)} days` : `${h} h`; };
  const VIS_HINT = { public: "Everyone: listed on Discover, with a public game page.", unlisted: "Only people who have the link.", private: "Only people with the secret link." };

  // Sichtbarkeit: Privat ist Pro (Schloss direkt in der Auswahl), ein schon privates Spiel bleibt wählbar
  function visSelect(g, limits) {
    const sel = el("select", { class: "vis " + g.visibility, "aria-label": "Who can find it" },
      el("option", { value: "public", textContent: "Public" }), el("option", { value: "unlisted", textContent: "Link only" }),
      el("option", { value: "private", textContent: limits.privateGames || g.visibility === "private" ? "Private" : "🔒 Private · Pro", disabled: !(limits.privateGames || g.visibility === "private") }));
    if (UI.beta && !(limits.privateGames || g.visibility === "private")) sel.querySelector("option[value=private]").remove(); // Beta: keine Pro-Schlösser
    sel.value = g.visibility; sel.title = VIS_HINT[g.visibility] || "";
    return sel;
  }
  const visToast = (g, v) => v === "public" ? `“${g.title}” is now listed on Discover` : v === "private" ? `“${g.title}” is now private. Copy the new secret link to invite players.` : `“${g.title}” is now only for people with the link`;

  // Tags: Eingabe mit Enter oder Komma, × entfernt. Liefert { node, value() }
  function tagEditor(tags, max = 5) {
    let list = [...(tags || [])];
    const chips = el("span", { class: "gtags" });
    const input = el("input", { type: "text", class: "taginput", placeholder: "Add a tag, e.g. quiz", maxLength: 20, "aria-label": "Add a tag" });
    const draw = () => {
      chips.replaceChildren(...list.map((t) => el("span", { class: "gtag" }, t, el("button", { type: "button", class: "x", "aria-label": `Remove tag ${t}`, textContent: "×", onclick: () => { list = list.filter((x) => x !== t); draw(); } }))));
      input.hidden = list.length >= max;
    };
    const add = () => { const t = input.value.toLowerCase().replace(/^#/, "").replace(/,/g, " ").replace(/\s+/g, " ").trim(); if (t && !list.includes(t) && list.length < max) list.push(t); input.value = ""; draw(); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } else if (e.key === "Backspace" && !input.value && list.length) { list.pop(); draw(); } });
    input.addEventListener("blur", () => { if (input.value.trim()) add(); });
    draw();
    const put = (t) => { if (!list.includes(t) && list.length < max) list.push(t); draw(); };
    return { node: el("div", { class: "tagedit" }, chips, input), value: () => { if (input.value.trim()) add(); return list; }, put, has: (t) => list.includes(t) };
  }

  // Offene Game Jams: Hinweis unter den Tags mit Knopf, der den Jam-Tag einsetzt (Teilnahme nur während des Jams)
  let openJams = null;
  function jamHint(g, tagEd) {
    const box = el("span", { class: "qe-jam" });
    openJams = openJams || fetch("/api/jams").then((r) => (r.ok ? r.json() : { jams: [] })).then((d) => d.jams.filter((j) => j.phase === "open")).catch(() => []);
    openJams.then((list) => box.replaceChildren(...list.map((j) => {
      const joined = (g.tags || []).includes(j.tag);
      const btn = el("button", { type: "button", class: "btn small", textContent: `Add “${j.tag}”`, onclick: () => { tagEd.put(j.tag); btn.hidden = true; UI.toast(`Tag added. Save changes to join “${j.title}”.`, "info"); } });
      btn.hidden = joined || tagEd.has(j.tag);
      return el("span", { class: "small muted", style: "display:block;margin-top:6px" },
        joined ? "In the game jam " : "Game jam open: ", el("a", { href: "/jams/" + j.slug, textContent: j.title }),
        joined ? ". Remove the tag to leave." : (g.visibility === "public" ? ". Add the tag to join. " : ". Only public games can join."), g.visibility === "public" ? btn : null);
    })));
    return box;
  }

  // Quick Edit: Name, Sichtbarkeit, Beschreibung (auf der Edit-Seite zusätzlich Tags und Kommentare)
  // descInto: Beschreibung in ein eigenes Element setzen (Edit-Seite: links unter dem Titelbild wie auf der Spielseite);
  // gespeichert wird sie trotzdem mit "Save changes" im Formular
  function quickEdit(g, ctx, { tags = false, comments = false, visibility = true, onCancel, descInto = null } = {}) {
    const title = el("input", { type: "text", class: "qe-title", value: g.title, maxLength: 80, "aria-label": "Name", required: true });
    const vis = visibility ? visSelect(g, ctx.limits) : null;
    if (vis) vis.addEventListener("change", () => { vis.className = "vis " + vis.value; vis.title = VIS_HINT[vis.value]; });
    const desc = el("textarea", { class: "qe-desc", rows: 4, maxLength: 520, placeholder: "What is the game about? How do you play? (no links)", "aria-label": "Description" });
    desc.value = g.description || "";
    const count = el("span", { class: "count" }); const upd = () => { count.textContent = `${desc.value.trim().length} / 500`; }; upd(); desc.addEventListener("input", upd);
    const tagEd = tags ? tagEditor(g.tags) : null;
    const off = comments ? el("input", { type: "checkbox", class: "qe-coff", checked: !!g.commentsOff }) : null;
    const save = el("button", { class: "btn primary small", type: "submit", textContent: "Save changes" });
    const row = (label, field, hint) => el("label", { class: "qe-row" }, el("span", { class: "qe-l", textContent: label }), field, hint ? el("span", { class: "qe-h", textContent: hint }) : null);
    const descRow = row("Description", el("span", { class: "qe-desc-wrap" }, desc, count));
    if (descInto) {
      const hint = el("span", { class: "qe-h qe-unsaved", hidden: true, textContent: "Not saved yet: click “Save changes”." });
      desc.addEventListener("input", () => { hint.hidden = desc.value.trim() === (g.description || "").trim(); });
      desc.rows = 6;
      descInto.replaceChildren(el("div", { class: "quickedit" }, descRow, hint));
    }
    const form = el("form", { class: "quickedit" },
      row("Name", title),
      vis ? row("Who can find it", vis, "Public games are listed on Discover.") : null,
      descInto ? null : descRow,
      tagEd ? row("Tags", el("span", { class: "qe-tags" }, tagEd.node, jamHint(g, tagEd)), "Up to 5 words that describe the game, e.g. quiz, party, drawing.") : null,
      off ? el("label", { class: "qe-check" }, off, " Turn comments off") : null,
      el("div", { class: "qe-act" }, onCancel ? el("button", { class: "btn small ghost", type: "button", textContent: "Cancel", onclick: onCancel }) : null, save));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = {};
      if (title.value.trim() !== g.title) body.title = title.value.trim();
      if (vis && vis.value !== g.visibility) body.visibility = vis.value;
      if (desc.value.trim() !== (g.description || "").trim()) body.description = desc.value;
      if (tagEd) { const t = tagEd.value(); if (JSON.stringify(t) !== JSON.stringify(g.tags || [])) body.tags = t; }
      if (off && off.checked !== !!g.commentsOff) body.commentsOff = off.checked;
      if (!Object.keys(body).length) { UI.toast("Nothing changed", "info"); if (onCancel) onCancel(); return; }
      try {
        const saved = await UI.run(save, () => ctx.api(`/api/games/${g.id}`, json("PATCH", body)), { done: "Saved" });
        UI.toast(body.visibility ? visToast(saved, body.visibility) : "Saved");
        ctx.reload(saved);
      } catch {}
    });
    return form;
  }

  // Löschen mit 5-Sekunden-Countdown (Jason 2026-12-12)
  async function deleteGame(g, ctx) {
    if (!await UI.confirm(`Delete “${g.title}”? The link stops working, players are disconnected, and its page, likes, comments and leaderboards are gone. This can't be undone.`, { ok: "Delete game", danger: true, countdown: 5 })) return false;
    try { await ctx.api(`/api/games/${g.id}`, { method: "DELETE" }); UI.toast(`“${g.title}” deleted`); return true; }
    catch (err) { UI.fail(null, err.message); return false; }
  }

  // Boost auf Discover (Pro): Knopf, Hinweis auf laufenden Boost oder nächsten möglichen, Free: Schloss
  function boost(g, ctx, { small = true, menu = false } = {}) {
    const limits = ctx.limits, perks = limits.perks || {}, hours = limits.boostHours || 24;
    // Im Menü immer sichtbar (Jason 2026-12-12): Free = Pro-Hinweis beim Klick, laufender Boost = umlegen
    // Nicht boostbar (privat/ungelistet oder nicht online): Knopf bleibt sichtbar, aber ausgegraut mit Grund (sonst wirkt es kaputt)
    const vis = g.visibility === "unlisted" ? "unlisted" : "private";
    const blocked = g.visibility !== "public" ? { why: `“${g.title}” is ${vis}. Only public games can be boosted, because boosts show on Discover. Make it public first.`, short: "Public games only" }
      : g.status && g.status !== "active" ? { why: `“${g.title}” isn't online right now. Only online games can be boosted.`, short: "Game is offline" } : null;
    if (!perks.boost) return UI.proLock("Boost", `Put “${g.title}” at the top of Discover for ${hours} hours.`);
    if (g.boostedUntil && g.boostedUntil > Date.now() && !blocked) return menu ? el("span", { class: "menunote", role: "menuitem", textContent: `Boosted · ${hoursLeft(g.boostedUntil)} left` }) : boostedPill(g);
    const running = limits.boostActive && limits.boostActive.id !== g.id ? limits.boostActive : null;
    const b = UI.proMark(el("button", { type: "button", class: "btn boost" + (small ? " small" : "") + (blocked ? " blocked" : ""), role: menu ? "menuitem" : null, "aria-disabled": blocked ? "true" : null,
      title: blocked ? blocked.why : `Shows “${g.title}” at the top of Discover for ${hours} hours, marked as boosted. One boost at a time; you can move it to another game any time.`, textContent: running ? "Move boost here" : "Boost" }));
    if (blocked) b.append(el("span", { class: "why", textContent: blocked.short }));
    b.addEventListener("click", async () => {
      if (blocked) { UI.toast(blocked.why, "info"); return; }
      const q = running ? `Move your boost from “${running.title}” to “${g.title}”? It keeps running for the ${hoursLeft(running.until)} that are left, then ends as planned.`
        : `Boost “${g.title}”? It shows at the top of Discover for ${hours} hours, marked as boosted. You have one boost at a time and can move it to another game any time.`;
      if (!await UI.confirm(q, { ok: running ? "Move boost" : "Boost now" })) return;
      try {
        await ctx.api(`/api/games/${g.id}/boost`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ move: !!running }) });
        UI.toast(running ? `Boost moved to “${g.title}”` : `“${g.title}” is boosted on Discover for ${hours} hours`); ctx.reload();
      } catch (err) { UI.fail(null, err.message); }
    });
    return b;
  }

  // "Boosted" mit Hinweis beim Überfahren: wie lange noch, bis wann, in Pro enthalten (Jason 2026-12-12)
  const boostedPill = (g, short = false) => {
    if (!(g.boostedUntil && g.boostedUntil > Date.now())) return null;
    const end = new Date(g.boostedUntil).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const tip = el("span", { class: "tip", role: "tooltip" },
      el("strong", { textContent: `${hoursLeft(g.boostedUntil)} left` }), ` · until ${end}`, el("br"),
      "Shown at the top of Discover, marked as boosted.", ...(UI.beta ? [] : [el("br"), el("span", { class: "pro-badge", textContent: "Pro" }), " Included in your Pro plan"]));
    const pill = el("span", { class: "pill boosted hastip", tabindex: "0", "aria-label": `Boosted, ${hoursLeft(g.boostedUntil)} left, until ${end}.${UI.beta ? "" : " Included in Pro."}` }, short ? "Boosted" : `Boosted · ${hoursLeft(g.boostedUntil)} left`, tip);
    return pill;
  };

  // Warum ein Spiel offline ist, und Einspruch (einmal pro Entscheidung)
  function moderation(g, ctx) {
    const m = g.moderation;
    if (!m) return null;
    const WHY = { scan: "Our automatic check flagged something. A person looks at it soon, usually within a day.",
      reports: "Players reported it, so it's offline until a person from our team has looked at it.",
      team: g.status === "blocked" ? "Our team removed it because it breaks our guidelines." : "Our team is looking at it." };
    const box = el("div", { class: "notice warn modbox" },
      el("strong", { textContent: g.status === "blocked" ? "Why it was removed" : "Why it's offline" }), el("div", { class: "small", textContent: WHY[m.by] || WHY.team }),
      m.note ? el("div", { class: "small", textContent: "Note from our team: " + m.note }) : null);
    const a = m.appeal;
    if (a) box.append(el("div", { class: "small", style: "margin-top:6px", textContent: a.status === "open" ? `You appealed ${UI.ago(a.at)}. A person reads it and we email you the answer.`
      : a.status === "accepted" ? "Your appeal was accepted." : "Your appeal was declined." + (a.answer ? " " + a.answer : "") }));
    else if (m.canAppeal && m.by !== "scan") {
      const btn = el("button", { class: "btn small", type: "button", style: "margin-top:8px", textContent: "Appeal" });
      btn.addEventListener("click", async () => {
        const text = await UI.ask("Tell us why this decision is wrong. A person from our team reads it. You can appeal once per decision.", { placeholder: "e.g. The flagged word is the name of a character in my game.", ok: "Send appeal", multiline: true });
        if (text == null) return;
        try { await UI.run(btn, () => ctx.api(`/api/games/${g.id}/appeal`, json("POST", { text })), { toast: "Appeal sent. We'll email you the answer." }); ctx.reload(); } catch {}
      });
      box.append(btn);
    }
    return box;
  }

  // Dateien einzeln: öffnen, ersetzen, löschen, hinzufügen (setzt sofort eine neue Version online)
  function files(g, ctx) {
    const box = el("div", { class: "filebox" }, el("p", { class: "muted small", textContent: "Loading…" }));
    const base = g.url.endsWith("/") ? g.url : g.url + "/";
    const asFiles = async (list, at) => { const out = []; for (const f of list) out.push({ path: at || f.name, content: await Upload.toBase64(f), encoding: "base64" }); return out; };
    const put = async (payload, msg) => {
      try { await ctx.api(`/api/games/${g.id}?merge=1`, json("PUT", payload)); UI.toast(msg); ctx.reload(); } catch (err) { UI.fail(null, err.message); }
    };
    ctx.api(`/api/games/${g.id}`).then((d) => {
      const list = [...(d.files || [])].sort((a, b) => (a.path === "index.html" ? -1 : b.path === "index.html" ? 1 : a.path.localeCompare(b.path)));
      const add = el("label", { class: "btn small" }, "Add files", el("input", { type: "file", multiple: true, hidden: true }));
      add.querySelector("input").addEventListener("change", async (e) => { const fs = [...e.target.files]; e.target.value = ""; if (fs.length) put({ files: await asFiles(fs) }, `${UI.plural(fs.length, "file", "files")} added`); });
      box.replaceChildren(el("table", { class: "ftable" }, ...list.map((f) => {
        const rep = el("label", { class: "btn small ghost", title: "Upload a file to use instead" }, "Replace", el("input", { type: "file", hidden: true }));
        rep.querySelector("input").addEventListener("change", async (e) => { const x = e.target.files[0]; e.target.value = ""; if (x) put({ files: await asFiles([x], f.path) }, `${f.path} replaced`); });
        const del = f.path === "index.html" ? null : el("button", { type: "button", class: "btn small ghost danger", textContent: "Delete", onclick: async () => {
          if (await UI.confirm(`Delete ${f.path}? The game goes online without it right away.`, { ok: "Delete file", danger: true })) put({ files: [], removeFiles: [f.path] }, `${f.path} deleted`); } });
        return el("tr", {}, el("td", { class: "mono", textContent: f.path }), el("td", { class: "muted", textContent: size(f.bytes) }),
          el("td", { class: "act" }, el("a", { class: "btn small ghost", href: base + f.path.split("/").map(encodeURIComponent).join("/"), target: "_blank", rel: "noopener", textContent: "Open" }), rep, del));
      })), el("div", { class: "row" }, add));
    }).catch((err) => box.replaceChildren(err.message));
    return box;
  }

  // Eigene Adresse (Pro)
  function address(g, ctx) {
    const limits = ctx.limits, box = el("div", { class: "addr" });
    const b = limits.addressBase || { before: "/g/", after: "/" };
    const before = b.before.startsWith("/") ? location.origin + b.before : b.before;
    const btn = (text, cls, on) => el("button", { type: "button", class: "btn small " + cls, textContent: text, onclick: on });
    const save = async (addr, button) => {
      const put = () => ctx.api(`/api/games/${g.id}/address`, json("PUT", { address: addr }));
      try {
        const r = await (button ? UI.run(button, put, { done: "Saved" }) : put());
        UI.toast(addr ? `Address saved. Your game is now at ${(r.url || "").replace(/^https?:\/\//, "")}` : "Back to the random link. Links with the old address no longer work.");
        ctx.reload();
      } catch (err) { const e = box.querySelector(".err") || box.appendChild(el("span", { class: "err" })); e.textContent = err.message; }
    };
    const show = () => {
      const kids = [el("span", { class: "pre", style: "flex-basis:100%", textContent: g.address ? g.address : "Random: " + g.id })];
      if (g.oldAddresses && g.oldAddresses.length) kids.push(el("span", { class: "muted small", style: "flex-basis:100%", textContent: `Old links no longer work: ${g.oldAddresses.join(", ")} (kept reserved for you)` }));
      if (limits.customAddress) kids.push(btn(g.address ? "Change address" : "Choose your own address", "", edit));
      else kids.push(UI.proLock("Own address", "Use my-game instead of a random link."));
      if (g.address) kids.push(btn("Use random link", "ghost", async () => { if (await UI.confirm(`Remove the address “${g.address}”? Links with this address stop working; the random link works again.`, { ok: "Use random link" })) save(null); }));
      box.replaceChildren(...kids.filter(Boolean));
    };
    const edit = () => {
      const input = el("input", { value: g.address || "", placeholder: "my-game", maxLength: (limits.addressPattern || {}).max || 30, "aria-label": "Address" });
      input.addEventListener("input", () => { input.value = input.value.toLowerCase().replace(/[^a-z0-9-]/g, ""); });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(input.value, saveBtn); if (e.key === "Escape") show(); });
      const saveBtn = btn("Save", "primary", () => save(input.value, saveBtn));
      box.replaceChildren(el("span", { class: "pre", textContent: before }), input, el("span", { class: "pre", textContent: b.after }), saveBtn, btn("Cancel", "ghost", show),
        el("span", { class: "muted small", style: "flex-basis:100%", textContent: "3 to 30 characters: a-z, 0-9 and hyphens. Links with the old address stop working; the random link always works." }));
      input.focus();
    };
    show();
    return box;
  }

  // Privat: neuer geheimer Link (alter gilt sofort nicht mehr)
  function secretLink(g, ctx) {
    return el("button", { class: "btn small", type: "button", textContent: "New secret link", title: "The current link stops working right away", onclick: async () => {
      if (!(await UI.confirm(`Make a new secret link for “${g.title}”? The current link stops working right away and players in it are disconnected.`, { ok: "New link" }))) return;
      try { await ctx.api(`/api/games/${g.id}/access-key`, { method: "POST" }); UI.toast("New secret link ready. Copy it to invite players."); ctx.reload(); } catch (e) { UI.fail(null, e.message); }
    } });
  }

  // Bestenlisten mit Zurücksetzen
  function boards(g, ctx) {
    const panel = el("div", { class: "lbpanel small muted", textContent: "Loading…" });
    const draw = (d) => {
      if (!d.leaderboards.length) { panel.textContent = "No scores yet."; return; }
      panel.classList.remove("muted");
      panel.replaceChildren(...d.leaderboards.map((b) => el("div", { class: "lb" },
        el("div", { class: "lbhead" }, el("strong", { textContent: b.board }),
          el("span", { class: "muted small", textContent: `${UI.beta ? UI.plural(b.count, "player", "players") : `${b.count} of ${num(d.limits.maxEntries)} players`} · ${b.order === "asc" ? "lowest" : "highest"} wins` }),
          el("button", { class: "btn small ghost danger", type: "button", textContent: "Reset", onclick: async () => {
            if (!await UI.confirm(`Reset the leaderboard “${b.board}” of “${g.title}”? All scores are deleted.`, { ok: "Reset scores", danger: true })) return;
            try { await ctx.api(`/api/games/${g.id}/leaderboards/${encodeURIComponent(b.board)}`, { method: "DELETE" }); UI.toast(`Leaderboard “${b.board}” reset`); }
            catch (err) { return UI.fail(null, err.message); }
            draw(await ctx.api(`/api/games/${g.id}/leaderboards`));
          } })),
        b.flagged ? el("div", { class: "small lbflag-note", textContent: `${UI.plural(b.flagged, "score looks", "scores look")} unusually ${b.order === "asc" ? "low" : "high"}. Remove it if it's fake.` }) : null,
        el("ol", {}, ...b.entries.slice(0, 10).map((e) => el("li", { class: e.flag ? "lbflag" : "" },
          el("span", { textContent: e.name }),
          e.flag ? el("span", { class: "pill warn", textContent: "Suspicious", title: "Much better than the other scores" }) : null,
          el("button", { class: "btn small ghost danger lbdel", type: "button", textContent: "Remove", "aria-label": `Remove the score of ${e.name}`, onclick: async () => {
            if (!await UI.confirm(`Remove the score of “${e.name}” (${e.score}) from “${b.board}”?`, { ok: "Remove score", danger: true })) return;
            try { await ctx.api(`/api/games/${g.id}/leaderboards/${encodeURIComponent(b.board)}/entries/${encodeURIComponent(e.key)}`, { method: "DELETE" }); UI.toast(`Score of “${e.name}” removed`); }
            catch (err) { return UI.fail(null, err.message); }
            draw(await ctx.api(`/api/games/${g.id}/leaderboards`));
          } }),
          el("span", { class: "mono", textContent: String(e.score) })))))));
    };
    ctx.api(`/api/games/${g.id}/leaderboards`).then(draw).catch((err) => { panel.textContent = err.message; });
    return panel;
  }

  // Statistik (Pro) als Liniengraph
  function stats(g, ctx) {
    const panel = el("div", { class: "statpanel small muted" });
    if (!(ctx.limits.perks || {}).stats) { const lock = UI.proLock("Stats", "Plays per day, peak players and play time for the last 30 days."); panel.replaceChildren(...(lock ? [lock] : [])); return panel; }
    panel.textContent = "Loading…";
    ctx.api(`/api/games/${g.id}/stats`).then((d) => {
      const t = d.totals, mp = g.type !== "singleplayer";
      panel.classList.remove("muted");
      const stat = (n, label) => el("div", {}, el("b", { textContent: n }), " " + label);
      panel.replaceChildren(chart(d.days, mp), el("div", { class: "statnums" }, stat(num(t.plays7), "plays, 7 days"), stat(num(t.plays30), "plays, 30 days"),
        mp ? stat(num(t.peak30), "peak players") : null, mp ? stat(t.avgMinutes + " min", "per player") : null));
    }).catch((err) => { panel.textContent = err.message; });
    return panel;
  }
  function chart(days, mp) {
    const W = 300, H = 120, L = 26, B = 18, T = 6, n = days.length;
    const max = Math.max(4, ...days.map((d) => Math.max(d.plays, mp ? d.peak : 0)));
    const top = Math.ceil(max / 4) * 4;
    const x = (i) => L + i * (W - L) / (n - 1), y = (v) => T + (H - T - B) * (1 - v / top);
    const NS = "http://www.w3.org/2000/svg", svg = (tag, a = {}) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
    const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Plays per day, last 30 days" });
    for (const v of [0, top / 2, top]) { root.append(svg("line", { class: "grid", x1: L, x2: W, y1: y(v), y2: y(v) })); const tx = svg("text", { class: "axis", x: L - 5, y: y(v) + 4, "text-anchor": "end" }); tx.textContent = v; root.append(tx); }
    const fmt = (s) => new Date(s + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric" });
    [[0, "start"], [n - 1, "end"]].forEach(([i, a]) => { const tx = svg("text", { class: "axis", x: x(i), y: H - 3, "text-anchor": a }); tx.textContent = i === n - 1 ? "Today" : fmt(days[i].day); root.append(tx); });
    const pts = (k) => days.map((d, i) => `${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join(" ");
    root.append(svg("polygon", { class: "area", points: `${L},${y(0)} ${pts("plays")} ${W},${y(0)}` }), svg("polyline", { class: "line", points: pts("plays") }));
    if (mp) root.append(svg("polyline", { class: "peak", points: pts("peak") }));
    days.forEach((d, i) => { const r = svg("rect", { class: "hit", x: x(i) - (W - L) / (n - 1) / 2, y: T, width: (W - L) / (n - 1), height: H - T - B });
      const tt = svg("title"); tt.textContent = `${fmt(d.day)}: ${UI.plural(d.plays, "play", "plays")}` + (mp ? `, up to ${d.peak} playing at once` : ""); r.append(tt); root.append(r); });
    return el("div", { class: "chart" }, el("div", { class: "key" }, el("span", {}, el("i"), "Plays per day"), mp ? el("span", {}, el("i", { class: "pk" }), "Peak players") : null), root);
  }

  global.GameTools = { boostedPill, visSelect, visToast, tagEditor, quickEdit, deleteGame, boost, moderation, files, address, secretLink, boards, stats, size, num };
})(window);
