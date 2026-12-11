// OAuth 2.1 für den MCP-Connector: damit claude.ai, Claude Code, ChatGPT und Gemini sich im Namen
// eines Nutzers anmelden können, ohne dass jemand einen API-Schlüssel kopiert.
//
// Ablauf (so wie claude.ai es verlangt, siehe claude.com/docs/connectors/building/authentication):
//  1. /mcp ohne Token → 401 mit WWW-Authenticate: Bearer resource_metadata="…"
//  2. Client liest /.well-known/oauth-protected-resource[/mcp] und /.well-known/oauth-authorization-server
//  3. Client registriert sich selbst (Dynamic Client Registration, POST /oauth/register)
//  4. Browser → /oauth/authorize (PKCE S256) → Zustimmungsseite /connect (mit E-Mail-Login, falls nötig)
//  5. Redirect mit Code → POST /oauth/token tauscht ihn gegen Access-Token (1 h) und Refresh-Token (30 Tage, rotiert)
// Tokens und Codes werden nur als Hash gespeichert. Im Dashboard sieht man verbundene Apps und kann sie trennen.
"use strict";
const crypto = require("crypto");

const CODE_TTL = 5 * 60 * 1000;
const REQUEST_TTL = 15 * 60 * 1000;          // Zeit für Login + Zustimmung
const ACCESS_TTL = 60 * 60 * 1000;
const REFRESH_TTL = 30 * 24 * 3600 * 1000;
const CLIENT_TTL = 90 * 24 * 3600 * 1000;    // ungenutzte Registrierungen verfallen
const SCOPE = "games";

const rand = (n = 32) => crypto.randomBytes(n).toString("base64url");
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const s256 = (v) => crypto.createHash("sha256").update(String(v)).digest("base64url");

