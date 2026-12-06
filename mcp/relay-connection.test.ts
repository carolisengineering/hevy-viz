import { spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
import { CONNECTOR_VERSION, type Hello } from "../relay/src/protocol.ts";
import { handleMcpRequest } from "./http.ts";
import { backoffDelay, buildHello, CONNECT_EXIT, runConnection, type ConnectionEnd, type SocketLike } from "./relay-connection.ts";
import type { SavedLink } from "./relay-link.ts";
import { makeServerFactory } from "./server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SAMPLE = join(ROOT, "public/data/sample.json");
const TIME_ZONE = "America/Chicago";
const TOKEN = "secret-token-9d41";
const LINK: SavedLink = { relay: "https://relay.test", token: TOKEN, email: "sam@example.com" };
const HELLO: Omit<Hello, "type"> = {
  version: CONNECTOR_VERSION,
  protocolVersions: ["2025-06-18"],
  serverInfo: { name: "hevy-viz", version: "1.0.0" },
  capabilities: { tools: {} },
  tools: [],
};
const CONNECTED = ["✓ Connected. Claude can now reach your training data.", "  Leave this running. Ctrl+C to disconnect."];

type Listener = (...args: unknown[]) => void;

/** A socket the test drives: it records what the connection does and emits what the test says. */
class FakeSocket implements SocketLike {
  sent: Array<Record<string, unknown>> = [];
  pings = 0;
  closedWith: { code?: number; reason?: string } | null = null;
  terminated = false;
  private listeners = new Map<string, Listener[]>();

  readonly url: string;
  readonly token: string;
  readonly instance: string;
  constructor(url: string, token: string, instance: string) {
    this.url = url;
    this.token = token;
    this.instance = instance;
  }

  on(event: string, listener: (...args: never[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener as Listener]);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const l of this.listeners.get(event) ?? []) l(...args);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  ping(): void {
    this.pings++;
  }
  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
  }
  terminate(): void {
    this.terminated = true;
    this.emit("close", 1006, Buffer.alloc(0));
  }

  open(): void {
    this.emit("open");
  }
  message(value: unknown): void {
    this.emit("message", Buffer.from(JSON.stringify(value)), false);
  }
  ready(): void {
    this.message({ type: "ready", email: "sam@example.com" });
  }
  closeFromServer(code: number): void {
    this.emit("close", code, Buffer.alloc(0));
  }
  rejectUpgrade(status: number): void {
    this.emit("unexpected-response", {}, { statusCode: status });
  }
  of(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((m) => m.type === type);
  }
}

function harness(handle: (request: Request) => Promise<Response> = async () => new Response("{}"), random = () => 1) {
  const sockets: FakeSocket[] = [];
  const lines: string[] = [];
  let ended: ConnectionEnd | undefined;
  const run = runConnection(LINK, {
    openSocket: (url, token, instance) => {
      const s = new FakeSocket(url, token, instance);
      sockets.push(s);
      return s;
    },
    handle,
    hello: HELLO,
    print: (line) => lines.push(line),
    random,
  });
  void run.done.then((end) => {
    ended = end;
  });
  return {
    run,
    sockets,
    lines,
    last: () => sockets[sockets.length - 1]!,
    ended: () => ended,
  };
}

/** Lets promises and real I/O callbacks run (setImmediate is not faked). */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const request = (id: string, body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}') => ({
  type: "request",
  id,
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
  body,
});

