import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env, Props } from "../src/env.ts";
import { SENTENCES } from "../src/jsonrpc.ts";
import { mcpHandler } from "../src/mcp-route.ts";
import { FORWARDED_HEADERS } from "../src/protocol.ts";
import { toBase64Url } from "../src/token.ts";
import {
  accessToken,
  answerRequests,
  connectComputer,
  ORIGIN,
  rpc,
  upgradeRequest,
  userStub,
  waitFor,
  worker,
} from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const callBody = (id = 1) => rpc("tools/call", id, { name: "first_tool", arguments: {} });
const sentence = (body: string) => JSON.parse(body).result.content[0].text;

async function linkedUser(email = "a@example.com") {
  const sub = crypto.randomUUID();
  const token = await userStub(sub).link(sub, email);
  return { sub, token, email };
}

function mcp(bearer: string | null, body: BodyInit | null, init: { method?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...init.headers,
  };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return worker(new Request(`${ORIGIN}/mcp`, { method: init.method ?? "POST", headers, body }));
}

// An env whose user objects are a stand-in with this handleMcp.
function fakeEnv(handleMcp: (input: never) => Promise<unknown>): Env {
  return {
    ...env,
    USER_RELAY: {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ handleMcp }),
    },
  } as unknown as Env;
}

const fakeCtx = { props: { sub: "sub-1", email: "a@example.com" } satisfies Props } as unknown as ExecutionContext;

// Calls the handler directly with a stand-in for the user's object.
function withFakeObject(handleMcp: () => Promise<unknown>, body: string) {
  const request = new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body });
  return mcpHandler.fetch(request, fakeEnv(handleMcp), fakeCtx);
}

describe("/mcp", () => {
  it("forwards an authorized request to that user's computer only", async () => {
    const a = await linkedUser("a@example.com");
    const b = await linkedUser("b@example.com");
    const computerA = await connectComputer(a.sub, a.token, {}, { viaWorker: true });
    const seenA = answerRequests(computerA, (request) => ({
      response: { body: JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(request.body).id, result: { from: "A" } }) },
    }));

    const fromB = await mcp(await accessToken(b.sub, b.email), callBody(7));
    expect(fromB.status).toBe(200);
    expect(sentence(await fromB.text())).toBe(SENTENCES.offline);
    expect(seenA).toHaveLength(0);

    const fromA = await mcp(await accessToken(a.sub, a.email), callBody(8));
    expect(fromA.status).toBe(200);
    expect(await fromA.json()).toEqual({ jsonrpc: "2.0", id: 8, result: { from: "A" } });
    expect(seenA).toHaveLength(1);
  });

  it("refuses GET and DELETE with 405, and bodies over 64 KB with 413", async () => {
    const { sub, email } = await linkedUser();
    const token = await accessToken(sub, email);
    for (const method of ["GET", "DELETE"]) {
      const response = await mcp(token, null, { method });
      expect(response.status, method).toBe(405);
      expect(response.headers.get("Allow")).toBe("POST");
    }
    // Declared too large.
    const declared = await mcp(token, "x".repeat(65_537));
    expect(declared.status).toBe(413);
    // Streamed with no length, too large once read.
    const chunk = new TextEncoder().encode("x".repeat(16_384));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 5; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    const streamed = await mcp(token, stream);
    expect(streamed.status).toBe(413);
    // Exactly 64 KB is allowed.
    const padded = callBody(3);
    const atLimit = await mcp(token, padded + " ".repeat(65_536 - padded.length));
    expect(atLimit.status).toBe(200);
    expect(sentence(await atLimit.text())).toBe(SENTENCES.offline);
  });

  it("never forwards Authorization", async () => {
    const { sub, token, email } = await linkedUser();
    const computer = await connectComputer(sub, token, {}, { viaWorker: true });
    const seen = answerRequests(computer, () => ({ response: { body: '{"jsonrpc":"2.0","id":1,"result":{}}' } }));
    const bearer = await accessToken(sub, email);
    const response = await mcp(bearer, callBody(), {
      headers: { "mcp-protocol-version": "2025-06-18", cookie: "c=1", "x-other": "y" },
    });
    expect(response.status).toBe(200);
    await waitFor(() => seen.length === 1);
    expect(Object.keys(seen[0]!.headers).sort()).toEqual([...FORWARDED_HEADERS].sort());
    expect(seen[0]!.headers).toEqual({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    });
    expect(JSON.stringify(seen[0])).not.toContain(bearer);

    // The Worker itself hands the object only those headers, by lowercase name.
    let given: unknown;
    const capture = (input: unknown) => {
      given = input;
      return Promise.resolve({ status: 200, headers: {}, body: "{}" });
    };
    const request = new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        Cookie: "c=1",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: callBody(),
    });
    await mcpHandler.fetch(request, fakeEnv(capture), fakeCtx);
    expect(given).toEqual({
      headers: { "content-type": "application/json", "mcp-protocol-version": "2025-06-18" },
      body: callBody(),
    });
  });

  it("replies offline when the user's object fails, and logs only the error's name", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = () => Promise.reject(new RangeError("object evicted SECRET-BODY"));
    const response = await withFakeObject(failing, callBody(4));
    expect(response.status).toBe(200);
    const reply = (await response.json()) as { id: number; result: { isError: boolean; content: { text: string }[] } };
    expect(reply.id).toBe(4);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0]!.text).toBe(SENTENCES.offline);
    expect(logged.mock.calls).toEqual([["hevy-viz relay: /mcp failed: RangeError"]]);

    // The computer may well be linked: tools/list says offline, not "link your computer first".
    const list = (await (await withFakeObject(failing, rpc("tools/list", 5))).json()) as {
      id: number;
      error: { message: string };
    };
    expect(list.id).toBe(5);
    expect(list.error.message).toBe(SENTENCES.offline);

    // initialize still answers with the built-in defaults.
    const init = (await (
      await withFakeObject(failing, rpc("initialize", 6, { protocolVersion: "2025-06-18" }))
    ).json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "hevy-viz" } });

    // A notification still gets its 202, with no body.
    const note = await withFakeObject(failing, rpc("notifications/initialized", undefined));
    expect(note.status).toBe(202);
    expect(await note.text()).toBe("");
    expect(logged).toHaveBeenCalledTimes(4);
    for (const [line] of logged.mock.calls) expect(String(line)).not.toContain("SECRET-BODY");
  });

  it("replies offline when the computer's answer can't become a Response", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    // Each of these makes workerd's Response constructor throw.
    const answers = [
      { status: 200, headers: { "content-type": "bad\r\nvalue" }, body: "{}" },
      { status: 200, headers: { "content-type": "bad\u0000value" }, body: "{}" },
      { status: 200, headers: { "bad name": "x" }, body: "{}" },
      { status: 600, headers: {}, body: "{}" },
    ];
    for (const answer of answers) {
      const response = await withFakeObject(() => Promise.resolve(answer), callBody(9));
      expect(response.status, JSON.stringify(answer)).toBe(200);
      const reply = (await response.json()) as { id: number; result: { isError: boolean; content: { text: string }[] } };
      expect(reply.id).toBe(9);
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0]!.text).toBe(SENTENCES.offline);
    }
    const names = ["TypeError", "TypeError", "TypeError", "RangeError"];
    expect(logged.mock.calls).toEqual(names.map((name) => [`hevy-viz relay: /mcp failed: ${name}`]));
  });

  it("passes on a null-body status without its body", async () => {
    const answer = () => Promise.resolve({ status: 204, headers: { "content-type": "text/plain" }, body: "ignored" });
    const response = await withFakeObject(answer, callBody());
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    const empty = () => Promise.resolve({ status: 202, headers: {}, body: "" });
    const accepted = await withFakeObject(empty, callBody());
    expect(accepted.status).toBe(202);
    expect(accepted.body).toBeNull();
  });
});

