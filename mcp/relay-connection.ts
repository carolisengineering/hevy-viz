// The connector's side of the relay: one outbound WebSocket that the relay forwards
// MCP requests over, answered here on the user's computer. It prints status lines only:
// never the token, the instance ID, a request or response body, or headers.
import { randomBytes } from "node:crypto";
import type { ClientRequest, IncomingMessage } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { WebSocket, type RawData } from "ws";
import {
  CLOSE,
  CONNECTOR_VERSION,
  FORWARDED_HEADERS,
  parseRelayMessage,
  type Ack,
  type ForwardedRequest,
  type ForwardedResponse,
  type Hello,
} from "../relay/src/protocol.ts";
import type { SavedLink } from "./relay-link.ts";

/** Exit codes a service manager can be told not to restart on (see the README). */
export const CONNECT_EXIT = { unlinked: 30, replaced: 31, outdated: 32 } as const;

const PING_MS = 30_000;
const HANDSHAKE_MS = 30_000;
// How long stop() waits for the relay to answer the close before dropping the socket.
const STOP_GRACE_MS = 3_000;
const LOCAL_URL = "http://hevy-viz.local/mcp";

/** The subset of a `ws` WebSocket the connection uses, so tests can drive a fake one. */
export interface SocketLike {
  send(data: string): void;
  ping(): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  on(event: "open" | "pong", listener: () => void): unknown;
  on(event: "message", listener: (data: RawData, isBinary: boolean) => void): unknown;
  on(event: "close", listener: (code: number, reason: Buffer) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "unexpected-response", listener: (request: ClientRequest, response: IncomingMessage) => void): unknown;
}

/** "rejected": HTTP 401 at the upgrade before this run ever got `ready`. */
export type ConnectionEnd = { kind: "exit"; code: number } | { kind: "rejected" };

