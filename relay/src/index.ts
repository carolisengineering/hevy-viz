import type { Env } from "./env.ts";

export { UserRelay } from "./user-relay.ts";
export { Gate } from "./gate.ts";

export default {
  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
