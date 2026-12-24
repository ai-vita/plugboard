// Owner: #24 (the gateway). `POST /mcp`: one MCP server over every connector the token's user can
// use (gateway.md). Stateless: each request resolves the token and the runtime again.

import {
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
} from "@modelcontextprotocol/server";
import {
  type GatewayContext,
  gatewayUnauthorized,
  resolveGatewayContext,
} from "../gateway-context.ts";
import { gatewayTools } from "../gateway-tools.ts";
import { BODY_LIMITS, readBody } from "../handler.ts";
import type { Module, ModuleDeps } from "../module.ts";

/** Version the gateway reports as its MCP server implementation. */
const SERVER_VERSION = "1.0.0";

/** The SDK sends a handler's error message to the client, so a fault of ours must not be one. */
async function orInternalError<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    console.error("[plugboard] a gateway request failed:", error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, "Internal error");
  }
}

/** A new MCP server for one request. */
function createServer(deps: ModuleDeps, ctx: GatewayContext): Server {
  const tools = gatewayTools(deps, ctx);
  const server = new Server(
    { name: deps.config.appName, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler("tools/list", () => orInternalError(tools.list()));
  server.setRequestHandler("tools/call", ({ params }, { mcpReq }) =>
    orInternalError(tools.call(params, mcpReq.signal)),
  );
  return server;
}

export const gatewayModule: Module = {
  routes: [
    {
      method: "POST",
      path: "/mcp",
      auth: "token",
      async handle({ req, deps }) {
        const ctx = await resolveGatewayContext(req, deps);
        if (!ctx) return gatewayUnauthorized();
        // Read here for the body limit (security.md §3); the SDK gets a request it can still read.
        const body = await readBody(req, BODY_LIMITS.json);
        const { url, method, headers, signal } = req;
        const request = new Request(url, {
          method,
          headers,
          signal,
          body: body as Uint8Array<ArrayBuffer>,
        });
        return createMcpHandler(() => createServer(deps, ctx)).fetch(request);
      },
    },
  ],
};
