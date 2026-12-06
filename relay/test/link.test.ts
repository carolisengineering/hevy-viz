import { describe, expect, it } from "vitest";
import { connectComputer, ORIGIN, sessionCookie, userStub, worker } from "./helpers.ts";

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'";

const ip = () => `203.0.113.${Math.floor(Math.random() * 250)}-${crypto.randomUUID()}`;

function post(path: string, init: { ip?: string; json?: unknown; body?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "CF-Connecting-IP": init.ip ?? ip(), ...init.headers };
  let body = init.body;
  if (init.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  return worker(new Request(`${ORIGIN}${path}`, { method: "POST", headers, body }));
}

interface Started {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

async function start(address = ip()): Promise<Started> {
  const response = await post("/link/start", { ip: address });
  expect(response.status).toBe(200);
  return (await response.json()) as Started;
}

const poll = (deviceCode: string) => post("/link/poll", { json: { device_code: deviceCode } });

function linkForm(cookie: string | null, code: string, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return worker(new Request(`${ORIGIN}/link`, { method: "POST", headers, body: new URLSearchParams({ code }) }));
}

describe("linking a computer", () => {
  it("links a computer end to end", async () => {
    const sub = crypto.randomUUID();
    const email = `${sub}@example.com`;
    const cookie = await sessionCookie(sub, email);
    const started = await start();
    expect(started.verification_uri).toBe(`${ORIGIN}/link`);
    expect(started.expires_in).toBe(600);
    expect(started.interval).toBe(5);
    expect(started.user_code).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);

    expect(await (await poll(started.device_code)).json()).toEqual({ status: "pending" });

    const form = await worker(new Request(`${ORIGIN}/link?code=${started.user_code}`, { headers: { Cookie: cookie } }));
    expect(form.status).toBe(200);
    expect(form.headers.get("Content-Security-Policy")).toBe(CSP);
    const html = await form.text();
    expect(html).toContain(`Link a computer to ${email}?`);
    expect(html).toContain(`value="${started.user_code}"`);
    expect(html).toContain("Link this computer");
    expect(html).toContain("Only enter a code shown by <code>npm run connect</code> on your own computer.");

    const done = await linkForm(cookie, started.user_code);
    expect(done.status).toBe(200);
    const doneHtml = await done.text();
    expect(doneHtml).toContain("Linked. Your computer will connect in a few seconds.");
    // On a borrowed phone, the confirmation is where you'd sign out.
    expect(doneHtml).toContain('<form method="post" action="/account/signout"><button type="submit">Sign out</button></form>');

    const polled = await poll(started.device_code);
    expect(polled.status).toBe(200);
    const body = (await polled.json()) as { status: string; token: string; email: string; relay: string };
    expect(body).toMatchObject({ status: "approved", email, relay: ORIGIN });
    const computer = await connectComputer(sub, body.token, {}, { viaWorker: true });
    expect((await userStub(sub).status()).connected).toBe(true);
    computer.ws.close();
    // The code was single use.
    expect((await poll(started.device_code)).status).toBe(410);
  });

  it("answers 429 past the per-IP limit", async () => {
    const address = ip();
    let last = 200;
    for (let i = 0; i < 50 && last === 200; i++) last = (await post("/link/start", { ip: address })).status;
    expect(last).toBe(429);
    const refused = await post("/link/start", { ip: address });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Too many link attempts; try again later." });
  });

  it("answers 410 for an expired or unknown device code, and for bad bodies", async () => {
    const unknown = await poll("nope");
    expect(unknown.status).toBe(410);
    expect(await unknown.json()).toEqual({ status: "expired" });
    expect((await post("/link/poll", { body: "{not json" })).status).toBe(410);
    expect((await post("/link/poll", { json: {} })).status).toBe(410);
    expect((await post("/link/poll", { json: { device_code: 5 } })).status).toBe(410);
  });

  it("tells the user when a code did not work", async () => {
    const cookie = await sessionCookie(crypto.randomUUID(), "a@example.com");
    const response = await linkForm(cookie, "ZZZZ-ZZZZ");
    const html = await response.text();
    expect(html).toContain("That code didn&#39;t work. It may have expired; run <code>npm run connect</code> again for a new one.");
    expect(html).toContain("Link this computer");
  });

  it("refuses POST /link from another origin or with none", async () => {
    const cookie = await sessionCookie(crypto.randomUUID(), "a@example.com");
    const started = await start();
    expect((await linkForm(cookie, started.user_code, "https://evil.example")).status).toBe(403);
    expect((await linkForm(cookie, started.user_code, null)).status).toBe(403);
    expect(await (await poll(started.device_code)).json()).toEqual({ status: "pending" });
  });

  it("refuses POST /link without a session", async () => {
    const started = await start();
    const refused = await linkForm(null, started.user_code);
    expect(refused.status).toBe(401);
    const html = await refused.text();
    expect(html).toContain("Your sign-in expired");
    expect(html).toContain(`href="/auth/google/start?next=%2Flink"`);
    expect(html).not.toContain("chatbot");
    expect(await (await poll(started.device_code)).json()).toEqual({ status: "pending" });
  });

  it("sends GET /link without a session to sign-in", async () => {
    const response = await worker(new Request(`${ORIGIN}/link?code=ABCD-EFGH`));
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(`/auth/google/start?next=${encodeURIComponent("/link")}`);
  });

  it("escapes the prefilled code and the email", async () => {
    const cookie = await sessionCookie(crypto.randomUUID(), `"><script>x</script>@example.com`);
    const html = await (
      await worker(new Request(`${ORIGIN}/link?code=${encodeURIComponent(`"><b>`)}`, { headers: { Cookie: cookie } }))
    ).text();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>");
  });
});
