import type { Env } from "./env.ts";

export const SESSION_COOKIE = "__Host-hv-session";
export const GOOGLE_COOKIE = "__Host-hv-google";

export interface Session {
  sub: string;
  email: string;
  exp: number;
}

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signValue<T extends { exp: number }>(payload: T, secret: string): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), encoder.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyValue<T>(value: string, secret: string, now = Date.now()): Promise<T | null> {
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts as [string, string];
  const sigBytes = fromBase64Url(sig);
  const bodyBytes = fromBase64Url(body);
  if (!sigBytes || !bodyBytes) return null;
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), sigBytes, encoder.encode(body));
  if (!valid) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(bodyBytes)) as T & { exp?: unknown };
    if (typeof payload.exp !== "number" || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function cookieHeader(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Max-Age=${maxAgeSeconds}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

export async function readSession(request: Request, env: Env): Promise<Session | null> {
  const value = readCookie(request, SESSION_COOKIE);
  if (!value) return null;
  const session = await verifyValue<Partial<Session>>(value, env.COOKIE_SECRET);
  // The Google-flow cookie is signed with the same secret, so check the shape.
  if (!session || typeof session.sub !== "string" || session.sub === "") return null;
  if (typeof session.email !== "string" || session.email === "") return null;
  return session as Session;
}
