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
// Each consent page writes a record to KV, whose free daily writes all accounts share.
const MAX_CONSENT_PAGES_PER_HOUR = 30;
const MINUTE_MS = 60_000;
const MAX_IN_FLIGHT = 4;
const MAX_PER_DAY = 500;
const MAX_PER_MINUTE = 30;
const MAX_RESPONSE_CHARS = 524_288;
// WebSocket "internal error": the computer accepted the socket but never answered.
const CLOSE_UNRESPONSIVE = 1011;
const CLOSE_NORMAL = 1000;
// One run of `npm run connect`: 16 random bytes as lowercase hex.
const INSTANCE_PATTERN = /^[0-9a-f]{32}$/;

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

// Consent pages shown to this account in the clock hour `hour` (floor(ms / 3 600 000)).
interface ConsentPages {
  hour: number;
  count: number;
}

// Per-socket state that survives hibernation. Change it only through
// updateAttachment, which keeps the fields it isn't given.
interface Attachment {
  ready: boolean;
  // Set before the relay closes a socket, since getWebSockets() may still list it.
  closed?: boolean;
  // The connector run's `X-Connector-Instance`, when it sent a valid one.
  instance?: string;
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

// One per Google account. Holds the connector's hibernating WebSocket. Account
// state, counters and per-socket state are kept in storage or socket attachments,
// since the object may hibernate between any two calls. Only requests in progress
// live in memory (`pending`, `inFlight`, `admission`): while one is in progress
// the object can't hibernate. Tokens, hellos and bodies are never logged.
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

    const header = request.headers.get("X-Connector-Instance");
    const instance = header !== null && INSTANCE_PATTERN.test(header) ? header : undefined;
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const now = Date.now();
    const open = this.ctx.getWebSockets().filter((ws) => !this.isClosed(ws));
    // A connector that comes back after a silent drop (sleep, a network switch)
    // finds its own old socket still listed: that is not a replacement.
    const replacing = open.some((ws) => {
      const other = this.attachment(ws).instance;
      return instance === undefined || other === undefined || other !== instance;
    });

    if (!replacing) {
      for (const ws of open) this.closeSocket(ws, CLOSE_NORMAL, "reconnected");
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ ready: false, instance } satisfies Attachment);
    } else {
      const hour = Math.floor(now / HOUR_MS);
      const stored = await this.ctx.storage.get<Replacements>("replacements");
      const count = stored?.hour === hour ? stored.count : 0;
      if (count >= MAX_REPLACEMENTS_PER_HOUR) {
        // Accept so the connector sees a close code it understands, then close at once.
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment({ ready: false, closed: true, instance } satisfies Attachment);
        server.close(CLOSE.replaced, "replaced too often");
      } else {
        this.closeAll(CLOSE.replaced, "replaced");
        await this.ctx.storage.put<Replacements>("replacements", { hour, count: count + 1 });
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment({ ready: false, instance } satisfies Attachment);
      }
    }
    await this.ctx.storage.put("lastSeenAt", now);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (this.isClosed(ws)) return;
    const parsed = typeof message === "string" ? parseConnectorMessage(message) : null;
    if (!parsed) {
      // Before `ready` the only message is the hello. One the relay can't read
      // comes from a connector too old or too new for it: say so with 4003.
      if (!this.attachment(ws).ready) this.closeSocket(ws, CLOSE.outdated, "unreadable hello");
      return;
    }
    switch (parsed.type) {
      case "hello": {
        if (parsed.version < CONNECTOR_VERSION) {
          this.closeSocket(ws, CLOSE.outdated, "outdated connector");
          return;
        }
        const account = await this.ctx.storage.get<Account>("account");
        if (!account) return;
        const { type: _type, ...hello } = parsed;
        try {
          await this.ctx.storage.put<Omit<Hello, "type">>("hello", hello);
        } catch {
          // Too large to keep, most likely: the relay can't answer for this computer.
          this.closeSocket(ws, CLOSE.outdated, "hello not stored");
          return;
        }
        if (this.isClosed(ws)) return;
        this.updateAttachment(ws, { ready: true });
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

  // Answers the computer's close so its side finishes at once (a clean Ctrl+C
  // shouldn't wait out its grace period), and stops counting it as connected.
  // Codes a close frame may not carry (1005, 1006, 1015) and the other reserved
  // ones a WebSocket's close() refuses are answered with 1000.
  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const sendable = code === CLOSE_NORMAL || (code >= 3000 && code <= 4999);
    this.closeSocket(ws, sendable ? code : CLOSE_NORMAL, reason);
    await this.touch();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.markClosed(ws);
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
        this.closeSocket(ws, CLOSE_UNRESPONSIVE, "unresponsive");
      }, timeouts.ackMs);
      entry.responseTimer = setTimeout(offline, timeouts.responseMs);
    });
  }

  // Counts one consent page for this account. False once the hour's limit is
  // reached: the caller then answers 429 before writing anything to KV.
  async consentAllowed(now: number = Date.now()): Promise<boolean> {
    const hour = Math.floor(now / HOUR_MS);
    const stored = await this.ctx.storage.get<ConsentPages>("consentPages");
    const count = stored?.hour === hour ? stored.count : 0;
    if (count >= MAX_CONSENT_PAGES_PER_HOUR) return false;
    await this.ctx.storage.put<ConsentPages>("consentPages", { hour, count: count + 1 });
    return true;
  }

  async status(): Promise<Status> {
    const account = await this.ctx.storage.get<Account>("account");
    const lastSeenAt = (await this.ctx.storage.get<number>("lastSeenAt")) ?? null;
    const connected = this.readySocket() !== undefined;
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
    for (const ws of this.ctx.getWebSockets()) this.closeSocket(ws, code, reason);
  }

  // Marks the socket closed first so no later request picks it, then closes it.
  private closeSocket(ws: WebSocket, code: number, reason: string): void {
    this.markClosed(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed, or the code can't be sent: the close is done either way.
    }
    this.failPending(ws);
  }

  private markClosed(ws: WebSocket): void {
    try {
      this.updateAttachment(ws, { ready: false, closed: true });
    } catch {
      // A socket that is fully closed may refuse a new attachment; it is no longer listed.
    }
  }

  private attachment(ws: WebSocket): Attachment {
    return (ws.deserializeAttachment() as Attachment | null) ?? { ready: false };
  }

  // Keeps the fields not given, the connector instance among them.
  private updateAttachment(ws: WebSocket, changes: Partial<Attachment>): void {
    ws.serializeAttachment({ ...this.attachment(ws), ...changes } satisfies Attachment);
  }

  private readySocket(): WebSocket | undefined {
    return this.ctx.getWebSockets().find((ws) => {
      const state = this.attachment(ws);
      return state.ready && !state.closed;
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

  // Every request waiting on this socket gets the offline reply.
  private failPending(ws: WebSocket): void {
    for (const entry of this.pending.values()) {
      if (entry.ws === ws) entry.settle("offline");
    }
  }

  private isClosed(ws: WebSocket): boolean {
    return Boolean(this.attachment(ws).closed);
  }
}
