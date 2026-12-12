// Jam-Seite /jams/<slug>: angemeldete Spiele als Karten (wie Discover)
(() => {
  const grid = document.getElementById("jamEntries");
  if (!grid) return;
  UI.load(grid, async () => {
    const r = await fetch("/api/jams/" + encodeURIComponent(grid.dataset.jam));
    if (!r.ok) throw Object.assign(new Error("Couldn't load the entries."), { status: r.status });
    const { jam, games } = await r.json();
    document.getElementById("jamCount").textContent = games.length ? `(${games.length})` : "";
    if (!games.length) {
      grid.replaceChildren(UI.el("div", { class: "card empty-state", style: "grid-column: 1 / -1" },
        UI.el("img", { src: "/img/mascot.svg", alt: "" }), UI.el("h2", { textContent: jam.phase === "ended" ? "No entries" : "No entries yet" }),
        UI.el("p", { textContent: jam.phase === "upcoming" ? "Entries open when the jam starts." : jam.phase === "open" ? "Be the first: add the tag to your game." : "Nobody joined this jam." })));
      return;
    }
    grid.replaceChildren(...games.map((g) => {
      const c = UI.gameCard(g);
      if (g.by) c.append(UI.el("div", { class: "faint small", style: "margin:2px 2px 0", textContent: `by ${g.by}` }));
      return c;
    }));
  }, { title: "Couldn't load the entries", loadingText: "Loading entries…" });
})();
