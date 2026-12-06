import { OAuthProvider, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import { deleteAccount, deletePage, privacyPage, signOut, startPage, unlink } from "./account.ts";
import { authorize, googleCallback, googleStart } from "./auth.ts";
import { linkPage, linkPoll, linkStart, linkSubmit } from "./link.ts";
import type { Env } from "./env.ts";
import { mcpHandler } from "./mcp-route.ts";
import { notFoundPage } from "./pages.ts";
import { tokenObjectId } from "./token.ts";

export { UserRelay } from "./user-relay.ts";
export { Gate } from "./gate.ts";

const unauthorized = () => new Response("Unauthorized", { status: 401 });

// The connector token from `Authorization: Bearer`, and the object its prefix names.
// Null for a malformed token, or a prefix that isn't one of this namespace's ids.
function connectorTarget(request: Request, env: Env): { token: string; id: DurableObjectId } | null {
  const token = /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  const prefix = token === undefined ? null : tokenObjectId(token);
  if (!token || !prefix) return null;
  try {
    return { token, id: env.USER_RELAY.idFromString(prefix) };
  } catch {
    return null;
  }
}

// GET /connector: the computer's WebSocket. The object checks the whole token.
async function connector(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected a WebSocket upgrade", { status: 426 });
  }
  const target = connectorTarget(request, env);
  if (!target) return unauthorized();
  return env.USER_RELAY.get(target.id).fetch(request);
}

// POST /connector/unlink: `npm run connect -- --unlink`.
async function connectorUnlink(request: Request, env: Env): Promise<Response> {
  const target = connectorTarget(request, env);
  if (!target) return unauthorized();
  const unlinked = await env.USER_RELAY.get(target.id).unlinkWithToken(target.token);
  return unlinked ? new Response(null, { status: 204 }) : unauthorized();
}

// Everything the OAuth provider doesn't handle itself.
export async function route(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  switch (`${request.method} ${pathname}`) {
    case "GET /auth/google/start":
      return googleStart(request, env);
    case "GET /auth/google/callback":
      return googleCallback(request, env);
    case "GET /authorize":
    case "POST /authorize":
      return authorize(request, env);
    case "GET /connector":
      return connector(request, env);
    case "POST /connector/unlink":
      return connectorUnlink(request, env);
    case "POST /link/start":
      return linkStart(request, env);
    case "POST /link/poll":
      return linkPoll(request, env);
    case "GET /link":
      return linkPage(request, env);
    case "POST /link":
      return linkSubmit(request, env);
    case "GET /":
      return startPage(request, env);
    case "GET /privacy":
      return privacyPage();
    case "POST /account/unlink":
      return unlink(request, env);
    case "POST /account/signout":
      return signOut();
    case "GET /account/delete":
      return deletePage(request, env);
    case "POST /account/delete":
      return deleteAccount(request, env);
    default:
      return notFoundPage();
  }
}

export function providerOptions(origin: string): OAuthProviderOptions<Env> {
  return {
    apiRoute: "/mcp",
    apiHandler: mcpHandler,
    defaultHandler: { fetch: route },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    // No clientRegistrationEndpoint: claude.ai uses Client ID Metadata Documents.
    clientIdMetadataDocumentEnabled: true,
    // Keep a fallback copy (a KV write) only of Anthropic's documents.
    clientIdMetadataDocumentFallback: { eligible: (id) => id.startsWith("https://claude.ai/") },
    resourceMetadata: { resource: `${origin}/mcp` },
    scopesSupported: ["mcp", "offline_access"],
    requiredScopes: ["mcp"],
    accessTokenTTL: 86_400,
    refreshTokenTTL: 2_592_000,
    refreshTokenIdleTTL: 2_592_000,
  };
}

let provider: OAuthProvider<Env> | undefined;

export default {
  fetch(request, env, ctx) {
    provider ??= new OAuthProvider(providerOptions(env.RELAY_ORIGIN));
    return provider.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
