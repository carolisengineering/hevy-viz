import { describe, expect, it } from "vitest";
import { cookieHeader, readCookie, readSession, SESSION_COOKIE, signValue, verifyValue } from "../src/cookies.ts";
import type { Env } from "../src/env.ts";

const secret = "test-cookie-secret-at-least-32-characters";

describe("cookies", () => {
  it("round-trips a signed value", async () => {
    const value = await signValue({ sub: "1", exp: Date.now() + 60_000 }, secret);
    expect(await verifyValue<{ sub: string }>(value, secret)).toMatchObject({ sub: "1" });
  });

  it("rejects a tampered, expired or foreign-secret value", async () => {
    const now = Date.now();
    const value = await signValue({ sub: "1", exp: now + 60_000 }, secret);
    const [body, sig] = value.split(".");
    const forged = btoa(JSON.stringify({ sub: "2", exp: now + 60_000 }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(await verifyValue(`${forged}.${sig}`, secret)).toBeNull();
    const flipped = (sig![0] === "A" ? "B" : "A") + sig!.slice(1);
    expect(await verifyValue(`${body}.${flipped}`, secret)).toBeNull();
    expect(await verifyValue(value, "another-secret-at-least-32-characters")).toBeNull();
    expect(await verifyValue(value, secret, now + 60_000)).toBeNull();
    expect(await verifyValue("garbage", secret)).toBeNull();
    expect(await verifyValue("a.b.c", secret)).toBeNull();
  });

  it("reads one cookie among several", () => {
    const request = new Request("https://relay.test/", { headers: { cookie: "a=1; __Host-hv-session=xyz; b=2" } });
    expect(readCookie(request, "__Host-hv-session")).toBe("xyz");
    expect(readCookie(request, "missing")).toBeNull();
  });

  it("builds a hardened Set-Cookie header", () => {
    expect(cookieHeader("n", "v", 60)).toBe("n=v; Max-Age=60; Path=/; Secure; HttpOnly; SameSite=Lax");
  });

  it("reads the session from the request", async () => {
    const env = { COOKIE_SECRET: secret } as Env;
    const value = await signValue({ sub: "1", email: "a@example.com", exp: Date.now() + 60_000 }, secret);
    const request = new Request("https://relay.test/", { headers: { cookie: `${SESSION_COOKIE}=${value}` } });
    expect(await readSession(request, env)).toMatchObject({ sub: "1", email: "a@example.com" });
    expect(await readSession(new Request("https://relay.test/"), env)).toBeNull();
  });

  it("refuses a signed value that is not a session", async () => {
    const env = { COOKIE_SECRET: secret } as Env;
    const exp = Date.now() + 60_000;
    const asSession = (value: string) =>
      new Request("https://relay.test/", { headers: { cookie: `${SESSION_COOKIE}=${value}` } });
    const noSub = await signValue({ email: "a@example.com", exp }, secret);
    expect(await readSession(asSession(noSub), env)).toBeNull();
    const google = await signValue({ state: "s", nonce: "n", verifier: "v", next: "/", exp }, secret);
    expect(await readSession(asSession(google), env)).toBeNull();
    const emptyEmail = await signValue({ sub: "1", email: "", exp }, secret);
    expect(await readSession(asSession(emptyEmail), env)).toBeNull();
  });
});
