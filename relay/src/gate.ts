import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import { sha256Hex, toBase64Url } from "./token.ts";

const LINK_TTL_MS = 600_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const PER_IP_PER_HOUR = 20;
const GLOBAL_PER_DAY = 200;
const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
// Largest multiple of 20 that fits in a byte; bytes at or above it are redrawn.
const UNBIASED_LIMIT = 240;

export type PollResult = { status: "pending" } | { status: "expired" } | { status: "approved"; sub: string; email: string };

function randomLetters(count: number): string {
  let out = "";
  while (out.length < count) {
    for (const byte of crypto.getRandomValues(new Uint8Array(count * 2))) {
      if (byte < UNBIASED_LIMIT && out.length < count) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}

function normalizeUserCode(text: string): string {
  const letters = text.toUpperCase().replace(/[^A-Z]/g, "");
  return letters.length === 8 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : "";
}

// Hands out device-code links and rate-limits who may start one. Device codes
// are stored only as their SHA-256, and nothing here is ever logged.
export class Gate extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS codes (device_hash TEXT PRIMARY KEY, user_code TEXT UNIQUE, expires INTEGER, sub TEXT, email TEXT)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS counters (key TEXT PRIMARY KEY, count INTEGER, window INTEGER)");
  }

  private sweep(now: number): void {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM codes WHERE expires <= ?", now);
    sql.exec(
      "DELETE FROM counters WHERE (key = 'global' AND window < ?) OR (key != 'global' AND window < ?)",
      Math.floor(now / DAY_MS),
      Math.floor(now / HOUR_MS),
    );
  }

  private count(key: string, window: number): number {
    const row = this.ctx.storage.sql
      .exec<{ count: number }>("SELECT count FROM counters WHERE key = ? AND window = ?", key, window)
      .toArray()[0];
    return row?.count ?? 0;
  }

  private bump(key: string, window: number): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO counters (key, count, window) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET " +
        "count = CASE WHEN window = excluded.window THEN count + 1 ELSE 1 END, window = excluded.window",
      key,
      window,
    );
  }

  async startLink(
    ip: string,
    now = Date.now(),
  ): Promise<{ deviceCode: string; userCode: string; expiresAt: number } | null> {
    const deviceCode = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const deviceHash = await sha256Hex(deviceCode);
    // Everything below is synchronous, so no other call can interleave.
    this.sweep(now);
    const hour = Math.floor(now / HOUR_MS);
    const day = Math.floor(now / DAY_MS);
    // Check both limits before counting either, so a refusal consumes nothing.
    if (this.count(`ip:${ip}`, hour) >= PER_IP_PER_HOUR) return null;
    if (this.count("global", day) >= GLOBAL_PER_DAY) return null;
    this.bump(`ip:${ip}`, hour);
    this.bump("global", day);

    const sql = this.ctx.storage.sql;
    let userCode: string;
    do {
      const letters = randomLetters(8);
      userCode = `${letters.slice(0, 4)}-${letters.slice(4)}`;
    } while (sql.exec("SELECT 1 FROM codes WHERE user_code = ?", userCode).toArray().length > 0);
    const expiresAt = now + LINK_TTL_MS;
    sql.exec("INSERT INTO codes (device_hash, user_code, expires) VALUES (?, ?, ?)", deviceHash, userCode, expiresAt);
    return { deviceCode, userCode, expiresAt };
  }

  async approve(userCode: string, sub: string, email: string, now = Date.now()): Promise<"approved" | "unknown"> {
    this.sweep(now);
    const normalized = normalizeUserCode(userCode);
    if (!normalized) return "unknown";
    const result = this.ctx.storage.sql.exec(
      "UPDATE codes SET sub = ?, email = ? WHERE user_code = ? AND sub IS NULL",
      sub,
      email,
      normalized,
    );
    return result.rowsWritten > 0 ? "approved" : "unknown";
  }

  // Drops every code approved for this account, so deleting it can't be undone by a poll.
  async forget(sub: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM codes WHERE sub = ?", sub);
  }

  async poll(deviceCode: string, now = Date.now()): Promise<PollResult> {
    const deviceHash = await sha256Hex(deviceCode);
    this.sweep(now);
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<{ sub: string | null; email: string | null }>(
        "SELECT sub, email FROM codes WHERE device_hash = ?",
        deviceHash,
      )
      .toArray()[0];
    if (!row) return { status: "expired" };
    if (row.sub === null || row.email === null) return { status: "pending" };
    sql.exec("DELETE FROM codes WHERE device_hash = ?", deviceHash);
    return { status: "approved", sub: row.sub, email: row.email };
  }
}
