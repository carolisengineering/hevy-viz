import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const CODE_PATTERN = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

// A fresh name per test keeps counters and codes from leaking between tests.
function freshGate() {
  return env.GATE.get(env.GATE.idFromName(crypto.randomUUID()));
}

describe("Gate", () => {
  it("starts, approves and hands over a link once", async () => {
    const gate = freshGate();
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    const started = await gate.startLink("1.1.1.1", now);
    expect(started).not.toBeNull();
    expect(started!.expiresAt).toBe(now + 600_000);
    expect(started!.deviceCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await gate.poll(started!.deviceCode, now + 1)).toEqual({ status: "pending" });
    const typed = started!.userCode.toLowerCase().replace("-", " ");
    expect(await gate.approve(typed, "sub-1", "a@example.com", now + 2)).toBe("approved");
    expect(await gate.approve(started!.userCode, "sub-2", "b@example.com", now + 3)).toBe("unknown");
    expect(await gate.poll(started!.deviceCode, now + 4)).toEqual({
      status: "approved",
      sub: "sub-1",
      email: "a@example.com",
    });
    expect(await gate.poll(started!.deviceCode, now + 5)).toEqual({ status: "expired" });
  });

  it("treats unknown codes as expired or unknown", async () => {
    const gate = freshGate();
    expect(await gate.poll("nope")).toEqual({ status: "expired" });
    expect(await gate.approve("BCDF-GHJK", "s", "e@example.com")).toBe("unknown");
    expect(await gate.approve("", "s", "e@example.com")).toBe("unknown");
  });

  it("expires a code after 10 minutes", async () => {
    const gate = freshGate();
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    const started = (await gate.startLink("1.1.1.1", now))!;
    expect(await gate.approve(started.userCode, "s", "e@example.com", now + 600_001)).toBe("unknown");
    expect(await gate.poll(started.deviceCode, now + 600_001)).toEqual({ status: "expired" });
  });

  it("limits link starts to 20 per hour per IP", async () => {
    const gate = freshGate();
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    for (let i = 0; i < 20; i++) expect(await gate.startLink("1.1.1.1", now + i)).not.toBeNull();
    expect(await gate.startLink("1.1.1.1", now + 21)).toBeNull();
    expect(await gate.startLink("2.2.2.2", now + 22)).not.toBeNull();
    expect(await gate.startLink("1.1.1.1", now + HOUR)).not.toBeNull();
  });

  it("limits link starts to 200 per day overall", async () => {
    const gate = freshGate();
    const now = Date.UTC(2026, 11, 1, 0, 0, 0);
    for (let ip = 0; ip < 10; ip++) {
      for (let i = 0; i < 20; i++) expect(await gate.startLink(`10.0.0.${ip}`, now + ip * 1000 + i)).not.toBeNull();
    }
    expect(await gate.startLink("10.0.0.99", now + 20_000)).toBeNull();
    expect(await gate.startLink("10.0.0.99", now + DAY)).not.toBeNull();
  });

  it("does not count a refused IP start toward the global limit", async () => {
    const gate = freshGate();
    const now = Date.UTC(2026, 11, 1, 0, 0, 0);
    for (let i = 0; i < 20; i++) await gate.startLink("1.1.1.1", now + i);
    for (let i = 0; i < 50; i++) expect(await gate.startLink("1.1.1.1", now + 100 + i)).toBeNull();
    // 20 used so far; 180 more from other IPs must all succeed.
    for (let ip = 0; ip < 9; ip++) {
      for (let i = 0; i < 20; i++) expect(await gate.startLink(`10.0.0.${ip}`, now + 1000 + i)).not.toBeNull();
    }
    expect(await gate.startLink("10.0.0.99", now + 2000)).toBeNull();
  });

  it("formats user codes from the unambiguous alphabet", async () => {
    const gate = freshGate();
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    const codes = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const started = (await gate.startLink("1.1.1.1", now + i))!;
      expect(started.userCode).toMatch(CODE_PATTERN);
      codes.add(started.userCode);
    }
    expect(codes.size).toBe(20);
  });
});
