const TOKEN_PATTERN = /^([0-9a-f]{64})\.[A-Za-z0-9_-]{43}$/;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return toHex(new Uint8Array(digest));
}

// The token is `<durable object id hex>.<32 random bytes, base64url>`. The
// prefix routes to the right object; only the hash of the whole token is stored.
export async function newConnectorToken(idHex: string): Promise<{ token: string; hash: string }> {
  const secret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const token = `${idHex}.${secret}`;
  return { token, hash: await sha256Hex(token) };
}

export function tokenObjectId(token: string): string | null {
  return TOKEN_PATTERN.exec(token)?.[1] ?? null;
}

export function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