/** The hello the relay caches: what our own server says about itself when a client connects. */
export async function buildHello(newServer: () => McpServer): Promise<Omit<Hello, "type">> {
  const server = newServer();
  const client = new Client({ name: "hevy-viz-connector", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverSide);
    await client.connect(clientSide);
    const info = client.getServerVersion();
    const { tools } = await client.listTools();
    const instructions = client.getInstructions();
    return {
      version: CONNECTOR_VERSION,
      protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      serverInfo: { name: info?.name ?? "hevy-viz", version: info?.version ?? "0.0.0" },
      capabilities: { ...client.getServerCapabilities() },
      ...(instructions === undefined ? {} : { instructions }),
      tools,
    };
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

/** 1 s doubling to 60 s, scaled by a random factor between 0.5 and 1. */
export function backoffDelay(attempt: number, random: () => number): number {
  return Math.min(60_000, 1_000 * 2 ** attempt) * (0.5 + random() / 2);
}

const connectorUrl = (relay: string): string => `${relay.replace(/^http(s?):\/\//, "ws$1://")}/connector`;

// `instance` names this run of the connector, so the relay can tell its reconnect
// after a silent drop from another computer using the same link.
const openWs = (url: string, token: string, instance: string): SocketLike =>
  new WebSocket(url, {
    headers: { Authorization: `Bearer ${token}`, "X-Connector-Instance": instance },
    handshakeTimeout: HANDSHAKE_MS,
  });

const text = (data: RawData): string =>
  (Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)).toString("utf8");

const internalError = (id: string): ForwardedResponse => ({
  type: "response",
  id,
  status: 500,
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error." }, id: null }),
});

/**
 * Keeps one connection to the relay open, reconnecting with backoff, until a close code
 * says to stop, the relay rejects the token, or `stop()` is called. `done` resolves once.
 */
export function runConnection(
  link: SavedLink,
  deps: {
    openSocket?: (url: string, token: string, instance: string) => SocketLike;
    handle: (request: Request) => Promise<Response>;
    hello: Omit<Hello, "type">;
    print: (line: string) => void;
    random?: () => number;
  },
): { done: Promise<ConnectionEnd>; stop(): void } {
  const openSocket = deps.openSocket ?? openWs;
  const random = deps.random ?? Math.random;
  const url = connectorUrl(link.relay);
  // One per run, sent on every upgrade and never printed: 16 random bytes as lowercase hex.
  const instance = randomBytes(16).toString("hex");

  let attempt = 0;
  let everReady = false;
  let stopping = false;
  let finished = false;
  let socket: SocketLike | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;

  let resolveDone!: (end: ConnectionEnd) => void;
  const done = new Promise<ConnectionEnd>((resolve) => {
    resolveDone = resolve;
  });

  const clearTimers = () => {
    clearTimeout(retryTimer);
    clearInterval(pingTimer);
    clearTimeout(stopTimer);
    retryTimer = pingTimer = stopTimer = undefined;
  };

  const finish = (end: ConnectionEnd) => {
    if (finished) return;
    finished = true;
    clearTimers();
    socket = null;
    resolveDone(end);
  };

  const send = (ws: SocketLike, message: Hello | Ack | ForwardedResponse) => {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket closed meanwhile; its close event handles the rest.
    }
  };

  const answer = async (ws: SocketLike, forwarded: ForwardedRequest) => {
    send(ws, { type: "ack", id: forwarded.id });
    let reply: ForwardedResponse;
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(forwarded.headers)) {
        if ((FORWARDED_HEADERS as readonly string[]).includes(name.toLowerCase())) headers.set(name, value);
      }
      const response = await deps.handle(new Request(LOCAL_URL, { method: "POST", headers, body: forwarded.body }));
      const body = await response.text();
      const contentType = response.headers.get("content-type");
      reply = { type: "response", id: forwarded.id, status: response.status, headers: contentType === null ? {} : { "content-type": contentType }, body };
    } catch (e) {
      // The error's name only: a message could quote the request.
      console.error(`hevy-viz connect: a request failed (${e instanceof Error ? e.name : "unknown error"}).`);
      reply = internalError(forwarded.id);
    }
    send(ws, reply);
  };

  const retry = () => {
    const delay = backoffDelay(attempt, random);
    attempt++;
    deps.print(`Connection lost; reconnecting in ${Math.ceil(delay / 1000)} s…`);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      connect();
    }, delay);
  };

  const connect = () => {
    if (finished || stopping) return;
    const ws = openSocket(url, link.token, instance);
    socket = ws;
    let upgradeStatus: number | undefined;
    let closed = false;
    let awaitingPong = false;

    ws.on("open", () => {
      if (socket !== ws) return;
      send(ws, { type: "hello", ...deps.hello });
      pingTimer = setInterval(() => {
        if (awaitingPong) {
          ws.terminate();
          return;
        }
        awaitingPong = true;
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }, PING_MS);
    });

    ws.on("pong", () => {
      awaitingPong = false;
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary || socket !== ws) return;
      const message = parseRelayMessage(text(data));
      if (!message) return;
      if (message.type === "ready") {
        attempt = 0;
        if (everReady) {
          deps.print("✓ Reconnected.");
        } else {
          deps.print("✓ Connected. Claude can now reach your training data.");
          deps.print("  Leave this running. Ctrl+C to disconnect.");
        }
        everReady = true;
        return;
      }
      void answer(ws, message);
    });

    // Without this listener `ws` fails the handshake itself; with it, the status is ours to read.
    ws.on("unexpected-response", (_request, response) => {
      upgradeStatus = response.statusCode;
      ws.terminate();
    });

    // `ws` follows every error with a close; terminating makes sure of it.
    ws.on("error", () => {
      ws.terminate();
    });

    ws.on("close", (code) => {
      if (closed) return;
      closed = true;
      if (socket !== ws) return;
      socket = null;
      clearInterval(pingTimer);
      pingTimer = undefined;
      if (stopping) return finish({ kind: "exit", code: 0 });
      // Before any ready, a 401 at the upgrade means the saved link is no longer good.
      if (upgradeStatus === 401 && !everReady) return finish({ kind: "rejected" });
      // After one, it means what 4001 does: the relay answers a revoked or replaced token
      // with 401 at the upgrade, and sends 4001 only to a socket open at that moment.
      const closeCode = upgradeStatus === 401 ? CLOSE.unlinked : code;
      switch (closeCode) {
        case CLOSE.unlinked:
          deps.print("This computer was unlinked. Run `npm run connect` to link it again.");
          return finish({ kind: "exit", code: CONNECT_EXIT.unlinked });
        case CLOSE.replaced:
          deps.print("This computer's link was used from another connection; this one stopped.");
          return finish({ kind: "exit", code: CONNECT_EXIT.replaced });
        case CLOSE.outdated:
          deps.print("Update hevy-viz (git pull) and try again.");
          return finish({ kind: "exit", code: CONNECT_EXIT.outdated });
      }
      retry();
    });
  };

  const stop = () => {
    if (finished || stopping) return;
    stopping = true;
    clearTimers();
    const ws = socket;
    if (!ws) return finish({ kind: "exit", code: 0 });
    try {
      ws.close(1000, "stopped");
    } catch {
      ws.terminate();
    }
    if (finished) return;
    // A relay that never answers the close must not keep us waiting.
    stopTimer = setTimeout(() => {
      stopTimer = undefined;
      ws.terminate();
      finish({ kind: "exit", code: 0 });
    }, STOP_GRACE_MS);
  };

  connect();
  return { done, stop };
}
