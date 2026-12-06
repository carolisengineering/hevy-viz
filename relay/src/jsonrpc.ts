import type { Hello } from "./protocol.ts";

// The relay reads a JSON-RPC body only to write its own replies when the
// computer can't answer. Everything else passes through untouched.

export interface Peeked {
  kind: "request" | "notification" | "other";
  method?: string;
  id?: string | number | null;
  protocolVersion?: string;
}

export interface RelayResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type Reason = "offline" | "daily" | "burst" | "busy" | "tooLarge";

export const SENTENCES = {
  offline: "Your hevy-viz computer isn't connected. Start `npm run connect` on it, and keep it awake.",
  daily: "You've reached today's limit of 500 requests; it resets at midnight UTC.",
  burst: "Too many requests in the last minute; try again in a minute.",
  busy: "Your hevy-viz computer is still working on other requests; try again in a moment.",
  tooLarge: "The answer from your hevy-viz computer was too large to pass on.",
  notLinked: "Link your computer first: run `npm run connect` in hevy-viz.",
} as const;

// SUPPORTED_PROTOCOL_VERSIONS from MCP SDK 1.32.2, used until a computer has connected once.
const DEFAULT_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
const DEFAULT_SERVER_INFO = { name: "hevy-viz", version: "1.0.0" };
const DEFAULT_CAPABILITIES = { tools: { listChanged: true } };

export function peek(body: string): Peeked {
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return { kind: "other" };
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) return { kind: "other" };
  const m = message as Record<string, unknown>;
  if (typeof m.method !== "string") return { kind: "other" };

  const peeked: Peeked = { kind: "notification", method: m.method };
  if (m.id !== undefined) {
    if (typeof m.id !== "string" && typeof m.id !== "number" && m.id !== null) return { kind: "other" };
    peeked.kind = "request";
    peeked.id = m.id;
  }
  if (m.method === "initialize") {
    const params = m.params;
    if (typeof params === "object" && params !== null) {
      const version = (params as Record<string, unknown>).protocolVersion;
      if (typeof version === "string") peeked.protocolVersion = version;
    }
  }
  return peeked;
}

function json(payload: unknown): RelayResponse {
  return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
}

function rpcError(id: string | number | null | undefined, message: string): RelayResponse {
  return json({ jsonrpc: "2.0", id: id ?? null, error: { code: -32000, message } });
}

export function relayReply(peeked: Peeked, reason: Reason, hello: Omit<Hello, "type"> | null): RelayResponse {
  if (peeked.kind === "notification") {
    return { status: 202, headers: { "content-type": "application/json" }, body: "" };
  }
  if (peeked.kind === "request") {
    const id = peeked.id ?? null;
    switch (peeked.method) {
      case "initialize": {
        const versions = hello?.protocolVersions.length ? hello.protocolVersions : DEFAULT_PROTOCOL_VERSIONS;
        const protocolVersion =
          peeked.protocolVersion !== undefined && versions.includes(peeked.protocolVersion)
            ? peeked.protocolVersion
            : versions[0]!;
        const result: Record<string, unknown> = {
          protocolVersion,
          capabilities: hello?.capabilities ?? DEFAULT_CAPABILITIES,
          serverInfo: hello?.serverInfo ?? DEFAULT_SERVER_INFO,
        };
        if (hello?.instructions !== undefined) result.instructions = hello.instructions;
        return json({ jsonrpc: "2.0", id, result });
      }
      case "tools/list":
        if (!hello) return rpcError(id, SENTENCES.notLinked);
        return json({ jsonrpc: "2.0", id, result: { tools: hello.tools } });
      case "tools/call":
        return json({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: SENTENCES[reason] }], isError: true },
        });
    }
  }
  return rpcError(peeked.id, SENTENCES[reason]);
}

// The Worker's own reply when the user's object can't answer. The computer may
// well be linked, so tools/list says it isn't connected rather than "link it first";
// initialize still gets the built-in defaults.
export function unreachableReply(peeked: Peeked): RelayResponse {
  if (peeked.kind === "request" && peeked.method === "tools/list") return rpcError(peeked.id, SENTENCES.offline);
  return relayReply(peeked, "offline", null);
}
