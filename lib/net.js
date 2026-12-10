// Netzwerk-Helfer: echte Client-IP hinter Proxy/CDN und Sicherheits-Header für die Plattform-Seiten.
"use strict";

// TRUST_PROXY sagt, wem wir Weiterleitungs-Header glauben:
//   leer / "0"     kein Proxy: die IP der TCP-Verbindung zählt (lokal, direkt im Internet)
//   "cloudflare"   Cloudflare davor: CF-Connecting-IP
//   Zahl N (1, 2…) N eigene Proxys davor (z. B. Load-Balancer von Fly/Render/Railway): in X-Forwarded-For
//                  ist der N-te Eintrag von rechts die Client-IP. Alles weiter links kann der Client fälschen.
function parseTrustProxy(v) {
  v = String(v || "").trim().toLowerCase();
  if (!v || v === "0" || v === "false") return { mode: "none" };
  if (v === "cloudflare" || v === "cf") return { mode: "cloudflare" };
  const n = Number(v === "true" ? 1 : v);
  if (Number.isInteger(n) && n > 0 && n < 10) return { mode: "hops", hops: n };
  throw new Error(`TRUST_PROXY="${v}" verstehe ich nicht. Erlaubt: leer, cloudflare oder eine Zahl (Anzahl Proxys).`);
}

function createClientInfo(trust) {
  const strip = (ip) => String(ip || "").trim().replace(/^::ffff:/, "");
  return {
    ip(req) {
      const direct = strip(req.socket && req.socket.remoteAddress) || "?";
      if (trust.mode === "cloudflare") return strip(req.headers["cf-connecting-ip"]) || direct;
      if (trust.mode === "hops") {
        const list = String(req.headers["x-forwarded-for"] || "").split(",").map(strip).filter(Boolean);
        return list.length >= trust.hops ? list[list.length - trust.hops] : direct;
      }
      return direct;
    },
    // http/https: X-Forwarded-Proto nur glauben, wenn ein Proxy davor steht
    proto(req) {
      if (trust.mode !== "none") {
        const p = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
        if (p === "https" || p === "http") return p;
      }
      return req.socket && req.socket.encrypted ? "https" : "http";
    },
  };
}

// Plattform-Seiten und API dürfen nicht in fremde Seiten eingebettet werden (Clickjacking).
// Spiele bekommen eigene Header (Sandbox) und sind hiervon ausgenommen.
const APP_SECURITY_HEADERS = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

module.exports = { parseTrustProxy, createClientInfo, APP_SECURITY_HEADERS };
