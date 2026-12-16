// Signature sign-in for a browser: Authorization Code + PKCE (S256), public client, no secret.
// The access token lives only in memory (never in localStorage); the PKCE verifier and state live in
// sessionStorage for the one round trip and are deleted on return. No refresh token is asked for: when
// the token expires the person signs in again (Signature remembers them, so it is one click).

const KEY = "proto-viewer.signin";
let session = null; // {token, expiresAt, claims}

function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function random(n = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

async function endpoints(issuer) {
  // RFC 8414 metadata for an issuer with a path lives at /.well-known/oauth-authorization-server/<path>.
  const u = new URL(issuer);
  const tries = [
    `${u.origin}/.well-known/oauth-authorization-server${u.pathname.replace(/\/$/, "")}`,
    `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
  ];
  for (const t of tries) {
    try {
      const r = await fetch(t);
      if (r.ok) {
        const m = await r.json();
        if (m.authorization_endpoint && m.token_endpoint) return m;
      }
    } catch (_) { /* try the next one */ }
  }
  const base = issuer.replace(/\/$/, "");
  return { authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token` };
}

function decodeClaims(jwt) {
  try {
    const p = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(p))));
  } catch (_) {
    return {};
  }
}

export function redirectUri() {
  return `${location.origin}${location.pathname}`;
}

export async function signIn(cfg) {
  const ep = await endpoints(cfg.issuer);
  const verifier = random(48);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const state = random(16);
  const nonce = random(16);
  sessionStorage.setItem(KEY, JSON.stringify({ verifier, state, nonce, token_endpoint: ep.token_endpoint,
    hash: location.hash }));
  const q = new URLSearchParams({
    response_type: "code", client_id: cfg.clientId, redirect_uri: redirectUri(), scope: cfg.scope,
    state, nonce, code_challenge: challenge, code_challenge_method: "S256",
  });
  location.assign(`${ep.authorization_endpoint}?${q}`);
}

// Call once at start. Returns true when this page load finished a sign-in.
export async function completeSignIn(cfg) {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return false;
  const saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
  sessionStorage.removeItem(KEY);
  history.replaceState(null, "", redirectUri() + (saved?.hash || ""));
  if (q.has("error")) throw new Error(`Signature said: ${q.get("error_description") || q.get("error")}`);
  if (!saved || saved.state !== q.get("state")) throw new Error("Sign-in answer did not match this page (state). Please sign in again.");
  const body = new URLSearchParams({
    grant_type: "authorization_code", code: q.get("code"), redirect_uri: redirectUri(),
    client_id: cfg.clientId, code_verifier: saved.verifier,
  });
  const r = await fetch(saved.token_endpoint, { method: "POST", body,
    headers: { "content-type": "application/x-www-form-urlencoded" } });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !tok.access_token) throw new Error(`Signature did not issue a token (${r.status} ${tok.error_description || tok.error || ""})`);
  if (tok.id_token) {
    const idc = decodeClaims(tok.id_token);
    if (idc.nonce && idc.nonce !== saved.nonce) throw new Error("Sign-in answer did not match this page (nonce).");
  }
  const claims = decodeClaims(tok.access_token);
  const expiresAt = Date.now() + 1000 * (tok.expires_in || (claims.exp ? claims.exp - Date.now() / 1000 : 3600));
  session = { token: tok.access_token, expiresAt, claims };
  return true;
}

// Development only: a fixed token for a local Proto (never used against a hosted Proto).
export function useDevToken(token) {
  session = { token, expiresAt: Date.now() + 864e5, claims: { email: "local development" } };
}

export function current() {
  if (session && Date.now() > session.expiresAt - 30e3) session = null;
  return session;
}

export function signOut() {
  session = null;
}

export function who() {
  const c = session?.claims || {};
  return c.email || c.name || c.sub || "";
}
