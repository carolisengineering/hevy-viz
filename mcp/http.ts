// The MCP server over stateless Streamable HTTP, on web-standard Request and Response only
// (no Node HTTP types), so the same handler serves `npm run mcp:http` and `npm run connect`.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

const jsonRpcError = (status: number, code: number, message: string, headers?: Record<string, string>): Response =>
  new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/** Answers one MCP request with a new server and a new stateless transport; never throws. */
export async function handleMcpRequest(newServer: () => McpServer, request: Request): Promise<Response> {
  if (request.method !== "POST") return jsonRpcError(405, -32000, "Method not allowed.", { allow: "POST" });
  let server: McpServer | undefined;
  try {
    server = newServer();
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    // Read the body fully before closing, so closing can't cut it short.
    const body = await response.arrayBuffer();
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (e) {
    // The error only, never the request or response body.
    console.error(`hevy-viz MCP over HTTP: request failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
    return jsonRpcError(500, -32603, "Internal server error.");
  } finally {
    await server?.close().catch(() => {});
  }
}
