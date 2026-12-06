import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_RELAY, deleteLink, LinkError, linkComputer, readLink, relayUrl, saveLink, unlinkComputer, type SavedLink } from "./relay-link.ts";

const RELAY = "https://relay.test";
const TOKEN = "secret-token-9d41";
const LINK: SavedLink = { relay: RELAY, token: TOKEN, email: "carol@example.com" };

const dirs: string[] = [];
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-link-"));
  dirs.push(dir);
  return join(dir, "data", "relay-token.json");
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const START = { device_code: "dev", user_code: "ABCD-1234", verification_uri: `${RELAY}/link`, expires_in: 600, interval: 5 };
const sleep = async () => {};

function fakeFetch(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, calls };
}

describe("token file", () => {
  it("saves the link with mode 0600 and reads it back", () => {
    const file = tempFile();
    saveLink(LINK, file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readLink(file)).toEqual(LINK);
    chmodSync(file, 0o644);
    saveLink({ ...LINK, email: "other@example.com" }, file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readLink(file)?.email).toBe("other@example.com");
  });

  it("treats a missing or damaged file as not linked", () => {
    const file = tempFile();
    expect(readLink(file)).toBeNull();
    saveLink(LINK, file);
    writeFileSync(file, "{not json");
    expect(readLink(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ relay: RELAY, token: 5, email: "x" }));
    expect(readLink(file)).toBeNull();
  });

  it("deletes the file, and a missing file is fine", () => {
    const file = tempFile();
    saveLink(LINK, file);
    deleteLink(file);
    expect(existsSync(file)).toBe(false);
    expect(() => deleteLink(file)).not.toThrow();
  });
});

describe("relayUrl", () => {
  it("picks HEVY_VIZ_RELAY, then the saved relay, then the default", () => {
    expect(relayUrl({ HEVY_VIZ_RELAY: "https://env.test/" }, LINK)).toBe("https://env.test");
    expect(relayUrl({}, { ...LINK, relay: "https://saved.test//" })).toBe("https://saved.test");
    expect(relayUrl({}, null)).toBe(DEFAULT_RELAY);
    expect(relayUrl({ HEVY_VIZ_RELAY: "" }, LINK)).toBe(RELAY);
  });
  it("defaults to the deployed relay", () => {
    expect(DEFAULT_RELAY).toBe("https://hevy-viz-relay.offhours.workers.dev");
  });
});

describe("linkComputer", () => {
  it("prints the code, polls, saves nothing itself, returns the link", async () => {
    const { fn, calls } = fakeFetch([json(START), json({ status: "pending" }), json({ status: "approved", token: TOKEN, email: LINK.email, relay: RELAY })]);
    const lines: string[] = [];
    const sleeps: number[] = [];
    const link = await linkComputer(RELAY, { fetch: fn, print: (l) => lines.push(l), sleep: async (ms) => void sleeps.push(ms) });
    expect(link).toEqual(LINK);
    expect(lines).toEqual([`To link this computer, open ${RELAY}/link and enter: ABCD-1234`, "Waiting… (the code expires in 10 minutes)", "✓ Linked to carol@example.com"]);
    expect(calls.map((c) => c.url)).toEqual([`${RELAY}/link/start`, `${RELAY}/link/poll`, `${RELAY}/link/poll`]);
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ device_code: "dev" });
    expect(sleeps).toEqual([5000]);
  });

  it("stops with the expiry sentence on 410", async () => {
    const { fn } = fakeFetch([json(START), json({ status: "expired" }, 410)]);
    await expect(linkComputer(RELAY, { fetch: fn, print: () => {}, sleep })).rejects.toThrow("The code expired. Run `npm run connect` to try again.");
  });

  it("reports the relay's 429 text", async () => {
    const { fn } = fakeFetch([json({ error: "Too many link attempts; try again later." }, 429)]);
    const err = await linkComputer(RELAY, { fetch: fn, print: () => {}, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(LinkError);
    expect(err.message).toBe("Too many link attempts; try again later.");
  });

  it("reports an unreachable relay", async () => {
    const { fn } = fakeFetch([new TypeError("fetch failed")]);
    await expect(linkComputer(RELAY, { fetch: fn, print: () => {}, sleep })).rejects.toThrow(`Couldn't reach the relay at ${RELAY}.`);
    const second = fakeFetch([json(START), new TypeError("fetch failed")]);
    await expect(linkComputer(RELAY, { fetch: second.fn, print: () => {}, sleep })).rejects.toThrow(`Couldn't reach the relay at ${RELAY}.`);
  });

  it("fails plainly on an unexpected status", async () => {
    const { fn } = fakeFetch([json({}, 500)]);
    await expect(linkComputer(RELAY, { fetch: fn, print: () => {}, sleep })).rejects.toThrow("The relay answered with an unexpected response (500). Try again later.");
  });

  it("never prints the token", async () => {
    const { fn } = fakeFetch([json(START), json({ status: "approved", token: TOKEN, email: LINK.email, relay: RELAY })]);
    const lines: string[] = [];
    await linkComputer(RELAY, { fetch: fn, print: (l) => lines.push(l), sleep });
    expect(lines.join("\n")).not.toContain(TOKEN);
  });
});

describe("unlinkComputer", () => {
  it("deletes the file on 204 and on 401, keeps it on 500", async () => {
    for (const [status, kept] of [[204, false], [401, false], [500, true]] as const) {
      const file = tempFile();
      saveLink(LINK, file);
      const { fn, calls } = fakeFetch([new Response(null, { status })]);
      const run = unlinkComputer(LINK, { fetch: fn, file });
      if (kept) await expect(run).rejects.toBeInstanceOf(LinkError);
      else await run;
      expect(existsSync(file)).toBe(kept);
      expect(calls[0].url).toBe(`${RELAY}/connector/unlink`);
      expect(new Headers(calls[0].init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("keeps the file and doesn't leak the token when the relay is unreachable", async () => {
    const file = tempFile();
    saveLink(LINK, file);
    const { fn } = fakeFetch([new TypeError("fetch failed")]);
    const err = await unlinkComputer(LINK, { fetch: fn, file }).catch((e) => e);
    expect(err).toBeInstanceOf(LinkError);
    expect(err.message).not.toContain(TOKEN);
    expect(readFileSync(file, "utf8")).toContain(TOKEN);
  });
});
