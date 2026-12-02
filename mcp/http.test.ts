import { request } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleMcpRequest } from "./http";
import { startHttpServer } from "./http-server";
import { createServer, makeServerFactory } from "./server";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SAMPLE = join(ROOT, "public/data/sample.json");
const TIME_ZONE = "America/Chicago";
const READ_TOOLS = ["balance", "consistency", "exercise_progress", "find_exercises", "main_lifts", "recent_workouts"];

describe("the server over stateless HTTP", () => {
  let http: Awaited<ReturnType<typeof startHttpServer>>;
  let port: number;
  const connect = async (): Promise<Client> => {
    const client = new Client({ name: "hevy-viz-http-test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(http.url)));
    return client;
  };

  beforeAll(async () => {
    http = await startHttpServer(makeServerFactory(SAMPLE, TIME_ZONE), { port: 0 });
    port = Number(new URL(http.url).port);
  });
  afterAll(() => http.close());

  it("lists the seven tools over HTTP", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).toSorted()).toEqual([...READ_TOOLS, "sync_now"]);
    await client.close();
  });

  it("answers exercise_progress as the stdio server does", async () => {
    const client = await connect();
    const over = await client.callTool({ name: "exercise_progress", arguments: { exercise: "squat" } });
    await client.close();

    const direct = new Client({ name: "hevy-viz-direct", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(SAMPLE, TIME_ZONE).connect(b);
    await direct.connect(a);
    const expected = await direct.callTool({ name: "exercise_progress", arguments: { exercise: "squat" } });
    await direct.close();

    expect(over.isError).toBeFalsy();
    expect(over.structuredContent).toEqual(expected.structuredContent);
  });

  it("runs stateless: no mcp-session-id on initialize", async () => {
    const res = await fetch(http.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "raw", version: "0.0.0" } },
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBeNull();
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("answers two requests at once", async () => {
    const client = await connect();
    const results = await Promise.all([
      client.callTool({ name: "exercise_progress", arguments: { exercise: "squat" } }),
      client.callTool({ name: "main_lifts", arguments: {} }),
    ]);
    for (const r of results) expect(r.isError).toBeFalsy();
    await client.close();
  });

  it("refuses GET with 405", async () => {
    const res = await fetch(http.url);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  it("refuses other paths with 404", async () => {
    const res = await fetch(new URL("/other", http.url), { method: "POST", body: "{}" });
    expect(res.status).toBe(404);
  });

  it("refuses a foreign Host with 403", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { host: `evil.example:${port}`, "content-type": "application/json" } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end("{}");
    });
    expect(status).toBe(403);
  });
});

describe("handleMcpRequest failures", () => {
  it("answers 500 with a JSON-RPC -32603 body and logs the error to stderr", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const request = new Request("http://relay.invalid/mcp", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
      const res = await handleMcpRequest(() => {
        throw new Error("data file exploded");
      }, request);
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ jsonrpc: "2.0", error: { code: -32603 } });
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0][0])).toContain("data file exploded");
    } finally {
      log.mockRestore();
    }
  });
});
