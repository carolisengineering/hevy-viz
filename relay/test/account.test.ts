import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { lastSeenText } from "../src/account.ts";
import { SESSION_COOKIE } from "../src/cookies.ts";
import { accessToken, answerRequests, connectComputer, ORIGIN, rpc, sessionCookie, userStub, worker } from "./helpers.ts";

const get = (path: string, cookie?: string) =>
  worker(new Request(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {} }));

function postForm(path: string, cookie: string | null, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return worker(new Request(`${ORIGIN}${path}`, { method: "POST", headers }));
}

async function user() {
  const sub = crypto.randomUUID();
  const email = `${sub}@example.com`;
  return { sub, email, cookie: await sessionCookie(sub, email) };
}

describe("lastSeenText", () => {
  const now = 10_000_000_000;
  const ago = (ms: number) => lastSeenText(now - ms, now);
  it("rounds down to minutes, hours and days, never below 1 min", () => {
    expect(ago(0)).toBe("last seen 1 min ago");
    expect(ago(59_000)).toBe("last seen 1 min ago");
    expect(ago(5 * 60_000 + 59_000)).toBe("last seen 5 min ago");
    expect(ago(59 * 60_000)).toBe("last seen 59 min ago");
    expect(ago(60 * 60_000)).toBe("last seen 1 h ago");
    expect(ago(150 * 60_000)).toBe("last seen 2 h ago");
    expect(ago(24 * 3_600_000)).toBe("last seen 1 day ago");
    expect(ago(3 * 24 * 3_600_000 + 5 * 3_600_000)).toBe("last seen 3 days ago");
    expect(lastSeenText(null, now)).toBeNull();
    expect(ago(-5000)).toBe("last seen 1 min ago");
  });
});

describe("the start page", () => {
  it("shows sign-in when signed out, with setup steps and a privacy link", async () => {
    const response = await get("/");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('href="/auth/google/start?next=%2F"');
    expect(html).toContain("Sign in with Google");
    expect(html).toContain("npm run sync");
    expect(html).toContain("npm run connect");
    expect(html).toContain(`${ORIGIN}/mcp`);
    expect(html).toContain('href="/privacy"');
    expect(html).not.toContain("Unlink computer");
    expect(html).not.toContain("Sign out");
  });

  it("shows the status when signed in", async () => {
    const { sub, email, cookie } = await user();
    let html = await (await get("/", cookie)).text();
    expect(html).toContain(email);
    expect(html).toContain("No computer linked yet");
    expect(html).not.toContain("Sign in with Google");
    expect(html).toContain('<form method="post" action="/account/signout"><button type="submit">Sign out</button></form>');

    const token = await userStub(sub).link(sub, email);
    html = await (await get("/", cookie)).text();
    expect(html).toContain("Computer not connected");
    expect(html).toContain("Unlink computer");
    expect(html).toContain("Delete account");

    const computer = await connectComputer(sub, token);
    html = await (await get("/", cookie)).text();
    expect(html).toContain("Computer connected");
    expect(html).not.toContain(token);
    computer.ws.close();
  });

  it("escapes the email", async () => {
    const cookie = await sessionCookie(crypto.randomUUID(), `<img src=x>@example.com`);
    const html = await (await get("/", cookie)).text();
    expect(html).not.toContain("<img");
  });
});

