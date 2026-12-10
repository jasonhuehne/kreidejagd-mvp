// Small shared helpers for the platform pages (not loaded into games).
(function (global) {
  "use strict";
  // Deterministic pixel thumbnail for a game, until we have real screenshots.
  // Same id -> same picture. Muted colours so the grid stays calm.
  const PALETTES = [
    ["#2f4a3d", "#a9dc76", "#f4c84a"], ["#3a3f5c", "#9fb4ff", "#f0a99b"], ["#5a3a3a", "#f0a99b", "#f4e3b0"],
    ["#2e4b52", "#8fd3cf", "#f4c84a"], ["#4a4030", "#e7c66b", "#a9dc76"], ["#3d3352", "#c3a6f0", "#a9dc76"],
  ];
  function hash(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
  function thumb(id, paletteIndex) {
    let h = hash(id);
    const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return (h >>> 0) / 4294967296; };
    const [bg, a, b] = PALETTES[paletteIndex != null ? paletteIndex : hash(id + "p") % PALETTES.length];
    const W = 16, H = 10, rects = [];
    // mirrored pattern, like a little sprite field
    for (let y = 0; y < H; y++) for (let x = 0; x < W / 2; x++) {
      const r = rnd();
      const fill = r < .16 ? a : r < .22 ? b : null;
      if (fill) { rects.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="${fill}"/>`, `<rect x="${W - 1 - x}" y="${y}" width="1" height="1" fill="${fill}"/>`); }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" shape-rendering="crispEdges"><rect width="${W}" height="${H}" fill="${bg}"/>${rects.join("")}</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }
  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === "class") e.className = v; else if (k in e) e[k] = v; else e.setAttribute(k, v); }
    e.append(...kids.filter((k) => k != null));
    return e;
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function ago(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`; return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  // Game card used on the landing page and on Discover
  function gameCard(g) {
    const live = g.live && g.live.players;
    return el("a", { class: "gcard", href: g.url },
      el("div", { class: "thumb" }, el("img", { src: thumb(g.id), alt: "" })),
      el("div", { class: "meta" },
        el("strong", { textContent: g.title }),
        live ? el("span", { class: "pill live", textContent: `${live} playing` }) : el("span", { class: "faint small", textContent: plural(g.views || 0, "play", "plays") }),
      ),
    );
  }
  global.UI = { thumb, el, ago, plural, gameCard };
  // Nav: show "Dashboard" instead of "Sign in" when logged in
  document.addEventListener("DOMContentLoaded", () => {
    const n = document.querySelector("[data-auth-link]");
    if (n) fetch("/api/me").then((r) => { if (r.ok) { n.textContent = "Dashboard"; n.href = "/dashboard"; } }).catch(() => {});
  });
})(window);
