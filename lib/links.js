// Social-Links im öffentlichen Profil (Konto > Profile bearbeiten, Anzeige auf /u/<name>).
// Pro Netzwerk ein Feld: Nutzer tippen den Namen ("@pixel_fox") oder fügen den Link ein; gespeichert wird immer der
// saubere https-Link auf genau diese Seite (bekannte Domain, fester Pfad). "Website" ist ein beliebiger https-Link.
// Abgelehnt: http://, Logins im Link (user@host), Ports, IP-Adressen, unsere eigenen Domains, Wörter aus dem Wortfilter.
"use strict";

const MAX_URL = 200;

// key: [Anzeigename, Platzhalter, Parser(Text) -> { url, label } | null]
const NETWORKS = {
  github: ["GitHub", "username or github.com link", (v, u) => {
    const name = u ? (u.host === "github.com" && seg(u)[0]) : v.replace(/^@/, "");
    return /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(name || "") && (!u || seg(u).length === 1) ? { url: `https://github.com/${name}`, label: name } : null;
  }],
  itch: ["itch.io", "username or your itch.io page", (v, u) => {
    let name;
    if (u) {
      const m = u.host.match(/^([a-z0-9][a-z0-9_-]{0,62})\.itch\.io$/);
      if (m && !seg(u).length) name = m[1];
      else if (u.host === "itch.io" && seg(u)[0] === "profile" && seg(u).length === 2) name = seg(u)[1];
    } else name = v.replace(/^@/, "");
    name = String(name || "").toLowerCase();
    return /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name) && name !== "www" ? { url: `https://${name}.itch.io`, label: name } : null;
  }],
  x: ["X", "@name or x.com link", (v, u) => {
    const name = u ? (["x.com", "twitter.com"].includes(u.host) && seg(u).length === 1 && seg(u)[0]) : v.replace(/^@/, "");
    return /^[A-Za-z0-9_]{1,15}$/.test(name || "") ? { url: `https://x.com/${name}`, label: "@" + name } : null;
  }],
  bluesky: ["Bluesky", "@name.bsky.social or bsky.app link", (v, u) => {
    const name = String(u ? (u.host === "bsky.app" && seg(u)[0] === "profile" && seg(u).length === 2 && seg(u)[1]) : v.replace(/^@/, "")).toLowerCase();
    return /^(?=.{3,100}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name) && !/^\d+(\.\d+)+$/.test(name) ? { url: `https://bsky.app/profile/${name}`, label: "@" + name } : null;
  }],
  youtube: ["YouTube", "@channel or youtube.com link", (v, u) => {
    let path;
    if (u) {
      if (u.host !== "youtube.com" && u.host !== "m.youtube.com") return null;
      const s = seg(u);
      if (s.length === 1 && /^@[A-Za-z0-9._-]{3,30}$/.test(s[0])) path = s[0];
      else if (s.length === 2 && s[0] === "channel" && /^UC[A-Za-z0-9_-]{22}$/.test(s[1])) path = s.join("/");
      else if (s.length === 2 && ["c", "user"].includes(s[0]) && /^[A-Za-z0-9._-]{1,100}$/.test(s[1])) path = s.join("/");
    } else if (/^@?[A-Za-z0-9._-]{3,30}$/.test(v)) path = "@" + v.replace(/^@/, "");
    return path ? { url: `https://www.youtube.com/${path}`, label: path.startsWith("@") ? path : path.split("/")[1] } : null;
  }],
  twitch: ["Twitch", "username or twitch.tv link", (v, u) => {
    const name = u ? (u.host === "twitch.tv" && seg(u).length === 1 && seg(u)[0]) : v.replace(/^@/, "");
    return /^[A-Za-z0-9_]{3,25}$/.test(name || "") ? { url: `https://www.twitch.tv/${name.toLowerCase()}`, label: name.toLowerCase() } : null;
  }],
  discord: ["Discord", "invite link, e.g. discord.gg/abc123", (v, u) => {
    if (!u) return null; // Discord-Namen sind nicht verlinkbar: nur Einladungslinks zu einem Server
    const s = seg(u);
    const code = u.host === "discord.gg" && s.length === 1 ? s[0] : ["discord.com", "discordapp.com"].includes(u.host) && s.length === 2 && s[0] === "invite" ? s[1] : null;
    return /^[A-Za-z0-9-]{2,32}$/.test(code || "") ? { url: `https://discord.gg/${code}`, label: "Discord server" } : null;
  }],
  website: ["Website", "https://your-site.com", (v, u) => {
    if (!u) return null;
    const host = u.host;
    if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return null; // keine IPs, kein localhost
    return { url: u.href.replace(/\/$/, ""), label: host + (u.pathname.length > 1 ? decodeURIComponentSafe(u.pathname.replace(/\/$/, "")) : "") };
  }],
};
const KEYS = Object.keys(NETWORKS);

