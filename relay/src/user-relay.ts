import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import { type Peeked, peek, type Reason, relayReply, type RelayResponse } from "./jsonrpc.ts";
import {
  CLOSE,
  CONNECTOR_VERSION,
  FORWARDED_HEADERS,
  type ForwardedRequest,
  type ForwardedResponse,
  type Hello,
  parseConnectorMessage,
  type Ready,
} from "./protocol.ts";
import { newConnectorToken, sameHex, sha256Hex } from "./token.ts";

const HOUR_MS = 3_600_000;
const MAX_REPLACEMENTS_PER_HOUR = 10;
const MINUTE_MS = 60_000;
const MAX_IN_FLIGHT = 4;
const MAX_PER_DAY = 500;
const MAX_PER_MINUTE = 30;
const MAX_RESPONSE_CHARS = 524_288;
// WebSocket "internal error": the computer accepted the socket but never answered.
const CLOSE_UNRESPONSIVE = 1011;

interface Account {
  sub: string;
  email: string;
  // Absent once unlinked; the next link sets a fresh one.
  tokenHash?: string;
  linkedAt: number;
}

interface Replacements {
  hour: number;
  count: number;
}

// Per-socket state that survives hibernation.
interface Attachment {
  ready: boolean;
  // Set before the relay closes a socket, since getWebSockets() may still list it.
  closed?: boolean;
}

// Request counts: `day` is the UTC date, `minute` is floor(ms / 60 000).
interface Counters {
  day: string;
  dayCount: number;
  minute: number;
  minuteCount: number;
}

export interface McpTimeouts {
  ackMs: number;
  responseMs: number;
}

// A request waiting for its computer. Lives only in memory: while one is
// pending the object has an RPC in progress, so it can't hibernate.
interface Pending {
  ws: WebSocket;
  // Ends the request with the computer's answer, or with the relay's own reply for a reason.
  settle: (outcome: RelayResponse | Reason) => void;
  ackTimer?: ReturnType<typeof setTimeout>;
  responseTimer?: ReturnType<typeof setTimeout>;
}

export interface Status {
  linked: boolean;
  connected: boolean;
  email: string | null;
  lastSeenAt: number | null;
}

