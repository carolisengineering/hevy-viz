import type { Env } from "./env.ts";
import { toBase64Url } from "./token.ts";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

export function callbackUrl(env: Env): string {
  return `${env.RELAY_ORIGIN}/auth/google/callback`;
}

export function googleAuthUrl(env: Env, state: string, nonce: string, codeChallenge: string): string {
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    response_type: "code",
    scope: "openid email",
    redirect_uri: callbackUrl(env),
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${AUTH_URL}?${params}`;
}

// A random PKCE verifier and its S256 challenge.
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: toBase64Url(new Uint8Array(digest)) };
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1]!)) return null;
  try {
    const binary = atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/"));
    const value: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// Trades Google's code for an ID token and returns who signed in, or null.
// The token comes straight from Google's token endpoint over TLS, so its
// claims are checked without fetching Google's keys (OpenID Connect Core
// 3.1.3.7). Nothing from Google's answer is logged.
export async function exchangeGoogleCode(
  env: Env,
  code: string,
  verifier: string,
  nonce: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ sub: string; email: string } | null> {
  let answer: unknown;
  try {
    const response = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: callbackUrl(env),
      }).toString(),
    });
    if (!response.ok) return null;
    answer = await response.json();
  } catch {
    return null;
  }
  const idToken = (answer as { id_token?: unknown } | null)?.id_token;
  if (typeof idToken !== "string") return null;
  const claims = decodeJwtPayload(idToken);
  if (!claims) return null;
  const { iss, aud, exp, sub, email } = claims;
  if (typeof iss !== "string" || !ISSUERS.has(iss)) return null;
  if (aud !== env.GOOGLE_CLIENT_ID) return null;
  if (typeof exp !== "number" || exp * 1000 <= Date.now()) return null;
  if (typeof claims.nonce !== "string" || claims.nonce !== nonce) return null;
  if (claims.email_verified !== true) return null;
  if (typeof sub !== "string" || sub === "" || typeof email !== "string" || email === "") return null;
  return { sub, email };
}
