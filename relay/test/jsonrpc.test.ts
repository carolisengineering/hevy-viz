import { describe, expect, it } from "vitest";
import { type Reason, peek, relayReply, SENTENCES } from "../src/jsonrpc.ts";
import { HELLO_FIXTURE } from "./helpers.ts";

const { type: _type, ...hello } = HELLO_FIXTURE;
const call = { kind: "request", method: "tools/call", id: 7 } as const;
const parse = (body: string) => JSON.parse(body);

describe("peek", () => {
  it("peeks requests, notifications and junk", () => {
    expect(peek('{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).toEqual({ kind: "request", method: "tools/list", id: 1 });
    expect(peek('{"jsonrpc":"2.0","id":"a","method":"x"}')).toMatchObject({ kind: "request", id: "a" });
    expect(peek('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toEqual({
      kind: "notification",
      method: "notifications/initialized",
    });
    expect(peek('{"id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}')).toMatchObject({
      method: "initialize",
      protocolVersion: "2025-06-18",
    });
    expect(peek("not json")).toEqual({ kind: "other" });
    expect(peek('[{"id":1,"method":"x"}]')).toEqual({ kind: "other" });
    expect(peek('{"id":1}')).toEqual({ kind: "other" });
    expect(peek('{"id":1,"method":5}')).toEqual({ kind: "other" });
  });
});

describe("relayReply", () => {
  const init = (version: string) => ({ kind: "request", method: "initialize", id: 1, protocolVersion: version }) as const;

  it("answers initialize offline from the hello, echoing a supported version", () => {
    const ok = relayReply(init("2025-06-18"), "offline", hello);
    expect(ok.status).toBe(200);
    expect(ok.headers).toEqual({ "content-type": "application/json" });
    expect(parse(ok.body)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: hello.capabilities,
        serverInfo: hello.serverInfo,
        instructions: "Test instructions.",
      },
    });
    expect(parse(relayReply(init("1999-01-01"), "offline", hello).body).result.protocolVersion).toBe("2025-11-25");
  });

  it("answers initialize with defaults when never connected", () => {
    const { result } = parse(relayReply(init("2025-03-26"), "offline", null).body);
    expect(result).toEqual({
      protocolVersion: "2025-03-26",
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: "hevy-viz", version: "1.0.0" },
    });
    expect(parse(relayReply(init("1999-01-01"), "offline", null).body).result.protocolVersion).toBe("2025-11-25");
  });

  it("answers tools/list from the cache, or asks to link first", () => {
    const list = { kind: "request", method: "tools/list", id: "x" } as const;
    expect(parse(relayReply(list, "offline", hello).body)).toEqual({ jsonrpc: "2.0", id: "x", result: { tools: hello.tools } });
    const none = parse(relayReply(list, "offline", null).body);
    expect(none.error).toEqual({ code: -32000, message: SENTENCES.notLinked });
    expect(none.id).toBe("x");
  });

  it("answers tools/call with isError and the reason's sentence", () => {
    for (const reason of ["offline", "daily", "burst", "busy", "tooLarge"] as Reason[]) {
      const reply = relayReply(call, reason, hello);
      expect(reply.status).toBe(200);
      expect(parse(reply.body)).toEqual({
        jsonrpc: "2.0",
        id: 7,
        result: { content: [{ type: "text", text: SENTENCES[reason] }], isError: true },
      });
    }
  });

  it("answers notifications with 202", () => {
    const reply = relayReply({ kind: "notification", method: "notifications/initialized" }, "daily", hello);
    expect(reply).toMatchObject({ status: 202, body: "" });
  });

  it("answers anything else with a JSON-RPC error carrying the sentence", () => {
    const ping = parse(relayReply({ kind: "request", method: "ping", id: 3 }, "burst", hello).body);
    expect(ping).toEqual({ jsonrpc: "2.0", id: 3, error: { code: -32000, message: SENTENCES.burst } });
    expect(parse(relayReply({ kind: "other" }, "offline", hello).body).id).toBeNull();
  });
});