// One per Google account. Holds the connector's hibernating WebSocket. Nothing
// here is kept in memory across calls (the object may hibernate between any two
// of them), and tokens, hellos and bodies are never logged.
export class UserRelay extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  // Admitted requests not yet settled. Counts from admission, before the entry is in `pending`.
  private inFlight = 0;
  // Admission (limit checks plus counting) runs one request at a time, so two
  // concurrent calls can't both pass a limit while one waits on storage.
  private admission: Promise<unknown> = Promise.resolve();

  async link(sub: string, email: string): Promise<string> {
    const { token, hash } = await newConnectorToken(this.ctx.id.toString());
    await this.ctx.storage.put<Account>("account", { sub, email, tokenHash: hash, linkedAt: Date.now() });
    this.closeAll(CLOSE.unlinked, "unlinked");
    return token;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    const account = await this.ctx.storage.get<Account>("account");
    if (!account?.tokenHash || !(await this.tokenMatches(request, account.tokenHash))) {
      return new Response("Unauthorized", { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const now = Date.now();
    const hour = Math.floor(now / HOUR_MS);
    const stored = await this.ctx.storage.get<Replacements>("replacements");
    const count = stored?.hour === hour ? stored.count : 0;

    if (count >= MAX_REPLACEMENTS_PER_HOUR) {
      // Accept so the connector sees a close code it understands, then close at once.
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ ready: false, closed: true } satisfies Attachment);
      server.close(CLOSE.replaced, "replaced too often");
    } else {
      const hadOpen = this.ctx.getWebSockets().some((ws) => !this.isClosed(ws));
      this.closeAll(CLOSE.replaced, "replaced");
      if (hadOpen) await this.ctx.storage.put<Replacements>("replacements", { hour, count: count + 1 });
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ ready: false } satisfies Attachment);
    }
    await this.ctx.storage.put("lastSeenAt", now);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string" || this.isClosed(ws)) return;
    const parsed = parseConnectorMessage(message);
    if (!parsed) return;
    switch (parsed.type) {
      case "hello": {
        if (parsed.version < CONNECTOR_VERSION) {
          ws.close(CLOSE.outdated, "outdated connector");
          return;
        }
        const account = await this.ctx.storage.get<Account>("account");
        if (!account) return;
        const { type: _type, ...hello } = parsed;
        await this.ctx.storage.put<Omit<Hello, "type">>("hello", hello);
        ws.serializeAttachment({ ready: true } satisfies Attachment);
        ws.send(JSON.stringify({ type: "ready", email: account.email } satisfies Ready));
        return;
      }
      case "ack": {
        const entry = this.pending.get(parsed.id);
        if (entry?.ackTimer) {
          clearTimeout(entry.ackTimer);
          entry.ackTimer = undefined;
        }
        return;
      }
      case "response":
        this.pending.get(parsed.id)?.settle(this.answerFrom(parsed));
        return;
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.failPending(ws);
    await this.touch();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.failPending(ws);
    await this.touch();
  }

  // Forwards one MCP request to the connected computer and returns its answer,
  // or the relay's own reply when the computer can't give one.
  async handleMcp(
    input: { headers: Record<string, string>; body: string },
    now: number = Date.now(),
    timeouts: McpTimeouts = { ackMs: 5_000, responseMs: 150_000 },
  ): Promise<RelayResponse> {
    const peeked = peek(input.body);
    const ws = this.readySocket();
    if (!ws) return this.reply(peeked, "offline");

    const admitted = this.admission.then(() => this.admit(now));
    this.admission = admitted.catch(() => undefined);
    const refusal = await admitted;
    if (refusal) return this.reply(peeked, refusal);

    const id = crypto.randomUUID();
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_HEADERS) {
      const value = input.headers[name];
      if (value !== undefined) headers[name] = value;
    }
    return new Promise<RelayResponse>((resolve) => {
      const entry: Pending = {
        ws,
        settle: (outcome) => {
          // Only the first outcome counts; clearing every timer lets the object sleep.
          if (!this.pending.delete(id)) return;
          this.inFlight--;
          clearTimeout(entry.ackTimer);
          clearTimeout(entry.responseTimer);
          resolve(typeof outcome === "string" ? this.reply(peeked, outcome) : Promise.resolve(outcome));
        },
      };
      this.pending.set(id, entry);
      const offline = () => entry.settle("offline");
      try {
        ws.send(JSON.stringify({ type: "request", id, headers, body: input.body } satisfies ForwardedRequest));
      } catch {
        offline();
        return;
      }
      entry.ackTimer = setTimeout(() => {
        // The computer is unresponsive: drop it so later requests don't pick it.
        this.dropSocket(ws);
      }, timeouts.ackMs);
      entry.responseTimer = setTimeout(offline, timeouts.responseMs);
    });
  }

  async status(): Promise<Status> {
    const account = await this.ctx.storage.get<Account>("account");
    const lastSeenAt = (await this.ctx.storage.get<number>("lastSeenAt")) ?? null;
    const connected = this.ctx.getWebSockets().some((ws) => {
      const state = ws.deserializeAttachment() as Attachment | null;
      return Boolean(state?.ready) && !state?.closed;
    });
    return { linked: Boolean(account?.tokenHash), connected, email: account?.email ?? null, lastSeenAt };
  }

  async unlink(): Promise<void> {
    const account = await this.ctx.storage.get<Account>("account");
    if (account) {
      const { tokenHash: _gone, ...rest } = account;
      await this.ctx.storage.put<Account>("account", rest);
    }
    this.closeAll(CLOSE.unlinked, "unlinked");
  }

  async unlinkWithToken(token: string): Promise<boolean> {
    const account = await this.ctx.storage.get<Account>("account");
    if (!account?.tokenHash || !sameHex(await sha256Hex(token), account.tokenHash)) return false;
    await this.unlink();
    return true;
  }

  async deleteAccount(): Promise<void> {
    this.closeAll(CLOSE.unlinked, "unlinked");
    await this.ctx.storage.deleteAll();
  }

  // A socket closed by deleteAccount must not bring the account back to life.
  private async touch(): Promise<void> {
    if (await this.ctx.storage.get("account")) await this.ctx.storage.put("lastSeenAt", Date.now());
  }

  private async tokenMatches(request: Request, tokenHash: string): Promise<boolean> {
    const header = request.headers.get("Authorization") ?? "";
    const match = /^Bearer (\S+)$/.exec(header);
    if (!match) return false;
    return sameHex(await sha256Hex(match[1]!), tokenHash);
  }

  private closeAll(code: number, reason: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      ws.serializeAttachment({ ready: false, closed: true } satisfies Attachment);
      ws.close(code, reason);
      this.failPending(ws);
    }
  }

  private readySocket(): WebSocket | undefined {
    return this.ctx.getWebSockets().find((ws) => {
      const state = ws.deserializeAttachment() as Attachment | null;
      return Boolean(state?.ready) && !state?.closed;
    });
  }

  // Checks the limits in order and counts the request, atomically with respect
  // to other calls (see `admission`). Returns the reason to refuse, or null.
  private async admit(now: number): Promise<Reason | null> {
    if (this.inFlight >= MAX_IN_FLIGHT) return "busy";
    const day = new Date(now).toISOString().slice(0, 10);
    const minute = Math.floor(now / MINUTE_MS);
    const stored = await this.ctx.storage.get<Counters>("counters");
    const dayCount = stored?.day === day ? stored.dayCount : 0;
    const minuteCount = stored?.minute === minute ? stored.minuteCount : 0;
    if (dayCount >= MAX_PER_DAY) return "daily";
    if (minuteCount >= MAX_PER_MINUTE) return "burst";
    await this.ctx.storage.put<Counters>("counters", {
      day,
      dayCount: dayCount + 1,
      minute,
      minuteCount: minuteCount + 1,
    });
    this.inFlight++;
    return null;
  }

  private async reply(peeked: Peeked, reason: Reason): Promise<RelayResponse> {
    const hello = (await this.ctx.storage.get<Omit<Hello, "type">>("hello")) ?? null;
    return relayReply(peeked, reason, hello);
  }

  // What to pass on for the computer's answer. An answer that is too large, or
  // whose status a Response would reject, becomes one of the relay's own replies.
  private answerFrom({ status, headers, body }: ForwardedResponse): RelayResponse | Reason {
    if (body.length > MAX_RESPONSE_CHARS) return "tooLarge";
    if (!Number.isInteger(status) || status < 200 || status > 599) return "offline";
    const contentType = Object.entries(headers).find(([name]) => name.toLowerCase() === "content-type")?.[1];
    return { status, headers: contentType === undefined ? {} : { "content-type": contentType }, body };
  }

  // Marks the socket closed first so no later request picks it, then closes it.
  private dropSocket(ws: WebSocket): void {
    ws.serializeAttachment({ ready: false, closed: true } satisfies Attachment);
    try {
      ws.close(CLOSE_UNRESPONSIVE, "unresponsive");
    } catch {
      // Already closing.
    }
    this.failPending(ws);
  }

  // Every request waiting on this socket gets the offline reply.
  private failPending(ws: WebSocket): void {
    for (const entry of this.pending.values()) {
      if (entry.ws === ws) entry.settle("offline");
    }
  }

  private isClosed(ws: WebSocket): boolean {
    return Boolean((ws.deserializeAttachment() as Attachment | null)?.closed);
  }
}
