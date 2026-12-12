// Plan comparison (Free vs Pro) shared by the dashboard and the account page. Values come from /api/me (lib/limits.js).
(function (global) {
  "use strict";
  const MB = 1048576;
  const size = (b) => b >= MB ? (b / MB).toFixed(b >= 100 * MB ? 0 : 1).replace(/\.0$/, "") + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";
  const big = (b) => b >= 1024 * MB ? (b / 1024 / MB).toFixed(0) + " GB" : size(b);
  const num = (n) => Number(n || 0).toLocaleString("en-US");
  const yes = (v) => (v ? "✓" : "–");

  function rows(p) {
    return [
      ["Price", "Free", (p.prices || {}).monthly || "Pro"],
      ["Games", num(p.free.maxGames), num(p.pro.maxGames)],
      ["Storage", big(p.free.maxAccountBytes), big(p.pro.maxAccountBytes)],
      ["Size per multiplayer game", size(p.free.maxGameBytes), size(p.pro.maxGameBytes)],
      ["Size per singleplayer game", size(p.free.spMaxGameBytes || p.free.maxGameBytes), size(p.pro.spMaxGameBytes || p.pro.maxGameBytes)],
      ["Lobbies per game at once", p.free.maxRoomsPerGame, p.pro.maxRoomsPerGame],
      ["Players per lobby", p.free.maxPlayersPerRoom, p.pro.maxPlayersPerRoom],
      ["Leaderboards per game", p.free.leaderboards, p.pro.leaderboards],
      ["Scores per leaderboard", num(p.free.leaderboardEntries), num(p.pro.leaderboardEntries)],
      ["Own address (my-game.…)", yes(p.free.customAddress), yes(p.pro.customAddress)],
      ["Private games (secret link)", yes(p.free.privateGames), yes(p.pro.privateGames)],
      ["Without “Hosted with” footer", "–", "✓"],
      ["Boost a game on Discover (24 h, move it any time)", yes(p.free.boost), yes(p.pro.boost)],
      ["Stats per game (30 days)", yes(p.free.stats), yes(p.pro.stats)],
      ["PRO badge on your profile and games", yes(p.free.badge), yes(p.pro.badge)],
      ["Hide “Make your own” in your games", yes(p.free.hideMakeYourOwn), yes(p.pro.hideMakeYourOwn)],
    ];
  }

  // <table> with the current plan's column highlighted
  function table(limits) {
    const el = UI.el;
    const p = limits && limits.plans && { ...limits.plans, prices: limits.prices }; if (!p) return el("table");
    const cur = limits.plan === "pro" ? 2 : 1;
    const all = rows(p);
    return el("table", { class: "plantable" },
      el("tr", {}, ...["", "Free", "Pro"].map((t, i) => t ? el("th", { textContent: t, class: i === cur ? "cur" : "" }) : el("th", {}, el("span", { class: "sr-only", textContent: "Feature" })))),
      ...all.map((r, ri) => el("tr", {}, ...r.map((t, i) => el("td", { textContent: String(t), class: [i === cur ? "cur" : "", ri === 0 && i ? "price" : ""].join(" ").trim() })))));
  }

  // Modal with the comparison (opened by locked Pro features and "See Pro")
  let dlg;
  function open(limits) {
    const el = UI.el;
    if (!dlg) {
      const close = el("button", { class: "btn ghost", type: "button", textContent: "Close", onclick: () => dlg.close() });
      dlg = el("dialog", { class: "plans", id: "plansDlg" },
        el("h2", { textContent: "Free and Pro" }),
        el("p", { class: "muted", style: "margin-top:0", textContent: "Players never pay and never need an account. Pro is for creators who want more." }),
        el("div", { class: "tbl" }),
        el("div", { class: "foot" },
          el("span", { class: "buy" }),
          el("span", { class: "muted small price" }),
          el("span", { class: "spacer", style: "flex:1" }),
          el("a", { class: "small", href: "/#pricing", target: "_blank", rel: "noopener", textContent: "Pricing" }), close));
      dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
      document.body.append(dlg);
    }
    dlg.querySelector(".tbl").replaceChildren(table(limits));
    dlg.querySelector(".foot .price").textContent = (limits && limits.prices && limits.prices.both) || "";
    // Kaufen geht nur auf der Kontoseite (dort stehen auch Status und Verwaltung des Abos)
    const canBuy = limits && limits.billing && limits.billing.enabled, pro = limits && limits.plan === "pro";
    dlg.querySelector(".buy").replaceChildren(pro ? "" : canBuy
      ? el("a", { class: "btn primary", href: "/account#plan", textContent: "Get Pro" })
      : el("button", { class: "btn primary", type: "button", disabled: true, textContent: "Get Pro · coming soon" }));
    dlg.showModal();
  }

  global.Plans = { table, open, size, big, num };
})(window);
