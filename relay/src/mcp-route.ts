import type { Env, Props } from "./env.ts";
import { peek, type RelayResponse, unreachableReply } from "./jsonrpc.ts";
import { FORWARDED_HEADERS } from "./protocol.ts";

const MAX_BODY_BYTES = 65_536;
// Statuses whose responses can't carry a body; workerd throws if given one.
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function tooLarge(): Response {
  return new Response("Request body too large", { status: 413, headers: { "Content-Type": "text/plain" } });
}

// Reads the body, giving up as soon as it passes the limit. Null when too large.
async function readCapped(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function toResponse({ status, headers, body }: RelayResponse): Response {
  return new Response(NULL_BODY_STATUSES.has(status) ? null : body || null, { status, headers });
}

// The MCP endpoint, behind the OAuth provider: `ctx.props` comes from a valid
// access token. Forwards the request to the user's own object, and from there
// to their computer. Bodies, tokens and headers are never logged.
export const mcpHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return tooLarge();
    const body = await readCapped(request);
    if (body === null) return tooLarge();

    // Only these, by their lowercase names; never Authorization or cookies.
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }

    const { sub } = ctx.props as Props;
    try {
      const reply = await env.USER_RELAY.get(env.USER_RELAY.idFromName(sub)).handleMcp({ headers, body });
      // Inside the try: a header value or status workerd refuses must not become a 500.
      return toResponse(reply);
    } catch (error) {
      // The object was evicted or redeployed mid-request, or its answer can't be
      // passed on: answer as if the computer were offline. The log line holds the
      // error's name only: a message could quote the request or the answer.
      console.error(`hevy-viz relay: /mcp failed: ${error instanceof Error ? error.name : "unknown error"}`);
      return toResponse(unreachableReply(peek(body)));
    }
  },
};
