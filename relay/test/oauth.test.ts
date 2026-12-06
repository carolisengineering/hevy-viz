import { getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authorize, safeNext } from "../src/auth.ts";
import { GOOGLE_COOKIE, readSession, SESSION_COOKIE, signValue } from "../src/cookies.ts";
import type { Env } from "../src/env.ts";
import { providerOptions } from "../src/index.ts";
import {
  accessToken,
  authorizeUrl,
  CLIENT_REDIRECT,
  consentForm,
  createClient,
  idToken,
  openConsent,
  ORIGIN,
  pkce,
  sessionCookie,
  setCookies,
  userStub,
  validClaims,
  worker,
} from "./helpers.ts";

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'";

afterEach(() => vi.restoreAllMocks());

const get = (path: string, headers: Record<string, string> = {}) => worker(new Request(`${ORIGIN}${path}`, { headers }));

// Starts Google sign-in; returns the Google cookie and the state and nonce the relay sent to Google.
async function startSignIn(next: string | null) {
  const query = next === null ? "" : `?next=${encodeURIComponent(next)}`;
  const response = await get(`/auth/google/start${query}`);
  expect(response.status).toBe(302);
  const google = new URL(response.headers.get("Location")!);
  const cookie = setCookies(response).find((c) => c.startsWith(`${GOOGLE_COOKIE}=`))!;
  return {
    google,
    cookie,
    state: google.searchParams.get("state")!,
    nonce: google.searchParams.get("nonce")!,
  };
}

// Google's token endpoint, faked: answers with an ID token for this nonce and records the calls.
function fakeGoogle(nonce: string, overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    if (url !== "https://oauth2.googleapis.com/token") throw new Error(`unexpected fetch ${url}`);
    return Response.json({ id_token: idToken(validClaims(nonce, overrides)) });
  });
  return calls;
}

const callback = (state: string, cookie: string, code = "google-code") =>
  get(`/auth/google/callback?state=${encodeURIComponent(state)}&code=${code}`, { Cookie: cookie });