const decodeURIComponentSafe = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
const seg = (u) => u.pathname.split("/").filter(Boolean);

// Text -> URL-Objekt, wenn es wie ein Link aussieht (mit oder ohne https://). Wirft bei http:// u. ä.
function asUrl(v) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https:\/\//i.test(v)) throw new Error("scheme");
  if (!/^https:\/\//i.test(v) && !/^[^\s/@]+\.[a-z]{2,}(\/|$)/i.test(v)) return null; // kein Link, sondern ein Name
  let u;
  try { u = new URL(/^https:\/\//i.test(v) ? v : "https://" + v); } catch { throw new Error("bad"); }
  if (u.username || u.password || u.port) throw new Error("bad");
  return u;
}

// Ein Feld prüfen. Liefert { url, label } oder null (leer = entfernen). Wirft Error mit Text für den Nutzer.
function parseLink(key, raw, { ownHosts = [], offensive = () => false } = {}) {
  const net = NETWORKS[key];
  if (!net) throw new Error(`Unknown link type "${key}".`);
  const v = String(raw == null ? "" : raw).trim();
  if (!v) return null;
  const name = net[0];
  if (v.length > MAX_URL) throw new Error(`Your ${name} link is too long.`);
  if (/[\s<>"'`\\]/.test(v) || /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/.test(v)) throw new Error(`Your ${name} link contains characters that aren't allowed.`);
  let u;
  // Ohne https:// und ohne "/" ist es bei Netzwerken ein Name (z. B. Bluesky "name.bsky.social"), kein Link
  const nameOnly = key !== "website" && key !== "discord" && !/^https:\/\//i.test(v) && !v.includes("/");
  try { u = nameOnly ? null : asUrl(v); } catch (e) { throw new Error(e.message === "scheme" ? `Links must start with https:// (${name}).` : `That doesn't look like a valid ${name} link.`); }
  if (u && ownHosts.some(h => u.hostname === h || u.hostname.endsWith("." + h))) throw new Error("Link to your games on your profile, not in the link fields.");
  const out = net[2](v, u ? { host: u.hostname.replace(/^www\./, ""), pathname: u.pathname, href: u.href, search: u.search } : null);
  if (!out) throw new Error(key === "discord" ? "Use a Discord invite link, like discord.gg/abc123." : key === "website" ? "Use a full website address, like https://your-site.com." : `That doesn't look like a valid ${name} username or link.`);
  if (out.url.length > MAX_URL) throw new Error(`Your ${name} link is too long.`);
  if (offensive(out.label) || offensive(out.label.replace(/[._/-]/g, " "))) throw new Error(`Your ${name} link contains a word that isn't allowed.`);
  return out;
}

// Mehrere Felder auf einmal (PUT /api/profile { links: { github: "…", x: "" } }): nur genannte Felder ändern sich
function mergeLinks(current, input, opts) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("links must be an object.");
  const next = { ...(current || {}) };
  for (const [k, v] of Object.entries(input)) {
    if (!NETWORKS[k]) throw new Error(`Unknown link type "${k}".`);
    if (v != null && typeof v !== "string") throw new Error(`${NETWORKS[k][0]} must be text.`);
    const r = parseLink(k, v, opts);
    if (r) next[k] = r.url; else delete next[k];
  }
  return Object.fromEntries(KEYS.filter(k => next[k]).map(k => [k, next[k]]));
}

// Öffentliche Sicht: in fester Reihenfolge mit Anzeigename und kurzem Text. Gespeicherte Links werden noch einmal geprüft.
function publicLinks(links) {
  const out = [];
  for (const k of KEYS) {
    if (!links || !links[k]) continue;
    try { const r = parseLink(k, links[k]); if (r) out.push({ type: k, name: NETWORKS[k][0], url: r.url, label: r.label }); } catch { /* alter, ungültiger Eintrag: nicht zeigen */ }
  }
  return out;
}

const LINK_FIELDS = KEYS.map(k => ({ type: k, name: NETWORKS[k][0], placeholder: NETWORKS[k][1] }));

module.exports = { parseLink, mergeLinks, publicLinks, LINK_FIELDS, LINK_TYPES: KEYS };
