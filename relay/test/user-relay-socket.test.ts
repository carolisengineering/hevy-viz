import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { parseRelayMessage } from "../src/protocol.ts";
import { connectComputer, newInstance, openComputer, upgradeRequest, userStub } from "./helpers.ts";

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

// The stored replacement counter, read inside the object, so no clock hour can flip a check.
function replacements(sub: string): Promise<{ hour: number; count: number } | undefined> {
  return runInDurableObject(userStub(sub), (_instance, state) => state.storage.get("replacements"));
}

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

  it("caps replacements between two different connector instances the same way", async () => {
    const { sub, token } = await linked();
    const instances = [newInstance(), newInstance()];
    let current = await connectComputer(sub, token, {}, { instance: instances[0] });
    for (let i = 1; i <= 10; i++) {
      const next = await connectComputer(sub, token, {}, { instance: instances[i % 2] });
      expect((await current.closed).code).toBe(4002);
      current = next;
    }
    expect(await replacements(sub)).toMatchObject({ count: 10 });
    const refused = await openComputer(sub, token, { instance: instances[1] });
    expect((await refused.closed).code).toBe(4002);
    expect(open(current.ws)).toBe(true);
  });

  it("never counts or refuses the same connector reconnecting, and closes its stale socket with 1000", async () => {
    const { sub, stub, token } = await linked();
    const instance = newInstance();
    let current = await connectComputer(sub, token, {}, { instance });
    for (let i = 0; i < 12; i++) {
      // The old socket is still open on the relay's side, as after a silent drop.
      const next = await connectComputer(sub, token, {}, { instance });
      expect((await current.closed).code).toBe(1000);
      current = next;
    }
    expect(open(current.ws)).toBe(true);
    expect(await replacements(sub)).toBeUndefined();
    expect((await stub.status()).connected).toBe(true);
  });

  it("passes the instance through the Worker's /connector route", async () => {
    const { sub, token } = await linked();
    const instance = newInstance();
    const first = await connectComputer(sub, token, {}, { instance, viaWorker: true });
    const second = await connectComputer(sub, token, {}, { instance, viaWorker: true });
    expect((await first.closed).code).toBe(1000);
    expect(open(second.ws)).toBe(true);
    expect(await replacements(sub)).toBeUndefined();
  });

  it("lets the same connector back in even when the replacement cap is reached", async () => {
    const { sub, token } = await linked();
    let instance = newInstance();
    let current = await connectComputer(sub, token, {}, { instance });
    for (let i = 0; i < 10; i++) {
      instance = newInstance();
      const next = await connectComputer(sub, token, {}, { instance });
      await current.closed;
      current = next;
    }
    expect(await replacements(sub)).toMatchObject({ count: 10 });
    const again = await connectComputer(sub, token, {}, { instance });
    expect((await current.closed).code).toBe(1000);
    expect(open(again.ws)).toBe(true);
    expect(await replacements(sub)).toMatchObject({ count: 10 });
    // Another connector is still refused, and the current one stays.
    const refused = await openComputer(sub, token, { instance: newInstance() });
    expect((await refused.closed).code).toBe(4002);
    expect(open(again.ws)).toBe(true);
  });

  it("starts a lone connector after the cap is reached once the old one closed cleanly", async () => {
    const { sub, stub, token } = await linked();
    let current = await connectComputer(sub, token, {}, { instance: newInstance() });
    for (let i = 0; i < 10; i++) {
      const next = await connectComputer(sub, token, {}, { instance: newInstance() });
      await current.closed;
      current = next;
    }
    current.ws.close(1000, "stopped");
    expect((await current.closed).code).toBe(1000);
    const next = await connectComputer(sub, token, {}, { instance: newInstance() });
    expect(open(next.ws)).toBe(true);
    expect((await stub.status()).connected).toBe(true);
  });

  it("does not count a reconnect after a clean close, and says not connected in between", async () => {
    const { sub, stub, token } = await linked();
    const first = await connectComputer(sub, token, {}, { instance: newInstance() });
    first.ws.close(1000, "stopped");
    expect((await first.closed).code).toBe(1000);
    expect((await stub.status()).connected).toBe(false);
    const second = await connectComputer(sub, token, {}, { instance: newInstance() });
    expect(open(second.ws)).toBe(true);
    expect(await replacements(sub)).toBeUndefined();
  });

  it("treats a missing or malformed instance as a different connector", async () => {
    const { sub, token } = await linked();
    const instance = newInstance();
    const cases: Array<[string | undefined, string | undefined]> = [
      [undefined, undefined],
      [instance, undefined],
      [undefined, instance],
      [instance.toUpperCase(), instance.toUpperCase()],
      [`${instance}0`, `${instance}0`],
    ];
    let count = 0;
    for (const [before, after] of cases) {
      const first = await connectComputer(sub, token, {}, { instance: before });
      const second = await connectComputer(sub, token, {}, { instance: after });
      expect((await first.closed).code).toBe(4002);
      count++;
      expect(await replacements(sub)).toMatchObject({ count });
      second.ws.close(1000, "stopped");
      await second.closed;
    }
  });

  it("answers a connector's close at once", async () => {
    const { sub, stub, token } = await linked();
    for (const code of [1000, 4000]) {
      const computer = await connectComputer(sub, token);
      computer.ws.close(code, "stopped");
      // A relay that never answered would leave this pending until the test timed out.
      expect(await computer.closed).toEqual({ code, reason: "stopped" });
      expect((await stub.status()).connected).toBe(false);
    }
  });

  it("closes a socket whose first message is not a valid hello with 4003", async () => {
    const { sub, stub, token } = await linked();
    for (const message of ["not json", JSON.stringify({ type: "hello", version: 1 }), JSON.stringify({ type: "mystery" })]) {
      const computer = await openComputer(sub, token);
      computer.ws.send(message);
      expect((await computer.closed).code).toBe(4003);
      expect((await stub.status()).connected).toBe(false);
    }
  });

  it("closes a socket whose hello can't be stored with 4003", async () => {
    const { sub, stub, token } = await linked();
    // As when the hello is over the storage value limit, which the local runtime doesn't enforce.
    await runInDurableObject(stub, (_instance, state) => {
      const put = state.storage.put.bind(state.storage);
      vi.spyOn(state.storage, "put").mockImplementation(((key: unknown, value: unknown) =>
        key === "hello" ? Promise.reject(new RangeError("value too large")) : put(key as string, value)) as typeof put);
    });
    const { closed, received } = await connectComputer(sub, token, {}, { expectReady: false });
    expect((await closed).code).toBe(4003);
    expect(received).toEqual([]);
    expect((await stub.status()).connected).toBe(false);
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