describe("/connector", () => {
  it("upgrades with a valid token, and wants an upgrade", async () => {
    const { sub, token } = await linkedUser();
    const computer = await connectComputer(sub, token, {}, { viaWorker: true });
    expect((await userStub(sub).status()).connected).toBe(true);
    computer.ws.close(1000, "done");
    const plain = await worker(new Request(`${ORIGIN}/connector`, { headers: { Authorization: `Bearer ${token}` } }));
    expect(plain.status).toBe(426);
  });

  it("refuses a forged token prefix at /connector", async () => {
    const b = await linkedUser();
    const prefix = b.token.split(".")[0]!;
    const randomSecret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const forged = await worker(upgradeRequest(`${prefix}.${randomSecret}`));
    expect(forged.status).toBe(401);
    expect(forged.webSocket).toBeNull();
    const garbage = await worker(upgradeRequest(`${"f".repeat(64)}.${randomSecret}`));
    expect(garbage.status).toBe(401);
    expect((await worker(upgradeRequest("not-a-token"))).status).toBe(401);
    expect((await worker(upgradeRequest())).status).toBe(401);
    expect((await userStub(b.sub).status()).connected).toBe(false);
  });

  it("unlinks through /connector/unlink", async () => {
    const { sub, token } = await linkedUser();
    const computer = await connectComputer(sub, token, {}, { viaWorker: true });
    const unlink = (bearer?: string) =>
      worker(
        new Request(`${ORIGIN}/connector/unlink`, {
          method: "POST",
          headers: bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` },
        }),
      );
    const other = await linkedUser();
    expect((await unlink(`${token.split(".")[0]}.${other.token.split(".")[1]}`)).status).toBe(401);
    expect((await unlink(`${"f".repeat(64)}.${token.split(".")[1]}`)).status).toBe(401);
    expect((await unlink()).status).toBe(401);
    expect((await userStub(sub).status()).linked).toBe(true);

    const response = await unlink(token);
    expect(response.status).toBe(204);
    expect((await computer.closed).code).toBe(4001);
    expect((await userStub(sub).status()).linked).toBe(false);
    expect((await unlink(token)).status).toBe(401);
  });
});
