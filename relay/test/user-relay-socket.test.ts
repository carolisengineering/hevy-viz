import { describe, expect, it } from "vitest";
import { parseRelayMessage } from "../src/protocol.ts";
import { connectComputer, openComputer, upgradeRequest, userStub } from "./helpers.ts";

// A fresh account name per test keeps storage from leaking between tests.
async function linked() {
  const sub = crypto.randomUUID();
  const stub = userStub(sub);
  const token = await stub.link(sub, "a@example.com");
  return { sub, stub, token };
}

// Same shape, different secret: flips the first secret character, which always carries 6 bits.
function wrongToken(token: string): string {
  const dot = token.indexOf(".") + 1;
  return token.slice(0, dot) + (token[dot] === "A" ? "B" : "A") + token.slice(dot + 1);
}

const open = (ws: WebSocket) => ws.readyState === WebSocket.OPEN;

describe("UserRelay connector socket", () => {
  it("refuses an upgrade without the current token", async () => {
    const { stub, token } = await linked();
    expect((await stub.fetch(upgradeRequest())).status).toBe(401);
    const other = await userStub(crypto.randomUUID()).link("x", "x@example.com");
    expect((await stub.fetch(upgradeRequest(other))).status).toBe(401);
    expect((await stub.fetch(upgradeRequest(wrongToken(token)))).webSocket).toBeNull();
  });

  it("accepts the linked token and answers hello with ready", async () => {
    const { sub, stub, token } = await linked();
    const { received } = await connectComputer(sub, token);
    expect(parseRelayMessage(received[0]!)).toEqual({ type: "ready", email: "a@example.com" });
    const status = await stub.status();
    expect(status).toMatchObject({ linked: true, connected: true, email: "a@example.com" });
    expect(typeof status.lastSeenAt).toBe("number");
  });

  it("is not connected until the hello is answered", async () => {
    const { sub, stub, token } = await linked();
    await openComputer(sub, token);
    expect((await stub.status()).connected).toBe(false);
  });

  it("closes an outdated connector with 4003", async () => {
    const { sub, stub, token } = await linked();
    const { closed } = await connectComputer(sub, token, { version: 0 }, { expectReady: false });
    expect((await closed).code).toBe(4003);
    expect((await stub.status()).connected).toBe(false);
  });

  it("lets the newest connection win with 4002", async () => {
    const { sub, stub, token } = await linked();
    const first = await connectComputer(sub, token);
    const second = await connectComputer(sub, token);
    expect((await first.closed).code).toBe(4002);
    expect(parseRelayMessage(second.received[0]!)?.type).toBe("ready");
    expect(open(second.ws)).toBe(true);
    expect((await stub.status()).connected).toBe(true);
  });

  it("refuses new sockets after 10 replacements in an hour", async () => {
    const { sub, token } = await linked();
    let current = await connectComputer(sub, token);
    for (let i = 0; i < 10; i++) {
      const next = await connectComputer(sub, token);
      expect((await current.closed).code).toBe(4002);
      current = next;
    }
    expect(open(current.ws)).toBe(true);
    const refused = await openComputer(sub, token);
    expect((await refused.closed).code).toBe(4002);
    expect(open(current.ws)).toBe(true);
  });

  it("closes the old computer with 4001 when another is linked", async () => {
    const { sub, stub, token } = await linked();
    const { closed } = await connectComputer(sub, token);
    const newToken = await stub.link(sub, "a@example.com");
    expect((await closed).code).toBe(4001);
    expect((await stub.fetch(upgradeRequest(token))).status).toBe(401);
    expect((await stub.fetch(upgradeRequest(newToken))).status).toBe(101);
  });

  it("prefixes the token with the object id", async () => {
    const { stub, token } = await linked();
    expect(token.startsWith(`${stub.id.toString()}.`)).toBe(true);
  });

  it("unlinks with the token, and refuses a wrong one", async () => {
    const { sub, stub, token } = await linked();
    const { closed } = await connectComputer(sub, token);
    expect(await stub.unlinkWithToken(wrongToken(token))).toBe(false);
    expect((await stub.status()).linked).toBe(true);
    expect(await stub.unlinkWithToken(token)).toBe(true);
    expect((await closed).code).toBe(4001);
    expect(await stub.status()).toMatchObject({ linked: false, connected: false });
    expect((await stub.fetch(upgradeRequest(token))).status).toBe(401);
  });

  it("unlinks without a token", async () => {
    const { sub, stub, token } = await linked();
    const { closed } = await connectComputer(sub, token);
    await stub.unlink();
    expect((await closed).code).toBe(4001);
    expect((await stub.status()).linked).toBe(false);
  });

  it("reports not connected right after unlink, while the old socket may still be listed", async () => {
    const { sub, stub, token } = await linked();
    const { closed } = await connectComputer(sub, token);
    await stub.unlink();
    expect((await stub.status()).connected).toBe(false);
    await closed;
  });

  it("deletes everything on deleteAccount", async () => {
    const { sub, stub, token } = await linked();
    const { closed } = await connectComputer(sub, token);
    await stub.deleteAccount();
    expect((await closed).code).toBe(4001);
    expect(await stub.status()).toEqual({ linked: false, connected: false, email: null, lastSeenAt: null });
  });
});
