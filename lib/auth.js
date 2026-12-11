// Anmeldung ohne Passwort: Login-Link per E-Mail, danach Sitzungs-Cookie.
// Für Upload aus dem Chat (später MCP-Connector) gibt es pro Nutzer einen API-Schlüssel.
// Lokal wird keine Mail verschickt: der "Mailer" schreibt den Link ins Terminal und ins Test-Postfach.
// Online tauscht man nur createMailer (z. B. gegen Resend/SES) oder das ganze Modul (z. B. Supabase Auth).
"use strict";
const crypto = require("crypto");

const LOGIN_TTL_MS = 15 * 60 * 1000;          // Login-Link gilt 15 Minuten
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // Sitzung 30 Tage
const COOKIE = "sid";
const ADMIN_COOKIE = "asid"; // Admin sieht sich als Test-Nutzer um: hier liegt seine eigene Sitzung für "Back to admin"

const token = (n = 24) => crypto.randomBytes(n).toString("base64url");
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

function createDevMailer() {
  const outbox = []; // nur lokal: die letzten Mails zum Anschauen
  return {
    outbox,
    async send({ to, subject, link }) {
      outbox.unshift({ to, subject, link, at: Date.now() });
      outbox.length = Math.min(outbox.length, 20);
      console.log(`\n✉  Sign-in link for ${to}:\n   ${link}\n`);
    },
  };
}

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createAuth({ store, mailer, secureCookies = false, firstUserAdmin = false }) {
  function newApiKey(userId) {
    const key = "sk_" + token(24);
    store.updateUser(userId, { apiKeyHash: hash(key), apiKeyHint: key.slice(0, 7) + "…" + key.slice(-4) });
    return key;
  }

  return {
    normalizeEmail(e) { e = String(e || "").trim().toLowerCase(); return EMAIL_RE.test(e) ? e : null; },

    async requestLogin(email, baseUrl, next) {
      const t = token();
      store.putLogin(hash(t), { email, exp: Date.now() + LOGIN_TTL_MS });
      const link = `${baseUrl}/auth/verify?token=${t}${next ? "&next=" + encodeURIComponent(next) : ""}`;
      await mailer.send({ to: email, subject: "Your sign-in link", link });
      return link;
    },

    // Login-Link einlösen: legt bei Bedarf den Account an und liefert ein Sitzungs-Token
    verifyLogin(t) {
      const rec = store.takeLogin(hash(String(t || "")));
      if (!rec || rec.exp < Date.now()) return null;
      let user = store.userByEmail(rec.email), isNew = false;
      if (!user) {
        isNew = true; // neuer Account: nach dem Anmelden kommt das Onboarding (/welcome)
        user = store.createUser({
          id: "u_" + token(9),
          email: rec.email,
          role: firstUserAdmin && store.countUsers() === 0 ? "admin" : "user", // nur lokal: erster Account verwaltet die Plattform (online: ADMIN_EMAILS)
          plan: "free",
          createdAt: Date.now(),
        });
      }
      if (user.blocked) return { user, blocked: true }; // gesperrte Accounts bekommen keine Sitzung
      const sid = token(32);
      store.putSession(hash(sid), { userId: user.id, exp: Date.now() + SESSION_TTL_MS });
      return { user, sid, isNew };
    },

    sessionCookie(sid) {
      return `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secureCookies ? "; Secure" : ""}`;
    },
    clearCookie() { return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`; },

    // ----- Test-Nutzer (nur Admin): als Test-Nutzer ansehen und zurück -----
    // Neue Sitzung für einen Account, ohne Login-Link (nur für Test-Accounts, die keine Mailadresse haben)
    sessionFor(userId) {
      const sid = token(32);
      store.putSession(hash(sid), { userId, exp: Date.now() + SESSION_TTL_MS });
      return sid;
    },
    currentSid(req) { return parseCookies(req.headers.cookie)[COOKIE] || null; },
    adminCookie(sid) { return `${ADMIN_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${24 * 3600}${secureCookies ? "; Secure" : ""}`; },
    clearAdminCookie() { return `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`; },
    // Gemerkte Admin-Sitzung: { sid, user } oder null (abgelaufen, kein Account)
    parkedAdmin(req) {
      const sid = parseCookies(req.headers.cookie)[ADMIN_COOKIE];
      if (!sid) return null;
      const s = store.getSession(hash(sid));
      if (!s || s.exp < Date.now()) return null;
      const user = store.userById(s.userId);
      return user ? { sid, user } : null;
    },

    logout(req) {
      const sid = parseCookies(req.headers.cookie)[COOKIE];
      if (sid) store.deleteSession(hash(sid));
    },

    // Wer ruft an? Liefert { user, via: "cookie" | "key" } oder null
    identify(req) {
      const authz = req.headers.authorization || "";
      if (authz.startsWith("Bearer ")) {
        const user = store.userByApiKeyHash(hash(authz.slice(7).trim()));
        return user ? { user, via: "key" } : null;
      }
      const sid = parseCookies(req.headers.cookie)[COOKIE];
      if (!sid) return null;
      const s = store.getSession(hash(sid));
      if (!s || s.exp < Date.now()) return null;
      const user = store.userById(s.userId);
      return user ? { user, via: "cookie" } : null;
    },

    newApiKey,
  };
}

module.exports = { createAuth, createDevMailer, token };
