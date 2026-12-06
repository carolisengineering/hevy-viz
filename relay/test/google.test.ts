import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { exchangeGoogleCode, googleAuthUrl } from "../src/google.ts";
import { idToken, validClaims } from "./helpers.ts";

function fakeGoogle(claims: Record<string, unknown>, status = 200) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ id_token: idToken(claims), access_token: "unused" }), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchFn: fetchFn as typeof fetch };
}

describe("google", () => {
  it("builds the sign-in URL", () => {
    const url = new URL(googleAuthUrl(env, "the-state", "the-nonce", "the-challenge"));
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: env.GOOGLE_CLIENT_ID,
      response_type: "code",
      scope: "openid email",
      redirect_uri: `${env.RELAY_ORIGIN}/auth/google/callback`,
      state: "the-state",
      nonce: "the-nonce",
      code_challenge: "the-challenge",
      code_challenge_method: "S256",
      prompt: "select_account",
    });
  });

  it("accepts a valid Google answer", async () => {
    const { calls, fetchFn } = fakeGoogle(validClaims("n-1"));
    expect(await exchangeGoogleCode(env, "the-code", "the-verifier", "n-1", fetchFn)).toEqual({
      sub: "109876543210",
      email: "sam@example.com",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0]!.init?.method).toBe("POST");
    const body = new URLSearchParams(String(calls[0]!.init?.body));
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: "the-verifier",
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${env.RELAY_ORIGIN}/auth/google/callback`,
    });
    // Google also issues tokens with the bare issuer.
    const bare = fakeGoogle(validClaims("n-1", { iss: "accounts.google.com" }));
    expect(await exchangeGoogleCode(env, "c", "v", "n-1", bare.fetchFn)).not.toBeNull();
  });

  it("rejects a wrong aud, iss, nonce, an expired token or an unverified email", async () => {
    const now = Math.floor(Date.now() / 1000);
    const bad: Record<string, unknown>[] = [
      { aud: "someone-else" },
      { aud: [env.GOOGLE_CLIENT_ID] },
      { iss: "https://evil.example" },
      { nonce: "other-nonce" },
      { nonce: undefined },
      { exp: now - 1 },
      { exp: String(now + 3600) },
      { email_verified: false },
      { email_verified: "true" },
      { sub: "" },
      { sub: 42 },
      { email: undefined },
    ];
    for (const overrides of bad) {
      const { fetchFn } = fakeGoogle(validClaims("n-1", overrides));
      expect(await exchangeGoogleCode(env, "c", "v", "n-1", fetchFn), JSON.stringify(overrides)).toBeNull();
    }
  });

  it("returns null when Google refuses or answers nonsense", async () => {
    const refused = fakeGoogle(validClaims("n-1"), 400);
    expect(await exchangeGoogleCode(env, "c", "v", "n-1", refused.fetchFn)).toBeNull();
    const nonsense = (async () => new Response("not json")) as unknown as typeof fetch;
    expect(await exchangeGoogleCode(env, "c", "v", "n-1", nonsense)).toBeNull();
    const noToken = (async () => Response.json({ access_token: "x" })) as unknown as typeof fetch;
    expect(await exchangeGoogleCode(env, "c", "v", "n-1", noToken)).toBeNull();
    const garbled = (async () => Response.json({ id_token: "a.%%%.c" })) as unknown as typeof fetch;
    expect(await exchangeGoogleCode(env, "c", "v", "n-1", garbled)).toBeNull();
    const down = (async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    expect(await exchangeGoogleCode(env, "c", "v", "n-1", down)).toBeNull();
  });
});
