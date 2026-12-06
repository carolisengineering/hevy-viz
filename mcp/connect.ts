// `npm run connect`: links this computer to the relay (once), then keeps a connection open
// so a hosted chatbot can reach the MCP server here. `npm run connect -- --unlink` unlinks it.
// stdout gets status lines only; errors go to stderr. Exit codes are a contract for service
// managers: 0 Ctrl+C or --unlink, 30 unlinked, 31 replaced, 32 outdated, 1 anything else.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handleMcpRequest } from "./http.ts";
import { buildHello, CONNECT_EXIT, runConnection } from "./relay-connection.ts";
import { deleteLink, linkComputer, readLink, relayUrl, saveLink, unlinkComputer } from "./relay-link.ts";
import { makeServerFactory, resolveDataFile, resolveTimeZone } from "./server.ts";

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/** Exits once what's already written to stdout has reached a pipe. */
const exitAfterFlush = (code: number): void => {
  process.stdout.write("", () => process.exit(code));
};

async function main(): Promise<number> {
  // Ctrl+C (or SIGTERM) at any point exits 0: it stops a running connection with close 1000;
  // before there is one (starting up, unlinking, linking), it exits at once. Nothing is
  // half-written: the token file is saved with one atomic rename.
  let stop: (() => void) | null = null;
  const onSignal = () => {
    if (stop) stop();
    else exitAfterFlush(0);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  let timeZone: string;
  try {
    timeZone = resolveTimeZone(process.env);
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
  const newServer = makeServerFactory(resolveDataFile(process.env), timeZone);
  const hello = await buildHello(newServer);

  if (process.argv.slice(2).includes("--unlink")) {
    const saved = readLink();
    if (!saved) {
      print("This computer isn't linked.");
      return 0;
    }
    await unlinkComputer(saved, {});
    print("This computer is unlinked.");
    return 0;
  }

  for (;;) {
    let link = readLink();
    const relay = relayUrl(process.env, link);
    if (!link || link.relay !== relay) {
      link = await linkComputer(relay, { print });
      saveLink(link);
    }
    const run = runConnection(link, { handle: (request) => handleMcpRequest(newServer, request), hello, print });
    stop = run.stop;
    const end = await run.done;
    stop = null;
    if (end.kind === "exit") return end.code;
    print("This computer's link is no longer valid.");
    if (!process.stdin.isTTY) return CONNECT_EXIT.unlinked;
    deleteLink();
  }
}

async function runMain(): Promise<void> {
  let code: number;
  try {
    code = await main();
  } catch (e) {
    // A LinkError, or anything else: its message, which never holds the token.
    console.error(e instanceof Error ? e.message : String(e));
    code = 1;
  }
  // A sync still running is abandoned.
  exitAfterFlush(code);
}

// Started directly (npm run connect), not imported by a test.
const realPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return "";
  }
};
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) await runMain();