describe("OAuth discovery", () => {
  it("advertises CIMD and public clients, and no registration endpoint", async () => {
    const response = await get("/.well-known/oauth-authorization-server");
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
    expect(metadata.registration_endpoint).toBeUndefined();
    expect(metadata.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
    expect(metadata.token_endpoint).toBe(`${ORIGIN}/oauth/token`);
    expect(metadata.scopes_supported).toEqual(["mcp", "offline_access"]);
    expect((await worker(new Request(`${ORIGIN}/oauth/register`, { method: "POST", body: "{}" }))).status).toBe(404);
  });

  it("publishes protected resource metadata for /mcp", async () => {
    const response = await get("/.well-known/oauth-protected-resource/mcp");
    const metadata = (await response.json()) as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
    expect(metadata.resource).toBe(`${ORIGIN}/mcp`);
    expect(metadata.authorization_servers[0]).toBe(ORIGIN);
    expect(metadata.scopes_supported).toEqual(["mcp"]);
  });

  it("answers /mcp without a token with 401 and a resource_metadata challenge", async () => {
    const response = await worker(new Request(`${ORIGIN}/mcp`, { method: "POST", body: "{}" }));
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("only keeps a fallback copy of claude.ai's metadata documents", () => {
    const fallback = providerOptions(ORIGIN).clientIdMetadataDocumentFallback;
    if (typeof fallback !== "object") throw new Error("expected fallback options");
    expect(fallback.eligible!("https://claude.ai/oauth/mcp-oauth-client-metadata")).toBe(true);
    expect(fallback.eligible!("https://claude.ai.evil.example/x")).toBe(false);
    expect(fallback.eligible!("https://evil.example/https://claude.ai/")).toBe(false);
  });
});

describe("/authorize", () => {
  it("sends a signed-out /authorize to Google sign-in, keeping the request", async () => {
    const clientId = await createClient();
    const url = new URL(authorizeUrl(clientId, (await pkce()).challenge));
    const response = await get(`${url.pathname}${url.search}`);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location")!, ORIGIN);
    expect(location.origin).toBe(ORIGIN);
    expect(location.pathname).toBe("/auth/google/start");
    expect(location.searchParams.get("next")).toBe(`${url.pathname}${url.search}`);
  });

  it("shows the consent page with the required facts", async () => {
    const clientId = await createClient();
    const { response, html, handle } = await openConsent("sub-1", "sam@example.com", clientId, (await pkce()).challenge);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("Content-Security-Policy")).toBe(
      CSP.replace("https://accounts.google.com", "https://accounts.google.com https://client.test"),
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(html).toContain("Let Test client use hevy-viz as sam@example.com?");
    expect(html).toContain("This app registered itself; its name is not verified.");
    expect(html).toContain("Access will be sent to client.test.");
    expect(html).not.toContain("an app on your computer");
    expect(html).not.toContain("<script");
    expect(handle).not.toBe("");
    expect(html).toContain('value="approve"');
    expect(html).toContain('value="deny"');
  });

  it("warns when access goes to an app on this computer", async () => {
    const redirect = "http://127.0.0.1:33418/callback";
    const clientId = await createClient("Local app", redirect);
    const { html, response } = await openConsent("sub-1", "sam@example.com", clientId, (await pkce()).challenge, redirect);
    expect(html).toContain("Access will be sent to 127.0.0.1.");
    expect(html).toContain(
      "This sends access to an app on your computer. Continue only if you just started signing in from it.",
    );
    expect(response.headers.get("Content-Security-Policy")).toContain("http://127.0.0.1:33418;");
  });

  it("names a metadata-document client's domain", async () => {
    const clientId = "https://client.example/oauth/metadata.json";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== clientId) throw new Error(`unexpected fetch ${url}`);
      return Response.json({
        client_id: clientId,
        client_name: "Example <b>Chat</b>",
        redirect_uris: ["https://client.example/cb"],
        token_endpoint_auth_method: "none",
      });
    });
    const { html } = await openConsent("sub-1", "sam@example.com", clientId, (await pkce()).challenge, "https://client.example/cb");
    expect(html).toContain("Let Example &#60;b&#62;Chat&#60;/b&#62; use hevy-viz as sam@example.com?");
    expect(html).toContain("Published by client.example.");
  });

  it("escapes the client's name on the consent page", async () => {
    const clientId = await createClient("<img src=x onerror=alert(1)>");
    const { html } = await openConsent("sub-1", "o'neil<b>@example.com", clientId, (await pkce()).challenge);
    expect(html).toContain("&#60;img src=x onerror=alert(1)&#62;");
    expect(html).not.toContain("<img");
    expect(html).toContain("o&#39;neil&#60;b&#62;@example.com");
    expect(html).not.toContain("<b>");
  });

  it("renders a request with an unknown client locally", async () => {
    const url = new URL(authorizeUrl("no-such-client", (await pkce()).challenge));
    const response = await get(`${url.pathname}${url.search}`, { Cookie: await sessionCookie("sub-1", "a@example.com") });
    expect(response.status).toBe(400);
    expect(response.headers.get("Location")).toBeNull();
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  });

  it("redirects a validated request's error back to the client", async () => {
    const clientId = await createClient();
    const url = new URL(authorizeUrl(clientId, (await pkce()).challenge));
    url.searchParams.set("response_type", "token");
    const response = await get(`${url.pathname}${url.search}`, { Cookie: await sessionCookie("sub-1", "a@example.com") });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location")!);
    expect(`${location.origin}${location.pathname}`).toBe("https://client.test/cb");
    expect(location.searchParams.get("error")).toBeTruthy();
    expect(location.searchParams.get("state")).toBe("client-state");
  });

  it("sends Deny back to the client as access_denied", async () => {
    const clientId = await createClient();
    const { handle, cookie } = await openConsent("sub-1", "a@example.com", clientId, (await pkce()).challenge);
    const response = await worker(consentForm(cookie, { handle, decision: "deny" }));
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location")!);
    expect(`${location.origin}${location.pathname}`).toBe("https://client.test/cb");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("code")).toBeNull();
  });

  it("refuses a used, forged or foreign-browser handle", async () => {
    const clientId = await createClient();
    const { handle, cookie } = await openConsent("sub-1", "a@example.com", clientId, (await pkce()).challenge);
    const session = await sessionCookie("sub-1", "a@example.com");
    // Another browser: the session is there, the consent cookie is not.
    const foreign = await worker(consentForm(session, { handle, sub: "sub-1", decision: "approve" }));
    expect(foreign.status).toBe(400);
    expect(foreign.headers.get("Location")).toBeNull();
    const forged = await worker(consentForm(cookie, { handle: "forged", sub: "sub-1", decision: "approve" }));
    expect(forged.status).toBe(400);
    expect((await worker(consentForm(cookie, { handle, sub: "sub-1", decision: "approve" }))).status).toBe(302);
    const again = await worker(consentForm(cookie, { handle, sub: "sub-1", decision: "approve" }));
    expect(again.status).toBe(400);
  });

  it("refuses Allow when the session changed to another account since the page was shown", async () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const clientId = await createClient();
    const { html, handle, cookie } = await openConsent(a, "a@example.com", clientId, (await pkce()).challenge);
    expect(html).toContain(`name="sub" value="${a}"`);
    // Same browser (consent cookie kept), but now signed in as B; the form still carries A.
    const asB = cookie
      .split("; ")
      .filter((c) => !c.startsWith(`${SESSION_COOKIE}=`))
      .concat(await sessionCookie(b, "b@example.com"))
      .join("; ");
    const switched = await worker(consentForm(asB, { handle, sub: a, decision: "approve" }));
    expect(switched.status).toBe(400);
    expect(switched.headers.get("Location")).toBeNull();
    expect(await switched.text()).toContain("You switched Google accounts. Start connecting again from your chatbot.");
    const oauth = getOAuthApi(providerOptions(ORIGIN), env);
    expect((await oauth.listUserGrants(a)).items).toEqual([]);
    expect((await oauth.listUserGrants(b)).items).toEqual([]);
    // A form with no sub is refused the same way.
    expect((await worker(consentForm(cookie, { handle, decision: "approve" }))).status).toBe(400);
    // The handle wasn't used up: A can still allow.
    const allowed = await worker(consentForm(cookie, { handle, sub: a, decision: "approve" }));
    expect(allowed.status).toBe(302);
    expect(new URL(allowed.headers.get("Location")!).searchParams.get("code")).toBeTruthy();
    // Deny needs no account check.
    const other = await openConsent(a, "a@example.com", clientId, (await pkce()).challenge);
    const denyCookie = other.cookie
      .split("; ")
      .filter((c) => !c.startsWith(`${SESSION_COOKIE}=`))
      .concat(await sessionCookie(b, "b@example.com"))
      .join("; ");
    const denied = await worker(consentForm(denyCookie, { handle: other.handle, sub: a, decision: "deny" }));
    expect(new URL(denied.headers.get("Location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("refuses Allow without a session", async () => {
    const clientId = await createClient();
    const { handle, cookie } = await openConsent("sub-1", "a@example.com", clientId, (await pkce()).challenge);
    const withoutSession = cookie
      .split("; ")
      .filter((c) => !c.startsWith(`${SESSION_COOKIE}=`))
      .join("; ");
    const response = await worker(consentForm(withoutSession, { handle, decision: "approve" }));
    expect(response.status).toBe(401);
    expect(response.headers.get("Location")).toBeNull();
    const html = await response.text();
    expect(html).toContain("<h1>Your sign-in expired</h1>");
    expect(html).toContain("Start connecting again from your chatbot.");
    expect(html).not.toContain("can&#39;t connect");
  });

  it("shows the not-found page with a link to the start page", async () => {
    const response = await get("/no-such-page");
    expect(response.status).toBe(404);
    const html = await response.text();
    expect(html).toContain("<h1>Not found</h1>");
    expect(html).toContain('href="/"');
  });

  it("issues a token whose props carry sub and email", async () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const tokenA = await accessToken(a, "a@example.com");
    const tokenB = await accessToken(b, "b@example.com");
    expect(tokenA).not.toBe(tokenB);
    const oauth = getOAuthApi(providerOptions(ORIGIN), env);
    expect((await oauth.unwrapToken(tokenA))?.grant.props).toEqual({ sub: a, email: "a@example.com" });
    expect((await oauth.unwrapToken(tokenB))?.grant.props).toEqual({ sub: b, email: "b@example.com" });
    expect((await oauth.unwrapToken(tokenA))?.userId).toBe(a);
  });
});