describe("runConnection", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends hello on open and prints the connected lines on ready", async () => {
    const h = harness();
    const s = h.last();
    expect(s.url).toBe("wss://relay.test/connector");
    expect(s.token).toBe(TOKEN);
    expect(s.sent).toEqual([]);
    s.open();
    expect(s.sent).toEqual([{ type: "hello", ...HELLO }]);
    expect(h.lines).toEqual([]);
    s.ready();
    expect(h.lines).toEqual(CONNECTED);
    h.run.stop();
    s.closeFromServer(1000);
    await flush();
    expect(h.ended()).toEqual({ kind: "exit", code: 0 });
  });

  it("uses ws:// for an http:// relay", () => {
    const sockets: FakeSocket[] = [];
    const run = runConnection(
      { ...LINK, relay: "http://localhost:8787" },
      {
        openSocket: (url, token, instance) => {
          const s = new FakeSocket(url, token, instance);
          sockets.push(s);
          return s;
        },
        handle: async () => new Response("{}"),
        hello: HELLO,
        print: () => {},
      },
    );
    expect(sockets[0]!.url).toBe("ws://localhost:8787/connector");
    run.stop();
  });

  it("acks, answers a request through handle, and forwards only content-type", async () => {
    const seen: Request[] = [];
    const h = harness(async (req) => {
      seen.push(req);
      return new Response('{"jsonrpc":"2.0","id":1,"result":{}}', {
        status: 200,
        headers: { "content-type": "application/json", "x-secret": "no", "mcp-session-id": "nope" },
      });
    });
    const s = h.last();
    s.open();
    s.ready();
    s.message({ ...request("r1"), headers: { ...request("r1").headers, authorization: "Bearer leaked", cookie: "c=1" } });
    expect(s.of("ack")).toEqual([{ type: "ack", id: "r1" }]);
    await flush();
    expect(seen).toHaveLength(1);
    const req = seen[0]!;
    expect(req.url).toBe("http://hevy-viz.local/mcp");
    expect(req.method).toBe("POST");
    expect(req.headers.get("content-type")).toBe("application/json");
    expect(req.headers.get("accept")).toBe("application/json, text/event-stream");
    expect(req.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    expect(req.headers.get("authorization")).toBeNull();
    expect(req.headers.get("cookie")).toBeNull();
    expect(await req.text()).toBe('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
    expect(s.of("response")).toEqual([
      { type: "response", id: "r1", status: 200, headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"result":{}}' },
    ]);
    h.run.stop();
  });

  it("answers two requests at once", async () => {
    const slow = deferred<Response>();
    const fast = deferred<Response>();
    const h = harness(async (req) => ((await req.text()).includes("slow") ? slow.promise : fast.promise));
    const s = h.last();
    s.open();
    s.ready();
    s.message(request("a", "slow"));
    s.message(request("b", "fast"));
    // Both acked at once, before either answer.
    expect(s.of("ack")).toEqual([
      { type: "ack", id: "a" },
      { type: "ack", id: "b" },
    ]);
    await flush();
    fast.resolve(new Response("B", { status: 202 }));
    await flush();
    expect(s.of("response")).toEqual([{ type: "response", id: "b", status: 202, headers: { "content-type": "text/plain;charset=UTF-8" }, body: "B" }]);
    slow.resolve(new Response("A", { status: 200, headers: { "content-type": "application/json" } }));
    await flush();
    expect(s.of("response").map((m) => [m.id, m.body])).toEqual([
      ["b", "B"],
      ["a", "A"],
    ]);
    h.run.stop();
  });

  it("answers 500 when handle throws, without printing anything", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const h = harness(async () => {
        throw new Error("boom");
      });
      const s = h.last();
      s.open();
      s.ready();
      s.message(request("x"));
      await flush();
      const [res] = s.of("response");
      expect(res).toMatchObject({ type: "response", id: "x", status: 500, headers: { "content-type": "application/json" } });
      expect(JSON.parse(res!.body as string)).toMatchObject({ jsonrpc: "2.0", error: { code: -32603 } });
      expect(h.lines).toEqual(CONNECTED);
      h.run.stop();
    } finally {
      err.mockRestore();
    }
  });

  it("ignores binary and unreadable messages", async () => {
    const h = harness();
    const s = h.last();
    s.open();
    s.emit("message", Buffer.from(JSON.stringify(request("bin"))), true);
    s.emit("message", Buffer.from("not json"), false);
    s.message({ type: "mystery" });
    await flush();
    expect(s.sent.map((m) => m.type)).toEqual(["hello"]);
    h.run.stop();
  });

  it("maps 4001, 4002 and 4003 to exits 30, 31, 32 without reconnecting", async () => {
    const cases = [
      [4001, CONNECT_EXIT.unlinked, "This computer was unlinked. Run `npm run connect` to link it again."],
      [4002, CONNECT_EXIT.replaced, "This computer's link was used from another connection; this one stopped."],
      [4003, CONNECT_EXIT.outdated, "Update hevy-viz (git pull) and try again."],
    ] as const;
    expect(CONNECT_EXIT).toEqual({ unlinked: 30, replaced: 31, outdated: 32 });
    for (const [close, exit, line] of cases) {
      const h = harness();
      h.last().open();
      h.last().ready();
      h.last().closeFromServer(close);
      await flush();
      expect(h.ended()).toEqual({ kind: "exit", code: exit });
      expect(h.lines).toEqual([...CONNECTED, line]);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(h.sockets).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("maps 4003 before ready (an outdated hello) to exit 32", async () => {
    const h = harness();
    h.last().open();
    h.last().closeFromServer(4003);
    await flush();
    expect(h.ended()).toEqual({ kind: "exit", code: 32 });
    expect(h.lines).toEqual(["Update hevy-viz (git pull) and try again."]);
  });

  it("reconnects with growing, capped, jittered delays", async () => {
    expect(backoffDelay(0, () => 1)).toBe(1000);
    expect(backoffDelay(10, () => 1)).toBe(60_000);
    expect(backoffDelay(3, () => 0)).toBe(4000);
    expect(backoffDelay(1, () => 0.5)).toBe(1500);

    const h = harness(undefined, () => 1);
    expect(h.sockets).toHaveLength(1);
    h.last().closeFromServer(1006);
    expect(h.lines).toEqual(["Connection lost; reconnecting in 1 s…"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(h.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.sockets).toHaveLength(2);

    h.last().emit("error", new Error("ECONNREFUSED"));
    h.last().closeFromServer(1006);
    expect(h.lines.at(-1)).toBe("Connection lost; reconnecting in 2 s…");
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.sockets).toHaveLength(3);

    for (let i = 0; i < 8; i++) {
      h.last().closeFromServer(1011);
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(h.lines.at(-1)).toBe("Connection lost; reconnecting in 60 s…");
    expect(h.lines.filter((l) => l.startsWith("Connection lost")).map((l) => Number(/in (\d+) s/.exec(l)![1]))).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60, 60]);

    // A ready resets the backoff, and the next ready says reconnected.
    h.last().open();
    h.last().ready();
    expect(h.lines.at(-2)).toBe(CONNECTED[0]);
    h.last().closeFromServer(1006);
    expect(h.lines.at(-1)).toBe("Connection lost; reconnecting in 1 s…");
    await vi.advanceTimersByTimeAsync(1000);
    h.last().open();
    h.last().ready();
    expect(h.lines.at(-1)).toBe("✓ Reconnected.");
    expect(h.lines.filter((l) => l === CONNECTED[0])).toHaveLength(1);
    expect(h.ended()).toBeUndefined();
    h.run.stop();
  });

  it("sends one instance ID per run, the same on every reconnect, and never prints it", async () => {
    const h = harness();
    const id = h.last().instance;
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    h.last().open();
    h.last().ready();
    for (let i = 0; i < 3; i++) {
      h.last().closeFromServer(1006);
      await vi.advanceTimersByTimeAsync(60_000);
      h.last().open();
      h.last().ready();
    }
    expect(h.sockets).toHaveLength(4);
    expect(h.sockets.map((s) => s.instance)).toEqual([id, id, id, id]);
    expect(h.lines.join("\n")).not.toContain(id);
    // Nor in anything sent: the relay reads it from the upgrade header only.
    expect(JSON.stringify(h.sockets.map((s) => s.sent))).not.toContain(id);
    h.run.stop();

    const other = harness();
    expect(other.last().instance).toMatch(/^[0-9a-f]{32}$/);
    expect(other.last().instance).not.toBe(id);
    other.run.stop();
  });

  it("jitters the wait shown", () => {
    const h = harness(undefined, () => 0);
    h.last().closeFromServer(1006);
    expect(h.lines).toEqual(["Connection lost; reconnecting in 1 s…"]);
    h.run.stop();
  });

  it("terminates and reconnects when a ping gets no pong", async () => {
    const h = harness();
    const s = h.last();
    s.open();
    s.ready();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.pings).toBe(1);
    s.emit("pong", Buffer.alloc(0));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.pings).toBe(2);
    expect(s.terminated).toBe(false);
    // No pong this time: the next tick terminates instead of pinging.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.pings).toBe(2);
    expect(s.terminated).toBe(true);
    expect(h.lines.at(-1)).toBe("Connection lost; reconnecting in 1 s…");
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.sockets).toHaveLength(2);
    // The old socket's interval is gone: only the new socket's timers remain, and it hasn't opened.
    expect(vi.getTimerCount()).toBe(0);
    h.run.stop();
  });

  it("never pings before the socket opens", async () => {
    const h = harness();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.last().pings).toBe(0);
    h.run.stop();
  });

  it("reports rejected for a 401 before the first ready, and exits 30 for a 401 after it", async () => {
    const first = harness();
    first.last().rejectUpgrade(401);
    await flush();
    expect(first.last().terminated).toBe(true);
    expect(first.ended()).toEqual({ kind: "rejected" });
    expect(first.lines).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    // Another status at the upgrade is just a lost connection.
    const other = harness();
    other.last().rejectUpgrade(502);
    await flush();
    expect(other.ended()).toBeUndefined();
    expect(other.lines).toEqual(["Connection lost; reconnecting in 1 s…"]);
    other.run.stop();

    const later = harness();
    later.last().open();
    later.last().ready();
    later.last().closeFromServer(1006);
    await vi.advanceTimersByTimeAsync(1000);
    expect(later.sockets).toHaveLength(2);
    // Revoked or replaced while this computer was away: the relay says 401, not 4001.
    later.last().rejectUpgrade(401);
    await flush();
    expect(later.ended()).toEqual({ kind: "exit", code: CONNECT_EXIT.unlinked });
    expect(later.lines.at(-1)).toBe("This computer was unlinked. Run `npm run connect` to link it again.");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(later.sockets).toHaveLength(2);
  });

  it("stops with exit 0", async () => {
    const h = harness();
    const s = h.last();
    s.open();
    s.ready();
    h.run.stop();
    expect(s.closedWith).toEqual({ code: 1000, reason: expect.any(String) });
    s.closeFromServer(1000);
    await flush();
    expect(h.ended()).toEqual({ kind: "exit", code: 0 });
    expect(h.lines).toEqual(CONNECTED);
    expect(vi.getTimerCount()).toBe(0);
    h.run.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("stops with exit 0 mid-backoff", async () => {
    const h = harness();
    h.last().closeFromServer(1006);
    h.run.stop();
    await flush();
    expect(h.ended()).toEqual({ kind: "exit", code: 0 });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("stops with exit 0 even if the close never completes", async () => {
    const h = harness();
    h.last().open();
    h.run.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.last().terminated).toBe(true);
    expect(h.ended()).toEqual({ kind: "exit", code: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("runConnection with the real MCP handler", () => {
  it("never prints request or response bodies", async () => {
    const MARK = "SECRET-WORKOUT";
    const outputs: string[] = [];
    const capture = (...args: unknown[]) => {
      outputs.push(args.map(String).join(" "));
    };
    const spies = [
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
        capture(chunk);
        return true;
      }),
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
        capture(chunk);
        return true;
      }),
      ...(["log", "error", "warn", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(capture)),
    ];
    try {
      const newServer = makeServerFactory(SAMPLE, TIME_ZONE);
      const lines: string[] = [];
      let socket!: FakeSocket;
      const run = runConnection(LINK, {
        openSocket: (url, token, instance) => (socket = new FakeSocket(url, token, instance)),
        handle: (req) => handleMcpRequest(newServer, req),
        hello: HELLO,
        print: (line) => lines.push(line),
      });
      socket.open();
      socket.ready();
      const call = (id: string, name: string, args: Record<string, unknown>) =>
        request(id, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
      socket.message(call("p", "exercise_progress", { exercise: MARK }));
      socket.message(call("f", "find_exercises", { query: MARK }));
      socket.message(request("bad", `{"broken ${MARK}`));
      await vi.waitFor(() => expect(socket.of("response")).toHaveLength(3), { timeout: 5000 });

      const responses = socket.of("response");
      // The marker went through: it's in the requests and in at least one answer.
      expect(responses.some((r) => String(r.body).includes(MARK))).toBe(true);
      for (const r of responses) expect(r.status).toBeGreaterThanOrEqual(200);

      run.stop();
      socket.closeFromServer(1000);
      expect(await run.done).toEqual({ kind: "exit", code: 0 });

      const everything = [...lines, ...outputs].join("\n");
      expect(everything).not.toContain(MARK);
      expect(everything).not.toContain(TOKEN);
      expect(everything).not.toContain(socket.instance);
      expect(lines).toEqual(CONNECTED);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("runConnection over a real ws socket", () => {
  /** A tiny relay: 401 unless the bearer token matches, else a socket the test talks to. */
  async function fakeRelay() {
    const wss = new WebSocketServer({ noServer: true });
    const sockets: ServerSocket[] = [];
    const received: Array<Record<string, unknown>> = [];
    const instances: Array<string | string[] | undefined> = [];
    const http = createHttpServer();
    http.on("upgrade", (req, socket, head) => {
      instances.push(req.headers["x-connector-instance"]);
      if (req.url !== "/connector" || req.headers.authorization !== `Bearer ${TOKEN}`) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on("message", (data) => received.push(JSON.parse(String(data)) as Record<string, unknown>));
        sockets.push(ws);
      });
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const relay = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const close = async () => {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    };
    return { relay, sockets, received, instances, close };
  }

  it("is rejected with a wrong token", async () => {
    const relay = await fakeRelay();
    try {
      const run = runConnection({ ...LINK, relay: relay.relay, token: "wrong" }, { handle: async () => new Response("{}"), hello: HELLO, print: () => {} });
      expect(await run.done).toEqual({ kind: "rejected" });
    } finally {
      await relay.close();
    }
  });

  it("says hello, answers a request, and exits 30 on 4001", async () => {
    const relay = await fakeRelay();
    try {
      const lines: string[] = [];
      const run = runConnection(
        { ...LINK, relay: relay.relay },
        {
          handle: async (req) => new Response(`echo ${await req.text()}`, { headers: { "content-type": "text/plain" } }),
          hello: HELLO,
          print: (line) => lines.push(line),
        },
      );
      await vi.waitFor(() => expect(relay.sockets).toHaveLength(1));
      const ws = relay.sockets[0]!;
      const { received } = relay;
      await vi.waitFor(() => expect(received[0]).toEqual({ type: "hello", ...HELLO }));
      ws.send(JSON.stringify({ type: "ready", email: "sam@example.com" }));
      ws.send(JSON.stringify(request("q", "ping?")));
      await vi.waitFor(() => expect(received).toHaveLength(3));
      expect(received.slice(1)).toEqual([
        { type: "ack", id: "q" },
        { type: "response", id: "q", status: 200, headers: { "content-type": "text/plain" }, body: "echo ping?" },
      ]);
      ws.close(4001, "unlinked");
      expect(await run.done).toEqual({ kind: "exit", code: 30 });
      expect(lines).toEqual([...CONNECTED, "This computer was unlinked. Run `npm run connect` to link it again."]);
    } finally {
      await relay.close();
    }
  });

  it("sends its instance ID at the upgrade, the same one after a reconnect", async () => {
    const relay = await fakeRelay();
    try {
      const lines: string[] = [];
      const run = runConnection(
        { ...LINK, relay: relay.relay },
        { handle: async () => new Response("{}"), hello: HELLO, print: (line) => lines.push(line), random: () => 0 },
      );
      await vi.waitFor(() => expect(relay.sockets).toHaveLength(1));
      relay.sockets[0]!.terminate();
      await vi.waitFor(() => expect(relay.sockets).toHaveLength(2), { timeout: 3000 });
      const [first, second] = relay.instances;
      expect(first).toMatch(/^[0-9a-f]{32}$/);
      expect(second).toBe(first);
      run.stop();
      expect(await run.done).toEqual({ kind: "exit", code: 0 });
      expect(lines.join("\n")).not.toContain(first);
    } finally {
      await relay.close();
    }
  });

  it("closes with 1000 on stop", async () => {
    const relay = await fakeRelay();
    try {
      const run = runConnection({ ...LINK, relay: relay.relay }, { handle: async () => new Response("{}"), hello: HELLO, print: () => {} });
      await vi.waitFor(() => expect(relay.sockets).toHaveLength(1));
      const closed = new Promise<number>((resolve) => relay.sockets[0]!.on("close", (code) => resolve(code)));
      await vi.waitFor(() => expect(relay.sockets[0]!.readyState).toBe(1));
      run.stop();
      expect(await closed).toBe(1000);
      expect(await run.done).toEqual({ kind: "exit", code: 0 });
    } finally {
      await relay.close();
    }
  });
});

describe("buildHello", () => {
  it("builds a hello with seven tools and the SDK's protocol versions", async () => {
    const hello = await buildHello(makeServerFactory(SAMPLE, TIME_ZONE));
    expect(hello.version).toBe(CONNECTOR_VERSION);
    expect(hello.protocolVersions).toEqual(SUPPORTED_PROTOCOL_VERSIONS);
    expect(hello.serverInfo).toEqual({ name: "hevy-viz", version: "1.0.0" });
    expect(hello.capabilities).toHaveProperty("tools");
    expect((hello.tools as Array<{ name: string }>).map((t) => t.name).toSorted()).toEqual([
      "balance",
      "consistency",
      "exercise_progress",
      "find_exercises",
      "main_lifts",
      "recent_workouts",
      "sync_now",
    ]);
    expect(hello).not.toHaveProperty("type");
  });
});

describe("npm run connect", () => {
  it("exits 1 with the time zone message for a bad HEVY_VIZ_TZ", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "mcp/connect.ts")], {
      env: { ...process.env, HEVY_VIZ_TZ: "Not/AZone", HEVY_VIZ_RELAY: "http://127.0.0.1:9" },
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('HEVY_VIZ_TZ "Not/AZone" isn\'t a time zone.');
    expect(result.stdout).toBe("");
  });

  it("exits 0 on Ctrl+C while linking", async () => {
    // A relay that hands out a code and then stays pending, so the connector waits in linkComputer.
    const http = createHttpServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/link/start") res.end(JSON.stringify({ device_code: "dev", user_code: "TEST-CODE" }));
      else res.end(JSON.stringify({ status: "pending" }));
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const relay = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
      const child = spawn(process.execPath, ["--import", "tsx", join(ROOT, "mcp/connect.ts")], {
        env: { ...process.env, HEVY_VIZ_RELAY: relay, HEVY_VIZ_TZ: TIME_ZONE },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
        if (stdout.includes("Waiting…")) child.kill("SIGINT");
      });
      const status = await new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
      expect(status).toBe(0);
      expect(stdout).toBe(`To link this computer, open ${relay}/link and enter: TEST-CODE\nWaiting… (the code expires in 10 minutes)\n`);
    } finally {
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  }, 20_000);
});
