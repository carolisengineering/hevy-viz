import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Gate, UserRelay } from "./index.ts";

export interface Env {
  OAUTH_KV: KVNamespace;
  USER_RELAY: DurableObjectNamespace<UserRelay>;
  GATE: DurableObjectNamespace<Gate>;
  OAUTH_PROVIDER: OAuthHelpers;
  RELAY_ORIGIN: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  COOKIE_SECRET: string;
}

export interface Props {
  sub: string;
  email: string;
}