describe("the consent-page throttle", () => {
  // The OAuth library, faked: records each call, since each one can lead to a KV read or write.
  function throttleEnv() {
    const calls: string[] = [];
    const details = {
      clientName: "Test client",
      redirectHost: "client.test",
      redirectIsLoopback: false,
      redirectUri: CLIENT_REDIRECT,
    };
    const fake = {
      parseAuthRequest: async () => (calls.push("parseAuthRequest"), { redirectUri: CLIENT_REDIRECT }),
      describeConsent: async () => (calls.push("describeConsent"), details),
      beginConsent: async () => (calls.push("beginConsent"), { handle: "handle", headers: new Headers() }),
    };
    return { calls, env: { ...env, OAUTH_PROVIDER: fake as unknown as Env["OAUTH_PROVIDER"] } };
  }

  it("refuses the 31st consent page in a clock hour before any KV write, and allows the next hour", async () => {
    const sub = crypto.randomUUID();
    const cookie = await sessionCookie(sub, "sam@example.com");
    const { calls, env: fakeEnv } = throttleEnv();
    const load = (at: number) =>
      authorize(new Request(authorizeUrl("client", "challenge"), { headers: { Cookie: cookie } }), fakeEnv, at);
    const hour = Date.UTC(2026, 11, 6, 10);
    for (let i = 0; i < 30; i++) expect((await load(hour + i * 60_000)).status).toBe(200);
    expect(calls.filter((c) => c === "beginConsent")).toHaveLength(30);

    calls.length = 0;
    const refused = await load(hour + 3_599_999);
    expect(refused.status).toBe(429);
    expect(calls).toEqual([]);
    expect(refused.headers.get("Content-Security-Policy")).toBe(CSP);
    expect(refused.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const html = await refused.text();
    expect(html).toContain("<h1>Too many attempts</h1>");
    expect(html).toContain("Try again in an hour.");

    expect((await load(hour + 3_600_000)).status).toBe(200);
    expect(calls).toEqual(["parseAuthRequest", "describeConsent", "beginConsent"]);
  });

  it("counts each account on its own, and forgets the count when the account is deleted", async () => {
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    const now = Date.UTC(2026, 11, 6, 10, 30);
    for (let i = 0; i < 30; i++) expect(await userStub(a).consentAllowed(now)).toBe(true);
    expect(await userStub(a).consentAllowed(now)).toBe(false);
    expect(await userStub(b).consentAllowed(now)).toBe(true);
    await userStub(a).deleteAccount();
    expect(await userStub(a).consentAllowed(now)).toBe(true);
  });
});

describe("Google sign-in", () => {
  it("sends an off-site next back to /", async () => {
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example", null, "", "evil", "/\t/evil.example"]) {
      expect(safeNext(next), String(next)).toBe("/");
    }
    expect(safeNext("/authorize?client_id=x&scope=mcp")).toBe("/authorize?client_id=x&scope=mcp");
    expect(safeNext("/link")).toBe("/link");

    // End to end: the callback lands on / for an off-site next.
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      const { state, nonce, cookie } = await startSignIn(next);
      fakeGoogle(nonce);
      const response = await callback(state, cookie);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/");
      vi.restoreAllMocks();
    }
  });

  it("signs in through Google and sets a session", async () => {
    const { google, state, nonce, cookie } = await startSignIn("/authorize?client_id=x");
    expect(`${google.origin}${google.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(google.searchParams.get("code_challenge_method")).toBe("S256");
    const calls = fakeGoogle(nonce);
    const response = await callback(state, cookie);
    expect(calls).toEqual(["https://oauth2.googleapis.com/token"]);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/authorize?client_id=x");
    const lines = response.headers.getSetCookie();
    expect(lines.find((l) => l.startsWith(`${GOOGLE_COOKIE}=;`))).toContain("Max-Age=0");
    const session = setCookies(response).find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
    expect(lines.find((l) => l.startsWith(`${SESSION_COOKIE}=`))).toContain("HttpOnly");
    const read = await readSession(new Request(ORIGIN, { headers: { Cookie: session } }), env);
    expect(read).toMatchObject({ sub: "109876543210", email: "sam@example.com" });
    expect(read!.exp).toBeGreaterThan(Date.now() + 3_500_000);
    expect(read!.exp).toBeLessThanOrEqual(Date.now() + 3_600_000);
  });

  it("refuses a wrong state, a missing cookie, or a refused code", async () => {
    const { state, nonce, cookie } = await startSignIn("/");
    const calls = fakeGoogle(nonce);
    for (const response of [await callback("wrong-state", cookie), await callback(state, "")]) {
      expect(response.status).toBe(400);
      expect(setCookies(response).some((c) => c.startsWith(`${SESSION_COOKIE}=`) && c.length > SESSION_COOKIE.length + 1)).toBe(false);
      const html = await response.text();
      expect(html).toContain("Sign-in didn't work. Try again.");
      expect(html).toContain('href="/auth/google/start');
    }
    expect(calls).toEqual([]);
    // Google says the nonce is someone else's.
    vi.restoreAllMocks();
    fakeGoogle("another-nonce");
    const refused = await callback(state, cookie);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Sign-in didn't work. Try again.");
    // The user declined at Google.
    const declined = await get(`/auth/google/callback?state=${state}&error=access_denied`, { Cookie: cookie });
    expect(declined.status).toBe(400);
  });

  it("refuses a session cookie copied into the Google cookie", async () => {
    const { nonce } = await startSignIn("/");
    const calls = fakeGoogle(nonce);
    // Same secret, valid signature, wrong shape.
    const session = (await sessionCookie("sub-1", "a@example.com")).slice(SESSION_COOKIE.length + 1);
    const response = await callback("anything", `${GOOGLE_COOKIE}=${session}`);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Sign-in didn't work. Try again.");
    // Signed payloads whose state matches but whose other fields aren't strings.
    const exp = Date.now() + 60_000;
    for (const payload of [
      { state: "s", sub: "sub-1", email: "a@example.com", exp },
      { state: "s", nonce: 5, verifier: "v", next: "/", exp },
      { state: "s", nonce: "n", verifier: null, next: "/", exp },
      { state: "s", nonce: "n", verifier: "v", next: ["/"], exp },
    ]) {
      const forged = await signValue(payload, env.COOKIE_SECRET);
      const refused = await callback("s", `${GOOGLE_COOKIE}=${forged}`);
      expect(refused.status, JSON.stringify(payload)).toBe(400);
    }
    expect(calls).toEqual([]);
  });
});

describe("routing", () => {
  it("answers unknown paths with the 404 page", async () => {
    const response = await get("/nope");
    expect(response.status).toBe(404);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("Content-Security-Policy")).toBe(CSP);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
