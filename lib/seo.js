// Suchmaschinen: Beschreibung, Canonical und noindex je Plattform-Seite, robots.txt, sitemap.xml und
// strukturierte Daten (JSON-LD). Alle Adressen kommen von außen (appUrl = BASE_URL/APP_ORIGIN),
// damit nach dem Domain-Umzug nichts angepasst werden muss.
"use strict";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Statische Seiten (public/*.html). index: true = in Suchmaschinen und Sitemap; sonst noindex.
// Beschreibungen kurz (≤ 160 Zeichen), in einfacher Sprache, mit den Wörtern, nach denen Leute suchen.
const PAGES = {
  "/index.html": { path: "/", index: true },
  "/discover.html": { path: "/discover", index: true, description: "Play free multiplayer browser games made with AI: party games, quizzes and more. No download, no sign-up. Open a link and play with friends." },
  "/developers.html": { path: "/developers", index: true },
  "/make.html": { path: "/make", index: true },
  "/join.html": { path: "/join", description: "Join a game with a room code. No account needed." },
  "/publish.html": {}, "/new.html": {}, "/login.html": {}, "/verify.html": {}, "/dashboard.html": {},
  "/account.html": {}, "/connect.html": {}, "/admin.html": {}, "/report.html": {}, "/game-edit.html": {},
  "/game-page.html": { index: true }, "/profile.html": { index: true }, // eigene Angaben pro Spiel/Profil kommen aus server.js
};

// Zusätzliche <head>-Zeilen für eine statische Seite. hasDescription/hasCanonical: schon im HTML bzw. per meta gesetzt.
function headFor(rel, { base, hasDescription, hasCanonical, hasRobots }) {
  const pg = PAGES[rel];
  if (!pg) return "";
  let out = "";
  if (!pg.index && !hasRobots) out += '<meta name="robots" content="noindex">';
  if (pg.description && !hasDescription) out += `<meta name="description" content="${esc(pg.description)}">`;
  if (pg.index && pg.path && !hasCanonical) out += `<link rel="canonical" href="${esc(base + pg.path)}"><meta property="og:url" content="${esc(base + pg.path)}">`;
  return out;
}
const noindex = (rel) => !!PAGES[rel] && !PAGES[rel].index;

// robots.txt: alles crawlen außer Schnittstellen; private Seiten tragen selbst noindex (Disallow würde das verstecken)
function robots(base) {
  return ["User-agent: *", "Allow: /", "Disallow: /api/", "Disallow: /auth/", "Disallow: /oauth/", "Disallow: /mcp", "Disallow: /admin", "", `Sitemap: ${base}/sitemap.xml`, ""].join("\n");
}

// sitemap.xml aus Einträgen { loc, lastmod? (ms) }
function sitemap(entries) {
  const seen = new Set();
  const urls = entries.filter((e) => e && e.loc && !seen.has(e.loc) && seen.add(e.loc)).map((e) =>
    `<url><loc>${esc(e.loc)}</loc>${e.lastmod ? `<lastmod>${new Date(e.lastmod).toISOString().slice(0, 10)}</lastmod>` : ""}</url>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>\n`;
}

// JSON-LD als <script>; "<" maskiert, damit Text aus Nutzereingaben das Skript nicht beenden kann
const jsonLd = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;

function siteLd({ base, site, description }) {
  return jsonLd({ "@context": "https://schema.org", "@graph": [
    { "@type": "Organization", "@id": `${base}/#org`, name: site, url: `${base}/`, logo: `${base}/img/mark.svg` },
    { "@type": "WebSite", "@id": `${base}/#website`, name: site, url: `${base}/`, description, publisher: { "@id": `${base}/#org` } },
  ] });
}

function gameLd({ base, site, url, title, description, image, author, authorUrl, multiplayer, created, updated }) {
  return jsonLd({ "@context": "https://schema.org", "@type": "VideoGame", name: title, url, description,
    ...(image ? { image } : {}), gamePlatform: "Web browser", applicationCategory: "Game", operatingSystem: "Any",
    playMode: multiplayer ? "MultiPlayer" : "SinglePlayer", isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    ...(author ? { author: { "@type": "Person", name: author, ...(authorUrl ? { url: authorUrl } : {}) } } : {}),
    ...(created ? { datePublished: new Date(created).toISOString() } : {}), ...(updated ? { dateModified: new Date(updated).toISOString() } : {}),
    publisher: { "@type": "Organization", name: site, url: `${base}/` } });
}

function profileLd({ url, handle, bio, since }) {
  return jsonLd({ "@context": "https://schema.org", "@type": "ProfilePage", url,
    ...(since ? { dateCreated: new Date(since).toISOString() } : {}),
    mainEntity: { "@type": "Person", name: handle, alternateName: "@" + handle, url, ...(bio ? { description: bio } : {}) } });
}

function postLd({ base, site, url, title, description, image, published, updated, tags = [], words = 0 }) {
  return jsonLd({ "@context": "https://schema.org", "@type": "BlogPosting", headline: title, url, mainEntityOfPage: url, description, inLanguage: "en",
    ...(image ? { image } : {}), ...(tags.length ? { keywords: tags.join(", ") } : {}), ...(words ? { wordCount: words } : {}), datePublished: new Date(published).toISOString(), ...(updated ? { dateModified: new Date(updated).toISOString() } : {}),
    author: { "@type": "Organization", name: site, url: `${base}/` }, publisher: { "@type": "Organization", name: site, logo: { "@type": "ImageObject", url: `${base}/img/mark.svg` } } });
}

module.exports = { PAGES, headFor, noindex, robots, sitemap, jsonLd, siteLd, gameLd, profileLd, postLd };
