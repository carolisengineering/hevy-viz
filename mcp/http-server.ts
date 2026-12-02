// Serves the hevy-viz MCP server over local HTTP, for development: `npm run mcp:http`.
// Binds to 127.0.0.1 only and serves only /mcp. Diagnostics go to stderr.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { handleMcpRequest } from "./http.ts";
import { makeServerFactory, resolveDataFile, resolveTimeZone } from "./server.ts";

const DEFAULT_PORT = 3333;
const HOST = "127.0.0.1";

const toRequest = (req: IncomingMessage, url: string): Request => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(url, {
    method: req.method,
    headers,
    ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}),
  } as RequestInit);
};

export async function startHttpServer(
  newServer: () => McpServer,
  options: { port: number },
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((req, res: ServerResponse) => {
    void (async () => {
      const port = (server.address() as AddressInfo).port;
      // Only our own address as Host, so a web page can't reach us through DNS rebinding.
      if (req.headers.host !== `${HOST}:${port}` && req.headers.host !== `localhost:${port}`) {
        res.writeHead(403, { "content-type": "text/plain" }).end("Forbidden host.");
        return;
      }
      // Compare the path as text: a malformed target such as "//" must be a 404, not a parse error.
      if ((req.url ?? "/").split("?")[0] !== "/mcp") {
        res.writeHead(404, { "content-type": "text/plain" }).end("Not found.");
        return;
      }
      const response = await handleMcpRequest(newServer, toRequest(req, `http://${HOST}:${port}/mcp`));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    })().catch((e: unknown) => {
      console.error(`hevy-viz MCP over HTTP: response failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, HOST, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${HOST}:${port}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()));
        server.closeAllConnections();
      }),
  };
}

async function main(): Promise<void> {
  let timeZone: string;
  try {
    timeZone = resolveTimeZone(process.env);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  const port = process.env.HEVY_VIZ_HTTP_PORT ? Number(process.env.HEVY_VIZ_HTTP_PORT) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`HEVY_VIZ_HTTP_PORT must be a port number, not "${process.env.HEVY_VIZ_HTTP_PORT}".`);
    process.exit(1);
  }
  const { url } = await startHttpServer(makeServerFactory(resolveDataFile(process.env), timeZone), { port });
  console.error(`hevy-viz MCP over HTTP: ${url} (development only)`);
}

const runMain = async (): Promise<void> => {
  try {
    await main();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    console.error(
      code === "EADDRINUSE"
        ? "That port is already in use. Stop the other server or set HEVY_VIZ_HTTP_PORT to a free port."
        : e instanceof Error
          ? e.message
          : String(e),
    );
    process.exit(1);
  }
};

// Started directly (npm run mcp:http), not imported by a test.
const realPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return "";
  }
};
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) await runMain();