describe("account actions", () => {
  it("signs out: clears the session cookie and goes back to the signed-out start page", async () => {
    const { cookie } = await user();
    const response = await postForm("/account/signout", cookie);
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const cleared = response.headers.getSetCookie();
    expect(cleared).toEqual([`${SESSION_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`]);

    // The browser now sends the emptied cookie, or none.
    for (const sent of [`${SESSION_COOKIE}=`, undefined]) {
      const html = await (await get("/", sent)).text();
      expect(html).toContain("Sign in with Google");
      expect(html).not.toContain("Signed in as");
      expect(html).not.toContain("Sign out");
    }
  });

  it("signs out when already signed out, or from a page without an Origin", async () => {
    for (const [cookie, origin] of [[null, ORIGIN], [null, null], [(await user()).cookie, null]] as const) {
      const response = await postForm("/account/signout", cookie, origin);
      expect(response.status).toBe(303);
      expect(response.headers.get("Location")).toBe("/");
      expect(response.headers.getSetCookie()[0]).toContain("Max-Age=0");
    }
  });

  it("unlinks from the page and closes the computer", async () => {
    const { sub, email, cookie } = await user();
    const token = await userStub(sub).link(sub, email);
    const computer = await connectComputer(sub, token);
    const response = await postForm("/account/unlink", cookie);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/");
    expect((await computer.closed).code).toBe(4001);
    expect((await userStub(sub).status()).linked).toBe(false);
  });

  it("refuses account POSTs from another origin, with no origin or with no session", async () => {
    const { sub, email, cookie } = await user();
    await userStub(sub).link(sub, email);
    for (const path of ["/account/unlink", "/account/delete"]) {
      expect((await postForm(path, cookie, "https://evil.example")).status).toBe(403);
      expect((await postForm(path, cookie, null)).status).toBe(403);
      expect((await postForm(path, null)).status).toBe(401);
    }
    expect((await userStub(sub).status()).linked).toBe(true);
  });

  it("asks before deleting", async () => {
    const { cookie } = await user();
    const html = await (await get("/account/delete", cookie)).text();
    expect(html).toContain("Delete your hevy-viz relay account? This unlinks your computer and signs every chatbot out.");
    expect(html).toContain('action="/account/delete"');
    expect((await get("/account/delete")).status).toBe(302);
  });

  it("deletes the account, its grants and its storage", async () => {
    const { sub, email, cookie } = await user();
    const token = await userStub(sub).link(sub, email);
    const access = await accessToken(sub, email);
    await accessToken(sub, email);
    const computer = await connectComputer(sub, token);
    answerRequests(computer, () => ({ response: { body: "{}" } }));
    const mcp = () =>
      worker(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${access}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: rpc("tools/list", 1),
        }),
      );
    expect((await mcp()).status).toBe(200);

    const response = await postForm("/account/delete", cookie);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Your account is deleted.");
    const cleared = response.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("Secure");
    expect(cleared).toContain("Path=/");
    expect(cleared).not.toContain("Domain");

    expect((await computer.closed).code).toBe(4001);
    expect((await mcp()).status).toBe(401);
    expect((await env.OAUTH_PROVIDER.listUserGrants(sub)).items).toEqual([]);
    const status = await userStub(sub).status();
    expect(status.linked).toBe(false);
    expect(status.email).toBeNull();
  });

  it("does not let a poll bring a deleted account back", async () => {
    const { sub, email, cookie } = await user();
    const gate = env.GATE.get(env.GATE.idFromName("global"));
    const started = await gate.startLink(`ip-${crypto.randomUUID()}`);
    await gate.approve(started!.userCode, sub, email);
    expect((await postForm("/account/delete", cookie)).status).toBe(200);
    const polled = await worker(
      new Request(`${ORIGIN}/link/poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_code: started!.deviceCode }),
      }),
    );
    expect(polled.status).toBe(410);
    expect((await userStub(sub).status()).linked).toBe(false);
  });

  it("shows a sign-in link, not the chatbot sentence, when an account POST has no session", async () => {
    const response = await postForm("/account/unlink", null);
    expect(response.status).toBe(401);
    const html = await response.text();
    expect(html).toContain("Your sign-in expired");
    expect(html).toContain(`href="/auth/google/start?next=%2F"`);
    expect(html).not.toContain("chatbot");
  });

  it("revokes every page of grants", async () => {
    const { sub, cookie } = await user();
    const calls: string[][] = [];
    const real = env.OAUTH_PROVIDER;
    const pages = [{ items: [{ id: "g1" }, { id: "g2" }], cursor: "c1" }, { items: [{ id: "g3" }] }];
    const fake = {
      listUserGrants: async (_u: string, o?: { cursor?: string }) => pages[o?.cursor ? 1 : 0],
      revokeGrant: async (id: string, u: string) => void calls.push([id, u]),
    };
    const { deleteAccount } = await import("../src/account.ts");
    const response = await deleteAccount(
      new Request(`${ORIGIN}/account/delete`, { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN } }),
      { ...env, OAUTH_PROVIDER: fake as unknown as typeof real },
    );
    expect(response.status).toBe(200);
    expect(calls).toEqual([["g1", sub], ["g2", sub], ["g3", sub]]);
  });
});

describe("the privacy page", () => {
  it("states the privacy facts", async () => {
    const response = await get("/privacy");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("never leave");
    expect(html).toContain("in transit");
    expect(html).toContain("chatbot company");
    expect(html).toContain("IP address");
    expect(html).toContain("hashes of its access tokens");
    expect(html).toContain("tool list and version");
    expect(html).toContain("how many times you opened the consent page this hour");
  });
});
