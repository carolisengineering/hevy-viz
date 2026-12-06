// Linking this computer to the relay: the token file and the device-code flow.
// The token is a secret: it is written with mode 0600 and never printed or put in an error.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

// Placeholder until the relay is deployed.
export const DEFAULT_RELAY = "https://hevy-viz-relay.offhours.workers.dev";
export const TOKEN_FILE = `${ROOT}data/relay-token.json`;

const POLL_MS = 5000;

export interface SavedLink {
  relay: string;
  token: string;
  email: string;
}

export class LinkError extends Error {}

export function readLink(file = TOKEN_FILE): SavedLink | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<SavedLink> | null;
    if (v && typeof v.relay === "string" && typeof v.token === "string" && typeof v.email === "string") {
      return { relay: v.relay, token: v.token, email: v.email };
    }
  } catch {
    // Missing or damaged: not linked.
  }
  return null;
}

export function saveLink(link: SavedLink, file = TOKEN_FILE): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ relay: link.relay, token: link.token, email: link.email }), { mode: 0o600 });
  renameSync(temp, file);
  chmodSync(file, 0o600);
}

export function deleteLink(file = TOKEN_FILE): void {
  rmSync(file, { force: true });
}

const stripSlashes = (url: string) => url.replace(/\/+$/, "");

/** HEVY_VIZ_RELAY, then the saved relay, then the default; no trailing slash. */
export function relayUrl(env: NodeJS.ProcessEnv, saved: SavedLink | null): string {
  return stripSlashes(env.HEVY_VIZ_RELAY || saved?.relay || DEFAULT_RELAY);
}

async function call(f: typeof fetch, relay: string, path: string, init: RequestInit): Promise<Response> {
  try {
    return await f(`${relay}${path}`, { method: "POST", ...init });
  } catch {
    throw new LinkError(`Couldn't reach the relay at ${relay}.`);
  }
}

const unexpected = (status: number) => new LinkError(`The relay answered with an unexpected response (${status}). Try again later.`);

/** Runs the device-code flow. Saves nothing; the caller saves the returned link. */
export async function linkComputer(
  relay: string,
  deps: { fetch?: typeof fetch; print: (line: string) => void; sleep?: (ms: number) => Promise<void> },
): Promise<SavedLink> {
  const f = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const json = { "content-type": "application/json" };

  const start = await call(f, relay, "/link/start", { headers: json });
  if (start.status === 429) {
    const body = (await start.json().catch(() => null)) as { error?: unknown } | null;
    throw new LinkError(typeof body?.error === "string" ? body.error : "Too many link attempts; try again later.");
  }
  if (start.status !== 200) throw unexpected(start.status);
  const started = (await start.json().catch(() => null)) as { device_code?: unknown; user_code?: unknown } | null;
  if (typeof started?.device_code !== "string" || typeof started.user_code !== "string") throw unexpected(start.status);

  deps.print(`To link this computer, open ${relay}/link and enter: ${started.user_code}`);
  deps.print("Waiting… (the code expires in 10 minutes)");

  for (;;) {
    const res = await call(f, relay, "/link/poll", { headers: json, body: JSON.stringify({ device_code: started.device_code }) });
    if (res.status === 410) throw new LinkError("The code expired. Run `npm run connect` to try again.");
    if (res.status !== 200) throw unexpected(res.status);
    const body = (await res.json().catch(() => null)) as { status?: unknown; token?: unknown; email?: unknown; relay?: unknown } | null;
    if (body?.status === "approved") {
      if (typeof body.token !== "string" || typeof body.email !== "string") throw unexpected(res.status);
      deps.print(`✓ Linked to ${body.email}`);
      // The relay it called, not the one it reports: the saved link must match what relayUrl returns,
      // or the next run would see a different relay and link again.
      return { relay, token: body.token, email: body.email };
    }
    if (body?.status !== "pending") throw unexpected(res.status);
    await sleep(POLL_MS);
  }
}

/** Tells the relay to forget this computer, then deletes the file. A 401 means it already has. */
export async function unlinkComputer(saved: SavedLink, deps: { fetch?: typeof fetch; file?: string }): Promise<void> {
  const res = await call(deps.fetch ?? fetch, saved.relay, "/connector/unlink", { headers: { Authorization: `Bearer ${saved.token}` } });
  if (res.status === 204 || res.status === 401) {
    deleteLink(deps.file);
    return;
  }
  throw new LinkError(`The relay couldn't unlink this computer (${res.status}). Try again later.`);
}