// Erlaubte Rücksprung-Adressen: https überall, http nur für Loopback (Claude Code, Desktop-Clients).
function checkRedirect(u) {
  let url; try { url = new URL(u); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}
// Loopback-Adressen werden ohne Port verglichen (RFC 8252 7.3): Claude Code nimmt jedes Mal einen anderen Port.
function sameRedirect(registered, given) {
  if (registered === given) return true;
  let a, b; try { a = new URL(registered); b = new URL(given); } catch { return false; }
  const loop = (u) => u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  return loop(a) && loop(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}

class OAuthError extends Error {
  constructor(code, description, status = 400) { super(description); this.code = code; this.status = status; }
}

function createOAuth({ store, siteName }) {
  const clients = store.bucket("clients");
  const requests = store.bucket("requests");
  const codes = store.bucket("codes");
  const grants = store.bucket("grants");
  const tokens = store.bucket("tokens");

  function metadata(issuer) {
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [SCOPE, "offline_access"],
      service_documentation: `${issuer}/developers`,
    };
  }
  function resourceMetadata(issuer) {
    return {
      resource: `${issuer}/mcp`,
      authorization_servers: [issuer],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: siteName,
      resource_documentation: `${issuer}/developers`,
    };
  }
  const challenge = (issuer) => `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`;

  // ---------- Dynamic Client Registration (RFC 7591) ----------
  function register(body) {
    const uris = Array.isArray(body && body.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (!uris.length || uris.length > 10 || !uris.every(checkRedirect)) throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https URLs (or http on localhost).");
    const method = body.token_endpoint_auth_method || "none";
    if (method !== "none") throw new OAuthError("invalid_client_metadata", "Only public clients (token_endpoint_auth_method none) are supported.");
    const grantTypes = body.grant_types || ["authorization_code", "refresh_token"];
    if (!Array.isArray(grantTypes) || grantTypes.some(g => !["authorization_code", "refresh_token"].includes(g))) throw new OAuthError("invalid_client_metadata", "Unsupported grant_types.");
    const name = String(body.client_name || "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60) || "Unnamed app";
    const id = "c_" + rand(16);
    const now = Date.now();
    clients.put(id, { id, name, redirectUris: uris, createdAt: now, exp: now + CLIENT_TTL });
    return {
      client_id: id, client_id_issued_at: Math.floor(now / 1000), client_name: name, redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
    };
  }

  // ---------- Autorisierung: Anfrage prüfen und für die Zustimmungsseite merken ----------
  // Liefert entweder { error } (kein sicherer Rücksprung möglich: Fehlerseite zeigen),
  // { redirect } (Fehler an den Client zurückmelden) oder { requestId }.
  function startAuthorization(q) {
    const client = clients.get(q.get("client_id") || "");
    if (!client) return { error: "Unknown app. Please remove the connector and add it again." };
    const redirectUri = q.get("redirect_uri") || (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
    if (!redirectUri || !client.redirectUris.some(r => sameRedirect(r, redirectUri))) return { error: "This app tried to send you to an address it didn't register." };
    const back = (error, description) => {
      const u = new URL(redirectUri);
      u.searchParams.set("error", error);
      if (description) u.searchParams.set("error_description", description);
      if (q.get("state")) u.searchParams.set("state", q.get("state"));
      return { redirect: u.toString() };
    };
    if (q.get("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
    const cc = q.get("code_challenge") || "";
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(cc)) return back("invalid_request", "PKCE with S256 is required.");
    const id = rand(18);
    requests.put(id, {
      id, clientId: client.id, redirectUri, state: q.get("state") || null, codeChallenge: cc,
      resource: q.get("resource") || null, exp: Date.now() + REQUEST_TTL,
    });
    return { requestId: id };
  }

  function requestInfo(id) {
    const r = requests.get(String(id || ""));
    if (!r || r.exp < Date.now()) return null;
    const client = clients.get(r.clientId);
    if (!client) return null;
    let host = ""; try { host = new URL(r.redirectUri).host; } catch { /* geprüft */ }
    return { request: r, client, redirectHost: host, loopback: /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) };
  }

  // Nutzer hat zugestimmt (approve=true) oder abgelehnt: Rücksprung-URL für den Browser
  function decide(id, user, approve) {
    const info = requestInfo(id);
    if (!info) return null;
    const { request: r, client } = info;
    requests.del(r.id);
    const u = new URL(r.redirectUri);
    if (r.state) u.searchParams.set("state", r.state);
    if (!approve) { u.searchParams.set("error", "access_denied"); return u.toString(); }
    const code = rand(32);
    codes.put(hash(code), { userId: user.id, clientId: client.id, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge, resource: r.resource, exp: Date.now() + CODE_TTL });
    u.searchParams.set("code", code);
    return u.toString();
  }

  // ---------- Token-Endpunkt ----------
  function issue(grant) {
    const access = "at_" + rand(32), refresh = "rt_" + rand(32);
    const now = Date.now();
    tokens.put(hash(access), { kind: "access", grantId: grant.id, exp: now + ACCESS_TTL });
    tokens.put(hash(refresh), { kind: "refresh", grantId: grant.id, exp: now + REFRESH_TTL });
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: SCOPE };
  }
  function revokeGrant(grantId) {
    tokens.delWhere(t => t.grantId === grantId);
    grants.del(grantId);
  }

  function token(form) {
    const type = form.get("grant_type");
    const clientId = form.get("client_id") || "";
    if (type === "authorization_code") {
      const rec = codes.get(hash(form.get("code") || ""));
      if (rec) codes.del(hash(form.get("code")));          // Codes gelten genau einmal
      if (!rec || rec.exp < Date.now()) throw new OAuthError("invalid_grant", "The code is invalid or expired.");
      if (rec.clientId !== clientId) throw new OAuthError("invalid_grant", "The code was issued to another client.");
      if (form.get("redirect_uri") && form.get("redirect_uri") !== rec.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri does not match.");
      if (!form.get("code_verifier") || s256(form.get("code_verifier")) !== rec.codeChallenge) throw new OAuthError("invalid_grant", "PKCE verification failed.");
      const client = clients.get(clientId);
      if (!client) throw new OAuthError("invalid_client", "Unknown client.", 401);
      clients.update(clientId, { exp: null });             // benutzte Registrierungen verfallen nicht
      const now = Date.now();
      const id = "g_" + rand(12);
      const g = grants.put(id, { id, userId: rec.userId, clientId, clientName: client.name, createdAt: now, lastUsedAt: now, exp: now + REFRESH_TTL });
      return issue(g);
    }
    if (type === "refresh_token") {
      const presented = form.get("refresh_token") || "";
      const t = tokens.get(hash(presented));
      if (!t || t.kind !== "refresh" || t.exp < Date.now()) {
        // Ein schon ersetzter Refresh-Token taucht wieder auf: vermutlich gestohlen, ganze Verbindung trennen
        const reused = grants.values().find(g => g.oldRefresh === hash(presented));
        if (reused) revokeGrant(reused.id);
        throw new OAuthError("invalid_grant", "The refresh token is invalid or expired.");
      }
      const g = grants.get(t.grantId);
      if (!g || g.clientId !== clientId) throw new OAuthError("invalid_grant", "The refresh token was issued to another client.");
      tokens.del(hash(presented));                          // rotieren: alter Token ist sofort ungültig
      tokens.delWhere(x => x.grantId === g.id && x.kind === "access");
      grants.update(g.id, { oldRefresh: hash(presented), lastUsedAt: Date.now(), exp: Date.now() + REFRESH_TTL });
      return issue(g);
    }
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }

  function revoke(form) {
    const t = tokens.get(hash(form.get("token") || ""));
    if (t) revokeGrant(t.grantId); // App trennt sich: alle Tokens dieser Verbindung weg
  }

  // Bearer-Token einer Anfrage prüfen: liefert { user, via: "oauth", grant } oder null
  function identify(req, userById) {
    const m = String(req.headers.authorization || "").match(/^Bearer\s+(at_[A-Za-z0-9_-]+)$/);
    if (!m) return null;
    const t = tokens.get(hash(m[1]));
    if (!t || t.kind !== "access" || t.exp < Date.now()) return null;
    const g = grants.get(t.grantId);
    const user = g && userById(g.userId);
    if (!user) return null;
    if (Date.now() - (g.lastUsedAt || 0) > 60 * 1000) grants.update(g.id, { lastUsedAt: Date.now() });
    return { user, via: "oauth", grant: g };
  }

  return {
    SCOPE, metadata, resourceMetadata, challenge, register, startAuthorization, requestInfo, decide, token, revoke, identify,
    grantsFor(userId) {
      return grants.values().filter(g => g.userId === userId).sort((a, b) => b.createdAt - a.createdAt)
        .map(g => ({ id: g.id, name: g.clientName, createdAt: g.createdAt, lastUsedAt: g.lastUsedAt }));
    },
    disconnect(userId, grantId) {
      const g = grants.get(grantId);
      if (!g || g.userId !== userId) return false;
      revokeGrant(g.id); return true;
    },
    disconnectAll(userId) { for (const g of grants.values()) if (g.userId === userId) revokeGrant(g.id); },
  };
}

module.exports = { createOAuth, OAuthError, checkRedirect, sameRedirect };
