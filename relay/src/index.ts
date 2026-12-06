import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";

// Placeholders until the real class lands in user-relay.ts.
export class UserRelay extends DurableObject<Env> {}
export { Gate } from "./gate.ts";

export default {
  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
