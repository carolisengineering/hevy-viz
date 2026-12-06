import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";

// Placeholders until the real classes land in user-relay.ts and gate.ts.
export class UserRelay extends DurableObject<Env> {}
export class Gate extends DurableObject<Env> {}

export default {
  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
