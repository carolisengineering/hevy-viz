import { getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { env, exports } from "cloudflare:workers";
import { SESSION_COOKIE, signValue } from "../src/cookies.ts";
import { pkcePair } from "../src/google.ts";
import { providerOptions } from "../src/index.ts";
import { CONNECTOR_VERSION, type ForwardedRequest, type Hello, parseRelayMessage } from "../src/protocol.ts";
import { toBase64Url } from "../src/token.ts";

export const ORIGIN = env.RELAY_ORIGIN;

// Calls the Worker itself, through the OAuth provider and its routes. Redirects are returned, not followed.
export function worker(request: Request): Promise<Response> {
  return exports.default.fetch(new Request(request, { redirect: "manual" }));
}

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

export function upgradeRequest(token?: string, instance?: string): Request {
  const headers: Record<string, string> = { Upgrade: "websocket" };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  if (instance !== undefined) headers["X-Connector-Instance"] = instance;
  return new Request("https://relay.test/connector", { headers });
}

// A connector instance ID the way the connector makes one: 16 random bytes as lowercase hex.
export function newInstance(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Computer {
  ws: WebSocket;
  received: string[];
  closed: Promise<{ code: number; reason: string }>;
}

export interface ConnectOptions {
  // Go through the Worker's `/connector` route instead of calling the object directly.
  viaWorker?: boolean;
  // Sent as `X-Connector-Instance`; omitted when undefined, as an older connector would.
  instance?: string;
}

// Opens a socket the way the connector does and waits for the relay's `ready`.
// Passes the hello through unchanged apart from the fields given in `hello`.
// Throws unless the first answer is `ready`; pass { expectReady: false } to observe a refusal such as 4003.
export async function connectComputer(
  sub: string,
  token: string,
  hello: Partial<Hello> = {},
  options: ConnectOptions & { expectReady?: boolean } = {},
): Promise<Computer> {
  const { ws, received, closed } = await openComputer(sub, token, options);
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
export async function openComputer(sub: string, token: string, options: ConnectOptions = {}): Promise<Computer> {
  const request = upgradeRequest(token, options.instance);
  const response = await (options.viaWorker ? worker(request) : userStub(sub).fetch(request));
  const ws = response.webSocket;
  if (!ws) throw new Error(`upgrade refused with ${response.status}`);
  ws.accept();
  const received: string[] = [];
  ws.addEventListener("message", (event) => {
    received.push(String(event.data));
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason }));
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

// A `Cookie` header value holding a signed session for this user.
export async function sessionCookie(sub: string, email: string): Promise<string> {
  const value = await signValue({ sub, email, exp: Date.now() + 3_600_000 }, env.COOKIE_SECRET);
  return `${SESSION_COOKIE}=${value}`;
}

export const CLIENT_REDIRECT = "https://client.test/cb";

// A public client created the way an administrator would, with no registration endpoint.
export async function createClient(clientName = "Test client", redirectUri = CLIENT_REDIRECT): Promise<string> {
  const client = await getOAuthApi(providerOptions(ORIGIN), env).createClient({
    redirectUris: [redirectUri],
    clientName,
    tokenEndpointAuthMethod: "none",
  });
  return client.clientId;
}

// The client's side of PKCE uses the same S256 recipe as the relay's own Google sign-in.
export const pkce = pkcePair;

export function authorizeUrl(clientId: string, challenge: string, redirectUri = CLIENT_REDIRECT): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state: "client-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
    scope: "mcp offline_access",
  });
  return `${ORIGIN}/authorize?${params}`;
}

// The `name=value` part of each Set-Cookie header.
export function setCookies(response: Response): string[] {
  return response.headers.getSetCookie().map((line) => line.split(";")[0]!);
}

// Shows the consent page to a signed-in user; returns the page, its handle and the cookies to send back.
export async function openConsent(
  sub: string,
  email: string,
  clientId: string,
  challenge: string,
  redirectUri = CLIENT_REDIRECT,
): Promise<{ response: Response; html: string; handle: string; cookie: string }> {
  const session = await sessionCookie(sub, email);
  const response = await worker(
    new Request(authorizeUrl(clientId, challenge, redirectUri), { headers: { Cookie: session } }),
  );
  const html = await response.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const cookie = [session, ...setCookies(response)].join("; ");
  return { response, html, handle, cookie };
}

export function consentForm(cookie: string, fields: Record<string, string>): Request {
  return new Request(`${ORIGIN}/authorize`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

// Runs the whole authorization code flow for a user and returns the access token.
export async function accessToken(sub: string, email: string): Promise<string> {
  const clientId = await createClient();
  const { verifier, challenge } = await pkce();
  const { handle, cookie } = await openConsent(sub, email, clientId, challenge);
  const allowed = await worker(consentForm(cookie, { handle, sub, decision: "approve" }));
  const code = new URL(allowed.headers.get("Location") ?? "").searchParams.get("code");
  if (!code) throw new Error(`no authorization code (status ${allowed.status})`);
  const response = await worker(
    new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: CLIENT_REDIRECT,
        client_id: clientId,
        code_verifier: verifier,
      }),
    }),
  );
  const tokens = (await response.json()) as { access_token?: string };
  if (!tokens.access_token) throw new Error(`no access token (status ${response.status})`);
  return tokens.access_token;
}

const encodeJson = (value: unknown) => toBase64Url(new TextEncoder().encode(JSON.stringify(value)));

// Google's ID token, unsigned: the relay reads it straight from Google over TLS.
export function idToken(claims: Record<string, unknown>): string {
  return `${encodeJson({ alg: "RS256", typ: "JWT" })}.${encodeJson(claims)}.c2lnbmF0dXJl`;
}

export function validClaims(nonce: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: "https://accounts.google.com",
    aud: env.GOOGLE_CLIENT_ID,
    sub: "109876543210",
    email: "sam@example.com",
    email_verified: true,
    nonce,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  };
}
