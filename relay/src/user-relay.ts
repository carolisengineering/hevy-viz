import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import { CLOSE, CONNECTOR_VERSION, type Hello, parseConnectorMessage, type Ready } from "./protocol.ts";
import { newConnectorToken, sameHex, sha256Hex } from "./token.ts";

const HOUR_MS = 3_600_000;
const MAX_REPLACEMENTS_PER_HOUR = 10;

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
      case "ack":
      case "response":
        // Task 6: route to the pending-request map.
        return;
    }
  }

  async webSocketClose(): Promise<void> {
    await this.touch();
  }

  async webSocketError(): Promise<void> {
    await this.touch();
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
    }
  }

  private isClosed(ws: WebSocket): boolean {
    return Boolean((ws.deserializeAttachment() as Attachment | null)?.closed);
  }
}
