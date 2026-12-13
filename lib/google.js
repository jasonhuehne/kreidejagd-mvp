// Schnell-Anmeldung mit Google (OpenID Connect, Authorization Code Flow mit PKCE), neben dem Mail-Link-Login.
// Aus, bis GOOGLE_CLIENT_ID und GOOGLE_CLIENT_SECRET gesetzt sind (Anleitung: docs/go-live.md, Abschnitt Google).
// Wir fragen nur "openid email" ab: Google-Konto-ID (sub), E-Mail und ob Google sie bestätigt hat. Kein Name, kein Bild.
//
// Das id_token kommt direkt per TLS vom Token-Endpunkt von Google (mit unserem Client-Secret). Laut OpenID Connect Core 3.1.3.7
// darf die Signaturprüfung dann entfallen; geprüft werden iss, aud, exp und nonce. So braucht es keine JWKS-Schlüssel.
"use strict";
const crypto = require("crypto");

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const STATE_TTL_MS = 10 * 60 * 1000;
const COOKIE = "gst"; // bindet den Ablauf an den Browser, der ihn gestartet hat (Login-CSRF)

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const rand = (n = 24) => b64(crypto.randomBytes(n));
const sha = (s) => crypto.createHash("sha256").update(s).digest();

function checkGoogleEnv(env, errors, warnings) {
  const id = env.GOOGLE_CLIENT_ID, secret = env.GOOGLE_CLIENT_SECRET;
  if (!!id !== !!secret) errors.push("Google-Login braucht beides: GOOGLE_CLIENT_ID und GOOGLE_CLIENT_SECRET (oder keins, dann ist er aus).");
  if (id && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id.trim())) errors.push(`GOOGLE_CLIENT_ID="${id}" sieht nicht wie eine Google-Client-ID aus (endet auf .apps.googleusercontent.com).`);
  if (env.NODE_ENV === "production" && (env.GOOGLE_AUTH_URL || env.GOOGLE_TOKEN_URL)) warnings.push("GOOGLE_AUTH_URL/GOOGLE_TOKEN_URL werden in Produktion ignoriert (nur für Tests).");
}

// env: Umgebung. fetchImpl nur für Tests austauschbar.
function createGoogleLogin({ env = process.env, store, secureCookies = false, fetchImpl = fetch } = {}) {
  const clientId = String(env.GOOGLE_CLIENT_ID || "").trim(), secret = String(env.GOOGLE_CLIENT_SECRET || "").trim();
  const enabled = !!(clientId && secret);
  const prod = env.NODE_ENV === "production";
  const authUrl = (!prod && env.GOOGLE_AUTH_URL) || AUTH_URL;
  const tokenUrl = (!prod && env.GOOGLE_TOKEN_URL) || TOKEN_URL;
  const key = (state) => "google:" + crypto.createHash("sha256").update(state).digest("hex");

  return {
    enabled,
    cookieName: COOKIE,
    // Start: Weiterleitung zu Google. linkTo = angemeldeter Account, der Google nur verknüpfen will (Konto > Sign-in). Liefert { location, cookie }
    start({ appUrl, next, ref, linkTo }) {
      const state = rand(), nonce = rand(), verifier = rand(32);
      store.putLogin(key(state), { google: true, nonce, verifier, next: next || null, ...(ref ? { ref } : {}), ...(linkTo ? { linkTo } : {}), exp: Date.now() + STATE_TTL_MS });
      const q = new URLSearchParams({
        client_id: clientId, redirect_uri: appUrl + "/auth/google/callback", response_type: "code", scope: "openid email",
        state, nonce, code_challenge: b64(sha(verifier)), code_challenge_method: "S256", prompt: "select_account",
      });
      return {
        location: `${authUrl}?${q}`,
        cookie: `${COOKIE}=${state}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=${STATE_TTL_MS / 1000}${secureCookies ? "; Secure" : ""}`,
      };
    },
    stateCookie(req) { const m = String(req.headers.cookie || "").match(/(?:^|;\s*)gst=([A-Za-z0-9_-]+)/); return m ? m[1] : null; },
    clearCookie() { return `${COOKIE}=; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=0`; },
    // Rückkehr von Google: Code gegen id_token tauschen und prüfen. Liefert { sub, email, next, ref } oder wirft Error(code)
    async finish({ appUrl, code, state, cookieState }) {
      if (!state || !cookieState || state !== cookieState) throw new Error("state");
      const rec = store.takeLogin(key(String(state)));
      if (!rec || !rec.google || rec.exp < Date.now()) throw new Error("state");
      if (!code) throw new Error("cancelled");
      const r = await fetchImpl(tokenUrl, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ code: String(code), client_id: clientId, client_secret: secret, redirect_uri: appUrl + "/auth/google/callback", grant_type: "authorization_code", code_verifier: rec.verifier }),
        signal: AbortSignal.timeout(10000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.id_token) throw new Error("token");
      let claims;
      try { claims = JSON.parse(Buffer.from(String(d.id_token).split(".")[1], "base64url").toString("utf8")); } catch { throw new Error("token"); }
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!ISSUERS.includes(claims.iss) || !aud.includes(clientId) || !(claims.exp * 1000 > Date.now()) || claims.nonce !== rec.nonce || !claims.sub) throw new Error("token");
      // Nur bestätigte Adressen: sonst könnte jemand ein fremdes Konto über dessen Mailadresse übernehmen
      if (claims.email_verified !== true && claims.email_verified !== "true") throw new Error("unverified");
      return { sub: String(claims.sub), email: String(claims.email || "").trim().toLowerCase(), next: rec.next, ref: rec.ref || null, linkTo: rec.linkTo || null };
    },
  };
}

module.exports = { createGoogleLogin, checkGoogleEnv };
