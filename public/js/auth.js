// Signature sign-in for a browser: Authorization Code + PKCE (S256), public client, no secret.
// The access token lives only in memory (never in localStorage); the PKCE verifier and state live in
// sessionStorage for the one round trip and are deleted on return. Signature access tokens are short
// (about 5 minutes). If Signature also returns a refresh token it is kept in memory only and used before
// expiry; otherwise the person continues in a small sign-in window (Signature remembers them, one click),
// which keeps the page, the loaded model and the changes as they are.

const KEY = "proto-viewer.signin";
let session = null; // {token, refresh, expiresAt, claims}
let had = false;    // someone was signed in on this page (so an ended session says "continue", not "sign in")
let tokenEndpoint = null, clientId = null, timer = null, popup = null;
let changed = () => {};
export function onChange(fn) { changed = fn; }

function setSession(tok) {
  const claims = decodeClaims(tok.access_token);
  const expiresAt = Date.now() + 1000 * (tok.expires_in || (claims.exp ? claims.exp - Date.now() / 1000 : 300));
  session = { token: tok.access_token, refresh: tok.refresh_token || session?.refresh || null, expiresAt, claims };
  had = true;
  clearTimeout(timer);
  // Renew a minute before expiry (or halfway through a very short token).
  const wait = Math.max(5e3, Math.min(expiresAt - Date.now() - 60e3, (expiresAt - Date.now()) / 2));
  timer = setTimeout(() => { if (session?.refresh) refresh(); else changed(); }, wait);
  changed();
}

async function exchange(body) {
  const r = await fetch(tokenEndpoint, { method: "POST", body: new URLSearchParams(body),
    headers: { "content-type": "application/x-www-form-urlencoded" } });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !tok.access_token) throw new Error(`Signature did not issue a token (${r.status} ${tok.error_description || tok.error || ""})`);
  return tok;
}

async function refresh() {
  try {
    setSession(await exchange({ grant_type: "refresh_token", refresh_token: session.refresh, client_id: clientId }));
  } catch (_) {
    if (session) session.refresh = null;   // fall back to the sign-in window
    changed();
  }
}

// True while the token is close to expiry and cannot renew itself: the page offers "Stay signed in".
export function expiringSoon() {
  return !!session && !session.refresh && session.expiresAt - Date.now() < 90e3;
}
export function ended() { return had && !current(); }
export function expire() { session = null; changed(); }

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

// Continue a session in a small window, keeping this page as it is. Call from a click (popup blockers).
export async function continueInWindow(cfg) {
  const w = window.open("about:blank", "proto-viewer-signin", "width=520,height=680");
  if (!w) throw new Error("The browser blocked the sign-in window. Allow pop-ups for this site, or use Sign in (reloads the page).");
  const ep = await endpoints(cfg.issuer);
  tokenEndpoint = ep.token_endpoint; clientId = cfg.clientId;
  const verifier = random(48);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const state = random(16), nonce = random(16);
  popup = { verifier, state, nonce };
  w.location.href = `${ep.authorization_endpoint}?${new URLSearchParams({
    response_type: "code", client_id: cfg.clientId, redirect_uri: redirectUri(), scope: cfg.scope,
    state, nonce, code_challenge: challenge, code_challenge_method: "S256" })}`;
}

// The sign-in window answers over a same-origin channel (works even if the sign-in page cut window.opener).
const channel = "BroadcastChannel" in window ? new BroadcastChannel("proto-viewer-signin") : null;
async function onCode(data) {
  if (data?.type !== "proto-viewer-code" || !popup) return;
  const q = new URLSearchParams(data.search || "");
  if (q.get("state") !== popup.state && !q.has("error")) return;   // another tab's answer
  const p = popup; popup = null;
  try {
    if (q.has("error")) throw new Error(`Signature said: ${q.get("error_description") || q.get("error")}`);
    if (q.get("state") !== p.state) throw new Error("Sign-in answer did not match this page (state).");
    const tok = await exchange({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: redirectUri(),
      client_id: clientId, code_verifier: p.verifier });
    if (tok.id_token) { const idc = decodeClaims(tok.id_token); if (idc.nonce && idc.nonce !== p.nonce) throw new Error("nonce mismatch"); }
    setSession(tok);
  } catch (e) { changed(e); }
}
if (channel) channel.onmessage = (ev) => onCode(ev.data);
window.addEventListener("message", (ev) => { if (ev.origin === location.origin) onCode(ev.data); });

// In the sign-in window: hand the answer to the page that opened it and close. Returns true if it did.
// A redirect sign-in keeps its verifier in this tab's sessionStorage; an answer with none here belongs to
// the page that opened this window.
export function handOffToOpener() {
  const q = new URLSearchParams(location.search);
  if (!(q.has("code") || q.has("error"))) return false;
  const mine = JSON.parse(sessionStorage.getItem(KEY) || "null");
  if (mine && mine.state === q.get("state")) return false;
  const msg = { type: "proto-viewer-code", search: location.search };
  if (channel) channel.postMessage(msg);
  try { window.opener?.postMessage(msg, location.origin); } catch (_) { /* opener cut by the sign-in page */ }
  history.replaceState(null, "", redirectUri());
  document.body.innerHTML = "<p style='font:14px sans-serif;padding:24px'>Signed in. You can close this window.</p>";
  setTimeout(() => window.close(), 300);
  return true;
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
  tokenEndpoint = saved.token_endpoint; clientId = cfg.clientId;
  const tok = await exchange(Object.fromEntries(body));
  if (tok.id_token) {
    const idc = decodeClaims(tok.id_token);
    if (idc.nonce && idc.nonce !== saved.nonce) throw new Error("Sign-in answer did not match this page (nonce).");
  }
  setSession(tok);
  return true;
}

// Development only: a fixed token for a local Proto (never used against a hosted Proto).
export function useDevToken(token) {
  session = { token, expiresAt: Date.now() + 864e5, claims: { email: "local development" } };
}

export function current() {
  if (session && Date.now() > session.expiresAt - 10e3) return null;
  return session;
}

export function signOut() {
  session = null; had = false; clearTimeout(timer);
}

export function who() {
  const c = session?.claims || {};
  return c.email || c.name || c.sub || "";
}
