import { env } from "cloudflare:workers";
import { CONNECTOR_VERSION, type ForwardedRequest, type Hello, parseRelayMessage } from "../src/protocol.ts";

export const HELLO_FIXTURE: Hello = {
  type: "hello",
  version: CONNECTOR_VERSION,
  protocolVersions: ["2025-11-25", "2025-06-18"],
  serverInfo: { name: "test-server", version: "0.0.1" },
  capabilities: { tools: {} },
  instructions: "Test instructions.",
  tools: [
    { name: "first_tool", description: "An invented tool.", inputSchema: { type: "object" } },
    { name: "second_tool", description: "Another invented tool.", inputSchema: { type: "object" } },
  ],
};

export function userStub(sub: string) {
  return env.USER_RELAY.get(env.USER_RELAY.idFromName(sub));
}

export function upgradeRequest(token?: string): Request {
  const headers: Record<string, string> = { Upgrade: "websocket" };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return new Request("https://relay.test/connector", { headers });
}

export interface Computer {
  ws: WebSocket;
  received: string[];
  closed: Promise<{ code: number }>;
}

// Opens a socket the way the connector does and waits for the relay's `ready`.
// Passes the hello through unchanged apart from the fields given in `hello`.
// Throws unless the first answer is `ready`; pass { expectReady: false } to observe a refusal such as 4003.
export async function connectComputer(
  sub: string,
  token: string,
  hello: Partial<Hello> = {},
  options: { expectReady?: boolean } = {},
): Promise<Computer> {
  const { ws, received, closed } = await openComputer(sub, token);
  const firstMessage = new Promise<void>((resolve) => {
    const done = () => resolve();
    ws.addEventListener("message", done, { once: true });
    ws.addEventListener("close", done, { once: true });
  });
  ws.send(JSON.stringify({ ...HELLO_FIXTURE, ...hello }));
  await firstMessage;
  if (options.expectReady !== false && parseRelayMessage(received[0] ?? "")?.type !== "ready") {
    throw new Error("connector did not receive ready");
  }
  return { ws, received, closed };
}

// Opens a socket without saying hello.
export async function openComputer(sub: string, token: string): Promise<Computer> {
  const response = await userStub(sub).fetch(upgradeRequest(token));
  const ws = response.webSocket;
  if (!ws) throw new Error(`upgrade refused with ${response.status}`);
  ws.accept();
  const received: string[] = [];
  ws.addEventListener("message", (event) => {
    received.push(String(event.data));
  });
  const closed = new Promise<{ code: number }>((resolve) => {
    ws.addEventListener("close", (event) => resolve({ code: event.code }));
  });
  return { ws, received, closed };
}

export interface ComputerAnswer {
  // Defaults to true. Set false to stay silent, as a hung connector would.
  ack?: boolean;
  // Omit to acknowledge without ever answering.
  response?: { status?: number; headers?: Record<string, string>; body: string };
}

// Makes a connected computer behave: for each forwarded request, `decide` says
// whether to ack and what to answer. Returns the requests it saw.
export function answerRequests(
  computer: Computer,
  decide: (request: ForwardedRequest) => ComputerAnswer,
): ForwardedRequest[] {
  const seen: ForwardedRequest[] = [];
  computer.ws.addEventListener("message", (event) => {
    const request = parseRelayMessage(String(event.data));
    if (request?.type !== "request") return;
    seen.push(request);
    const answer = decide(request);
    if (answer.ack !== false) computer.ws.send(JSON.stringify({ type: "ack", id: request.id }));
    if (answer.response) {
      const { status = 200, headers = { "content-type": "application/json" }, body } = answer.response;
      computer.ws.send(JSON.stringify({ type: "response", id: request.id, status, headers, body }));
    }
  });
  return seen;
}

export const rpc = (method: string, id: number | undefined, params?: unknown): string =>
  JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, params });

export async function waitFor(condition: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
