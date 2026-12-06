import { afterEach, describe, expect, it, vi } from "vitest";
import { SENTENCES } from "../src/jsonrpc.ts";
import { FORWARDED_HEADERS } from "../src/protocol.ts";
import { answerRequests, connectComputer, rpc, userStub, waitFor } from "./helpers.ts";

async function linked() {
  const sub = crypto.randomUUID();
  const stub = userStub(sub);
  const token = await stub.link(sub, "a@example.com");
  return { sub, stub, token };
}

const callBody = (id = 1) => rpc("tools/call", id, { name: "first_tool", arguments: { q: "SECRET-WORKOUT" } });
const ok = { body: '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}' };
const sentence = (reply: { body: string }) => JSON.parse(reply.body).result.content[0].text;

afterEach(() => vi.restoreAllMocks());

describe("UserRelay.handleMcp", () => {
  it("forwards a request and returns the computer's answer", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    const seen = answerRequests(computer, () => ({
      response: { status: 201, headers: { "content-type": "text/plain", "set-cookie": "x=1" }, body: "hello" },
    }));
    const headers = { "content-type": "application/json", accept: "application/json", "mcp-protocol-version": "2025-06-18" };
    const reply = await stub.handleMcp({
      headers: { ...headers, authorization: "Bearer nope", cookie: "c=1" },
      body: callBody(),
    });
    expect(reply).toEqual({ status: 201, headers: { "content-type": "text/plain" }, body: "hello" });
    expect(seen).toHaveLength(1);
    expect(Object.keys(seen[0]!.headers).sort()).toEqual([...FORWARDED_HEADERS].sort());
    expect(seen[0]!.headers).toEqual(headers);
    expect(seen[0]!.body).toBe(callBody());
    expect(typeof seen[0]!.id).toBe("string");
  });

  it("forwards a notification and returns its 202", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    const seen = answerRequests(computer, () => ({ response: { status: 202, body: "" } }));
    const reply = await stub.handleMcp({ headers: {}, body: rpc("notifications/initialized", undefined) });
    expect(reply.status).toBe(202);
    expect(seen).toHaveLength(1);
  });

  it("replies offline when no computer is connected", async () => {
    const { stub } = await linked();
    const reply = await stub.handleMcp({ headers: {}, body: callBody() });
    expect(reply.status).toBe(200);
    expect(sentence(reply)).toBe(SENTENCES.offline);
    expect((await stub.handleMcp({ headers: {}, body: rpc("notifications/initialized", undefined) })).status).toBe(202);
  });

  it("replies offline when the computer never acks, and closes the socket with 1011", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    answerRequests(computer, () => ({ ack: false }));
    const reply = await stub.handleMcp({ headers: {}, body: callBody() }, Date.now(), { ackMs: 50, responseMs: 5000 });
    expect(sentence(reply)).toBe(SENTENCES.offline);
    expect((await computer.closed).code).toBe(1011);
    expect((await stub.status()).connected).toBe(false);
    // The closed socket is not picked again.
    const again = await stub.handleMcp({ headers: {}, body: callBody() });
    expect(sentence(again)).toBe(SENTENCES.offline);
  });

  it("replies offline when an acked request gets no answer", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    answerRequests(computer, () => ({}));
    const reply = await stub.handleMcp({ headers: {}, body: callBody() }, Date.now(), { ackMs: 1000, responseMs: 100 });
    expect(sentence(reply)).toBe(SENTENCES.offline);
    // The socket stays usable.
    expect((await stub.status()).connected).toBe(true);
  });

  it("replies offline when the socket closes mid-request", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    const seen = answerRequests(computer, () => ({}));
    const pending = stub.handleMcp({ headers: {}, body: callBody() });
    await waitFor(() => seen.length === 1);
    computer.ws.close(1000, "bye");
    expect(sentence(await pending)).toBe(SENTENCES.offline);
  });

  it("replies offline when a new link closes the socket mid-request", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    const seen = answerRequests(computer, () => ({}));
    const pending = stub.handleMcp({ headers: {}, body: callBody() });
    await waitFor(() => seen.length === 1);
    await stub.unlink();
    expect(sentence(await pending)).toBe(SENTENCES.offline);
  });

  it("caps requests in flight at 4", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    const seen = answerRequests(computer, () => ({}));
    const slow = { ackMs: 5000, responseMs: 300 };
    const first = [1, 2, 3, 4].map((id) => stub.handleMcp({ headers: {}, body: callBody(id) }, Date.now(), slow));
    await waitFor(() => seen.length === 4);
    const fifth = await stub.handleMcp({ headers: {}, body: callBody(5) });
    expect(sentence(fifth)).toBe(SENTENCES.busy);
    expect(seen).toHaveLength(4);
    await Promise.all(first);
    // Settled requests free their slots.
    answerRequests(computer, () => ({ response: ok }));
    expect((await stub.handleMcp({ headers: {}, body: callBody(6) })).body).toBe(ok.body);
  });

  it("does not let concurrent requests both slip past a limit", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    answerRequests(computer, () => ({ response: ok }));
    const at = Date.UTC(2026, 11, 5, 12, 0, 0);
    const replies = await Promise.all(
      Array.from({ length: 40 }, (_, i) => stub.handleMcp({ headers: {}, body: callBody(i) }, at)),
    );
    const forwarded = replies.filter((r) => r.body === ok.body).length;
    const refused = replies.filter((r) => r.body !== ok.body);
    expect(forwarded).toBeLessThanOrEqual(30);
    expect(forwarded).toBeGreaterThan(0);
    for (const r of refused) expect([SENTENCES.busy, SENTENCES.burst]).toContain(sentence(r));
  });

  it("caps a user at 30 a minute and 500 a day (UTC)", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    const seen = answerRequests(computer, () => ({ response: ok }));
    const send = async (at: number) => (await stub.handleMcp({ headers: {}, body: callBody() }, at)).body;

    const t0 = Date.UTC(2026, 11, 5, 10, 0, 0);
    for (let i = 0; i < 30; i++) expect(await send(t0 + i)).toBe(ok.body);
    expect(JSON.parse(await send(t0 + 100)).result.content[0].text).toBe(SENTENCES.burst);
    expect(seen).toHaveLength(30);

    // Next minute window: 30 more, until the day's 500 is used up. 29 minutes * 30 = 870 would overshoot, so stop at 500.
    let total = 30;
    for (let minute = 1; total < 500; minute++) {
      for (let i = 0; i < 30 && total < 500; i++, total++) expect(await send(t0 + minute * 60_000 + i)).toBe(ok.body);
    }
    const late = t0 + 20 * 60_000;
    expect(JSON.parse(await send(late)).result.content[0].text).toBe(SENTENCES.daily);
    expect(seen).toHaveLength(500);

    // Midnight UTC resets the day; a refused request was not counted.
    const midnight = Date.UTC(2026, 11, 6, 0, 0, 0);
    expect(await send(Date.UTC(2026, 11, 5, 23, 59, 59))).not.toBe(ok.body);
    expect(await send(midnight)).toBe(ok.body);
  });

  it("refuses an answer over 512 KB", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    let size = 524_289;
    answerRequests(computer, () => ({ response: { body: "x".repeat(size) } }));
    expect(sentence(await stub.handleMcp({ headers: {}, body: callBody() }))).toBe(SENTENCES.tooLarge);
    size = 524_288;
    expect((await stub.handleMcp({ headers: {}, body: callBody() })).body).toHaveLength(524_288);
  });

  it("treats an impossible status from the computer as offline", async () => {
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    answerRequests(computer, () => ({ response: { status: 1.5, body: "x" } }));
    expect(sentence(await stub.handleMcp({ headers: {}, body: callBody() }))).toBe(SENTENCES.offline);
    answerRequests(computer, () => ({ response: { status: 99, body: "x" } }));
    expect(sentence(await stub.handleMcp({ headers: {}, body: callBody() }))).toBe(SENTENCES.offline);
  });

  it("never logs bodies", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m));
    const { sub, stub, token } = await linked();
    const computer = await connectComputer(sub, token);
    answerRequests(computer, () => ({ response: { body: "SECRET-WORKOUT answer" } }));
    await stub.handleMcp({ headers: {}, body: callBody() });
    await stub.handleMcp({ headers: {}, body: "SECRET-WORKOUT not json" });
    const text = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(text).not.toContain("SECRET-WORKOUT");
  });
});
