// Erzeugt die Pixel-Grafiken (Maskottchen, Icons, Logo-Zeichen) als SVG nach public/img/.
// Jede Grafik ist ein Raster aus Zeichen; die Palette übersetzt Zeichen in Farben.
// Aufruf: node scripts/pixel-art.js
"use strict";
const fs = require("fs");
const path = require("path");

const PAL = {
  k: "#1f2a22", // Kontur
  g: "#56a758", // Körper (Signalgrün)
  l: "#8fcf84", // Licht
  d: "#3d8541", // Schatten
  f: "#b5e38f", // Spross (frisches Hellgrün)
  w: "#ffffff", // Augenweiß
  c: "#f0a99b", // Wangen
  y: "#f4c84a", // Funken / Stern
  s: "#e8e6de", // Papier / Fläche
  b: "#cfd8e8", // Blaugrau
  m: "#5b6b60", // Mittelgrau
};

// Grundkörper 16x16: Spross oben, rundlicher Block, zwei Füße
const BODY = [
  "................",
  ".....kk..kk.....",
  "....kfgkkgfk....",
  ".....kkddkk.....",
  ".......kk.......",
  "...kkkkkkkkkk...",
  "..klllggggggdk..",
  "..klgwwggwwgdk..",
  "..kggwkggwkgdk..",
  "..kgcggggggcdk..",
  "..kggkggggkgdk..",
  "..kgggkkkkgddk..",
  "..kdggggggdddk..",
  "...kkkkkkkkkk...",
  "...kk......kk...",
  "................",
];

// Varianten als Überlagerung: [Zeile, Spalte, Zeichen]
const put = (grid, pts) => {
  const g = grid.map((r) => r.split(""));
  for (const [r, c, ch] of pts) g[r][c] = ch;
  return g.map((r) => r.join(""));
};
const RIGHT_ARM = [[3, 13, "k"], [3, 14, "k"], [3, 15, "k"], [4, 13, "k"], [4, 14, "g"], [4, 15, "k"], [5, 13, "k"], [5, 14, "g"], [5, 15, "k"],
  [6, 14, "g"], [6, 15, "k"], [7, 14, "k"], [7, 15, "k"]];
const LEFT_ARM = RIGHT_ARM.map(([r, c, ch]) => [r, 15 - c, ch]);
const wave = put(BODY, RIGHT_ARM);
const cheer = put(BODY, [...RIGHT_ARM, ...LEFT_ARM,
  [10, 5, "g"], [10, 10, "g"], [10, 6, "k"], [10, 7, "k"], [10, 8, "k"], [10, 9, "k"],
  [11, 6, "k"], [11, 7, "c"], [11, 8, "c"], [11, 9, "k"], [12, 7, "k"], [12, 8, "k"],
  [0, 1, "y"], [1, 0, "y"], [0, 14, "y"], [1, 15, "y"],
]);
const CLOSED_EYES = [[7, 5, "g"], [7, 6, "g"], [7, 9, "g"], [7, 10, "g"], [8, 5, "k"], [8, 6, "k"], [8, 9, "k"], [8, 10, "k"]];
const sad = put(BODY, [...CLOSED_EYES,
  [9, 4, "g"], [9, 11, "g"], [9, 5, "b"],
  [10, 5, "g"], [10, 10, "g"], [10, 7, "k"], [10, 8, "k"], [11, 6, "k"], [11, 7, "g"], [11, 8, "g"], [11, 9, "k"],
]);
const blink = put(BODY, CLOSED_EYES);
// Schläft (Wartung): Augen zu, kleiner Mund, "z" oben rechts
const sleep = put(BODY, [...CLOSED_EYES, [10, 5, "g"], [10, 10, "g"], [11, 7, "k"], [11, 8, "k"],
  [0, 11, "m"], [0, 12, "m"], [0, 13, "m"], [0, 14, "m"], [1, 13, "m"], [2, 12, "m"], [3, 11, "m"], [3, 12, "m"], [3, 13, "m"], [3, 14, "m"]]);
// Wundert sich (404): ein Auge zu, schiefer Mund, Fragezeichen oben rechts
const think = put(BODY, [[7, 9, "g"], [7, 10, "g"], [8, 9, "k"], [8, 10, "k"],
  [10, 5, "g"], [10, 10, "g"], [11, 6, "g"], [11, 7, "g"], [11, 8, "k"], [11, 9, "k"], [11, 10, "k"],
  [0, 13, "y"], [0, 14, "y"], [1, 15, "y"], [2, 14, "y"], [3, 14, "y"], [5, 14, "y"]]);

// Logo-Zeichen: kleiner Block mit Spross (austauschbar, solange es keinen Namen gibt)
const MARK = [
  ".kk..kk.",
  "kfgkkgfk",
  ".kkddkk.",
  "...kk...",
  "kkkkkkkk",
  "kgwggwgk",
  "kggggggk",
  "kkkkkkkk",
];

// Pro Farbe EIN Pfad aus allen Zellen (ohne crispEdges): so bleiben die Pixel bei jeder Größe gleich breit und
// zwischen gleichfarbigen Zellen entstehen keine Haarlinien (Jason 2026-12-19: Logo überall gleich, keine Pixelfehler).
function svg(grid, label, bg) {
  const h = grid.length, w = grid[0].length;
  for (const r of grid) if (r.length !== w) throw new Error(`${label}: Zeile hat ${r.length} statt ${w} Zeichen: ${r}`);
  const paths = {};
  grid.forEach((row, y) => {
    let x = 0;
    while (x < w) {
      const ch = row[x];
      let n = 1;
      while (x + n < w && row[x + n] === ch) n++;
      if (PAL[ch]) (paths[PAL[ch]] = paths[PAL[ch]] || []).push(`M${x} ${y}h${n}v1h-${n}z`);
      x += n;
    }
  });
  const back = bg ? `<rect width="${w}" height="${h}" fill="${bg}"/>` : "";
  const body = Object.entries(paths).map(([c, d]) => `<path fill="${c}" d="${d.join("")}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">${back}${body}</svg>\n`;
}

// Hinweis: public/host.js enthält das Logo (mark.svg) inline für die Plakette im Spiel; bei Änderungen am MARK mitziehen.
// Avatar des offiziellen Accounts = das Logo (MARK) mit Rand auf hellem Grün, damit es überall gleich aussieht
const pad = (grid, n) => [...Array(n)].map(() => ".".repeat(grid[0].length + 2 * n)).concat(grid.map(r => ".".repeat(n) + r + ".".repeat(n)), [...Array(n)].map(() => ".".repeat(grid[0].length + 2 * n)));

const OUT = path.join(__dirname, "..", "public", "img");
fs.mkdirSync(OUT, { recursive: true });
const files = {
  "mascot.svg": [BODY, "Mascot"], "mascot-wave.svg": [wave, "Mascot waving"], "mascot-cheer.svg": [cheer, "Mascot cheering"],
  "mascot-sad.svg": [sad, "Sad mascot"], "mascot-blink.svg": [blink, "Mascot"],
  "mascot-sleep.svg": [sleep, "Mascot sleeping"], "mascot-think.svg": [think, "Mascot wondering"],
  "mark.svg": [MARK, "Logo"],
  "avatar-official.svg": [pad(MARK, 2), "Logo", "#e4f1e1"],
};
for (const [name, [grid, label, bg]] of Object.entries(files)) fs.writeFileSync(path.join(OUT, name), svg(grid, label, bg));
console.log("geschrieben:", Object.keys(files).join(", "));
module.exports = { svg, BODY, sad, MARK };
