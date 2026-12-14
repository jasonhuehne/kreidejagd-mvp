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

// Gerät grob aus dem User-Agent ("Chrome on Windows"), für die Sitzungsliste im Konto. Keine IP, kein voller UA.
function deviceLabel(ua = "") {
  ua = String(ua);
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /SamsungBrowser/.test(ua) ? "Samsung Internet"
    : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : ua ? "Browser" : "Unknown browser";
  const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "macOS"
    : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}
const SEEN_EVERY_MS = 10 * 60 * 1000; // "zuletzt aktiv" höchstens alle 10 Min speichern

function createAuth({ store, mailer, secureCookies = false, firstUserAdmin = false }) {
  function newApiKey(userId) {
    const key = "sk_" + token(24);
    store.updateUser(userId, { apiKeyHash: hash(key), apiKeyHint: key.slice(0, 7) + "…" + key.slice(-4) });
    return key;
  }

  // Gemeinsamer Weg für Mail-Link und Google: Account finden oder anlegen, Sitzung starten
  function signIn({ user = null, email, ref, req, googleSub }) {
    let isNew = false;
    if (!user) user = store.userByEmail(email);
    if (!user) {
      isNew = true; // neuer Account: nach dem Anmelden kommt das Onboarding (Overlay auf /dashboard?welcome)
      user = store.createUser({
        id: "u_" + token(9),
        email,
        role: firstUserAdmin && store.countUsers() === 0 ? "admin" : "user", // nur lokal: erster Account verwaltet die Plattform (online: ADMIN_EMAILS)
        plan: "free",
        createdAt: Date.now(),
        ...(ref ? { referredBy: ref } : {}), // Spiel, über das jemand kam (Kennzahlen)
        ...(googleSub ? { googleSub, googleLinkedAt: Date.now() } : {}),
      });
    }
    if (user.blocked) return { user, blocked: true }; // gesperrte Accounts bekommen keine Sitzung
    const linkedGoogle = !!googleSub && user.googleSub !== googleSub;
    if (linkedGoogle) store.updateUser(user.id, { googleSub, googleLinkedAt: Date.now() });
    const sid = token(32);
    const now = Date.now();
    store.putSession(hash(sid), { userId: user.id, exp: now + SESSION_TTL_MS, createdAt: now, seenAt: now, device: deviceLabel(req && req.headers["user-agent"]) });
    return { user, sid, isNew, linkedGoogle: linkedGoogle && !isNew };
  }

  return {
    normalizeEmail(e) { e = String(e || "").trim().toLowerCase(); return EMAIL_RE.test(e) ? e : null; },

    async requestLogin(email, baseUrl, next, ref) {
      const t = token();
      store.putLogin(hash(t), { email, exp: Date.now() + LOGIN_TTL_MS, ...(ref ? { ref } : {}) });
      const link = `${baseUrl}/auth/verify?token=${t}${next ? "&next=" + encodeURIComponent(next) : ""}`;
      await mailer.send({ to: email, subject: "Your sign-in link", link });
      return link;
    },

    // E-Mail-Adresse ändern (Konto > Account): Bestätigungslink an die NEUE Adresse, erst der Klick ändert sie.
    // Gleicher Weg wie der Login-Link (/auth/verify), der Eintrag trägt nur zusätzlich changeFor.
    async requestEmailChange(user, email, baseUrl) {
      const t = token();
      store.putLogin(hash(t), { email, changeFor: user.id, exp: Date.now() + LOGIN_TTL_MS });
      const link = `${baseUrl}/auth/verify?token=${t}&next=${encodeURIComponent("/account?email=changed#account")}`;
      await mailer.send({ to: email, subject: "Confirm your new email address", link, purpose: "email-change" });
      return link;
    },

    // Login-Link einlösen: legt bei Bedarf den Account an und liefert ein Sitzungs-Token
    verifyLogin(t, req) {
      const rec = store.takeLogin(hash(String(t || "")));
      if (!rec || rec.exp < Date.now()) return null;
      if (rec.changeFor) {
        const user = store.userById(rec.changeFor);
        if (!user) return null;
        if (user.blocked) return { user, blocked: true };
        const other = store.userByEmail(rec.email);
        if (other && other.id !== user.id) return { user, taken: true };
        const oldEmail = user.email;
        store.updateUser(user.id, { email: rec.email });
        const sid = token(32);
        const now = Date.now();
        store.putSession(hash(sid), { userId: user.id, exp: now + SESSION_TTL_MS, createdAt: now, seenAt: now, device: deviceLabel(req && req.headers["user-agent"]) });
        return { user, sid, isNew: false, emailChanged: { from: oldEmail, to: rec.email } };
      }
      return signIn({ email: rec.email, ref: rec.ref, req });
    },

    // Mit Google angemeldet (lib/google.js): erst über die Google-Konto-ID, sonst über die bestätigte Adresse verknüpfen
    signInWithGoogle({ sub, email, ref }, req) {
      const linked = store.userByGoogleSub(sub);
      if (linked) return signIn({ user: linked, req });
      return signIn({ email, ref, req, googleSub: sub });
    },

    sessionCookie(sid) {
      return `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secureCookies ? "; Secure" : ""}`;
    },
    clearCookie() { return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`; },

    // ----- Test-Nutzer (nur Admin): als Test-Nutzer ansehen und zurück -----
    // Neue Sitzung für einen Account, ohne Login-Link (nur für Test-Accounts, die keine Mailadresse haben)
    sessionFor(userId) {
      const sid = token(32);
      store.putSession(hash(sid), { userId, exp: Date.now() + SESSION_TTL_MS, createdAt: Date.now(), seenAt: Date.now(), device: "Admin view" });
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
      const h = hash(sid);
      const s = store.getSession(h);
      if (!s || s.exp < Date.now()) return null;
      const user = store.userById(s.userId);
      if (!user) return null;
      if (!s.seenAt || Date.now() - s.seenAt > SEEN_EVERY_MS) store.putSession(h, { ...s, seenAt: Date.now() });
      return { user, via: "cookie", sessionId: h.slice(0, 16) };
    },

    // ----- Sitzungen verwalten (Konto > Devices) -----
    // id = die ersten 16 Zeichen des Sitzungs-Hashes: genug zum Auswählen, das Cookie selbst lässt sich daraus nicht ableiten.
    sessionsOf(userId, currentId) {
      const now = Date.now();
      return store.sessionsOfUser(userId).filter(([, s]) => s.exp > now).map(([h, s]) => ({
        id: h.slice(0, 16), device: s.device || "Unknown device", createdAt: s.createdAt || null, seenAt: s.seenAt || s.createdAt || null,
        current: h.slice(0, 16) === currentId,
      })).sort((a, b) => (b.current - a.current) || ((b.seenAt || 0) - (a.seenAt || 0)));
    },
    endSession(userId, id) {
      const hit = store.sessionsOfUser(userId).find(([h]) => h.slice(0, 16) === String(id));
      if (!hit) return false;
      store.deleteSession(hit[0]); return true;
    },
    // Alle Sitzungen beenden, außer der eigenen (exceptId) – liefert die Anzahl
    endAllSessions(userId, exceptId = null) {
      let n = 0;
      for (const [h] of store.sessionsOfUser(userId)) if (h.slice(0, 16) !== exceptId) { store.deleteSession(h); n++; }
      return n;
    },

    newApiKey,
  };
}

module.exports = { createAuth, createDevMailer, token, deviceLabel };
