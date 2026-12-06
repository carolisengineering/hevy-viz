// Wire protocol between the relay and the local connector. This file has no
// imports on purpose: the Node connector in mcp/ imports it directly.

export const CONNECTOR_VERSION = 1;

export const CLOSE = { unlinked: 4001, replaced: 4002, outdated: 4003 } as const;

export const FORWARDED_HEADERS = ["content-type", "accept", "mcp-protocol-version"] as const;

export interface Hello {
  type: "hello";
  version: number;
  protocolVersions: string[];
  serverInfo: { name: string; version: string };
  capabilities: Record<string, unknown>;
  instructions?: string;
  tools: unknown[];
}

export interface Ready {
  type: "ready";
  email: string;
}

export interface ForwardedRequest {
  type: "request";
  id: string;
  headers: Record<string, string>;
  body: string;
}

export interface Ack {
  type: "ack";
  id: string;
}

export interface ForwardedResponse {
  type: "response";
  id: string;
  status: number;
  headers: Record<string, string>;
  body: string;
}

type Obj = Record<string, unknown>;

function parseObject(text: string): Obj | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every((item) => typeof item === "string");
}

export function parseConnectorMessage(text: string): Hello | Ack | ForwardedResponse | null {
  const m = parseObject(text);
  if (!m) return null;
  switch (m.type) {
    case "hello": {
      const info = m.serverInfo;
      if (
        typeof m.version !== "number" ||
        !isStringArray(m.protocolVersions) ||
        !isObject(info) ||
        typeof info.name !== "string" ||
        typeof info.version !== "string" ||
        !isObject(m.capabilities) ||
        (m.instructions !== undefined && typeof m.instructions !== "string") ||
        !Array.isArray(m.tools)
      ) {
        return null;
      }
      return m as unknown as Hello;
    }
    case "ack":
      return typeof m.id === "string" ? (m as unknown as Ack) : null;
    case "response":
      if (
        typeof m.id !== "string" ||
        typeof m.status !== "number" ||
        !isStringRecord(m.headers) ||
        typeof m.body !== "string"
      ) {
        return null;
      }
      return m as unknown as ForwardedResponse;
    default:
      return null;
  }
}

export function parseRelayMessage(text: string): Ready | ForwardedRequest | null {
  const m = parseObject(text);
  if (!m) return null;
  switch (m.type) {
    case "ready":
      return typeof m.email === "string" ? (m as unknown as Ready) : null;
    case "request":
      if (typeof m.id !== "string" || !isStringRecord(m.headers) || typeof m.body !== "string") return null;
      return m as unknown as ForwardedRequest;
    default:
      return null;
  }
}
