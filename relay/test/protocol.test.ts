import { describe, expect, it } from "vitest";
import { parseConnectorMessage, parseRelayMessage } from "../src/protocol.ts";

const hello = {
  type: "hello",
  version: 1,
  protocolVersions: ["2025-06-18"],
  serverInfo: { name: "hevy-viz", version: "1.0.0" },
  capabilities: { tools: {} },
  instructions: "Use the tools.",
  tools: [{ name: "recent_workouts" }],
};
const ack = { type: "ack", id: "r1" };
const response = { type: "response", id: "r1", status: 200, headers: { "content-type": "application/json" }, body: "{}" };
const ready = { type: "ready", email: "a@example.com" };
const request = { type: "request", id: "r1", headers: { accept: "application/json" }, body: "{}" };

describe("protocol", () => {
  it("parses each connector message and rejects wrong shapes", () => {
    expect(parseConnectorMessage(JSON.stringify(hello))).toEqual(hello);
    expect(parseConnectorMessage(JSON.stringify(ack))).toEqual(ack);
    expect(parseConnectorMessage(JSON.stringify(response))).toEqual(response);
    expect(parseConnectorMessage(JSON.stringify({ ...response, status: "200" }))).toBeNull();
    expect(parseConnectorMessage(JSON.stringify({ ...hello, tools: "x" }))).toBeNull();
    expect(parseConnectorMessage(JSON.stringify({ ...response, headers: { a: 1 } }))).toBeNull();
    expect(parseConnectorMessage(JSON.stringify(ready))).toBeNull();
    expect(parseConnectorMessage("not json")).toBeNull();
    expect(parseConnectorMessage("null")).toBeNull();
  });

  it("parses each relay message and rejects wrong shapes", () => {
    expect(parseRelayMessage(JSON.stringify(ready))).toEqual(ready);
    expect(parseRelayMessage(JSON.stringify(request))).toEqual(request);
    expect(parseRelayMessage(JSON.stringify({ ...ready, email: 5 }))).toBeNull();
    expect(parseRelayMessage(JSON.stringify({ ...request, body: null }))).toBeNull();
    expect(parseRelayMessage(JSON.stringify(ack))).toBeNull();
    expect(parseRelayMessage("not json")).toBeNull();
  });
});
