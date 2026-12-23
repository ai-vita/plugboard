// A fixture MCP server (testing.md §2) on the MCP SDK v2 server over Streamable HTTP.

import {
  type AuthInfo,
  type CallToolResult,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  McpServer,
  requireBearerAuth,
  type StandardSchemaWithJSON,
  type ToolAnnotations,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { type AuthServer, type AuthServerOptions, startAuthServer } from "./auth-server.ts";
import { json, listen } from "./http.ts";

export interface FixtureTool {
  name: string;
  title?: string;
  description?: string;
  /** A zod object (or any Standard Schema with JSON Schema). Without one, the tool takes no input. */
  inputSchema?: StandardSchemaWithJSON;
  annotations?: ToolAnnotations;
  /** Defaults to answering the arguments back as JSON text. */
  handler?: (args: Record<string, unknown>) => CallToolResult | Promise<CallToolResult>;
}

export interface McpServerOptions {
  /**
   * - `none`: anyone may call.
   * - `headers`: every request must carry `headerName: expectedHeader`; otherwise 401 without a
   *   Bearer challenge, so clients detect API-key auth only through the connector's declared headers.
   * - `oauth`: Bearer tokens from `authServer`, with RFC 9728 metadata and a `WWW-Authenticate`
   *   challenge on 401.
   */
  auth: "none" | "headers" | "oauth";
  /**
   * Replaces `defaultTools`. Spread `defaultTools` to add to them. The array is read on every
   * request, so a test can push to or splice it to change a running server's tools.
   */
  tools?: FixtureTool[];
  /** Header checked in `headers` mode. Default `X-API-Key`. */
  headerName?: string;
  /** Exact value required in `headers` mode. Default `test-api-key`. */
  expectedHeader?: string;
  /**
   * Authorization server for `oauth` mode: a running one, or options for one this server starts
   * and closes with itself. Default: a new one with default options.
   */
  authServer?: AuthServer | AuthServerOptions;
}

export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface McpFixture {
  /** Origin of the server. */
  url: string;
  /** The MCP endpoint, `${url}/mcp`. Also the OAuth resource identifier. */
  mcpUrl: string;
  /** The authorization server in `oauth` mode. */
  authServer: AuthServer | undefined;
  /** Every tool call the server answered, in order. */
  toolCalls: ToolCall[];
  close(): Promise<void>;
}

const echoResult = (args: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(args) }],
});

/**
 * The tools a fixture server offers by default: read-only and other tools, one whose name has a
 * character outside `[A-Za-z0-9_-]` (a dot, which the MCP spec allows), and `echo`.
 */
export const defaultTools: readonly FixtureTool[] = [
  {
    name: "echo",
    description: "Answers its input back.",
    inputSchema: z.object({ text: z.string() }),
    annotations: { readOnlyHint: true },
    handler: (args) => ({
      content: [{ type: "text", text: String(args.text) }],
      structuredContent: args,
    }),
  },
  {
    name: "list_items",
    description: "Lists items. Read-only.",
    annotations: { readOnlyHint: true },
    handler: () => echoResult({ items: ["a", "b"] }),
  },
  {
    name: "create_item",
    description: "Creates an item. Has no annotations.",
    inputSchema: z.object({ title: z.string() }),
  },
  {
    name: "delete_item",
    description: "Deletes an item.",
    inputSchema: z.object({ id: z.string() }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "notes.search",
    description: "Searches notes. Its name has a dot.",
    inputSchema: z.object({ query: z.string() }),
    annotations: { readOnlyHint: true },
  },
];

export async function startMcpServer(options: McpServerOptions): Promise<McpFixture> {
  const tools = options.tools ?? defaultTools;
  const toolCalls: ToolCall[] = [];
  const headerName = options.headerName ?? "X-API-Key";
  const expectedHeader = options.expectedHeader ?? "test-api-key";

  let authServer: AuthServer | undefined;
  let ownsAuthServer = false;
  if (options.auth === "oauth") {
    if (options.authServer && "issuer" in options.authServer) {
      authServer = options.authServer;
    } else {
      authServer = await startAuthServer(options.authServer ?? {});
      ownsAuthServer = true;
    }
  }

  const factory = () => {
    const server = new McpServer({ name: "plugboard-fixture", version: "1.0.0" });
    for (const tool of tools) {
      server.registerTool(
        tool.name,
        {
          ...(tool.title !== undefined && { title: tool.title }),
          ...(tool.description !== undefined && { description: tool.description }),
          ...(tool.inputSchema !== undefined && { inputSchema: tool.inputSchema }),
          ...(tool.annotations !== undefined && { annotations: tool.annotations }),
        },
        async (...cbArgs: unknown[]) => {
          // With an input schema the SDK passes (args, ctx); without one, only (ctx).
          const args = (tool.inputSchema ? cbArgs[0] : {}) as Record<string, unknown>;
          toolCalls.push({ name: tool.name, arguments: args });
          return tool.handler ? tool.handler(args) : echoResult(args);
        },
      );
    }
    return server;
  };
  const mcp = createMcpHandler(factory);

  // Filled once the port is known; the handler only runs after listen() resolves.
  let mcpUrl = new URL("http://127.0.0.1/mcp");
  let gate: ((request: Request) => Promise<AuthInfo | Response>) | undefined;

  const listening = await listen(async (request) => {
    const url = new URL(request.url);
    if (
      authServer &&
      url.pathname === new URL(getOAuthProtectedResourceMetadataUrl(mcpUrl)).pathname
    ) {
      return json({
        resource: mcpUrl.href,
        authorization_servers: [authServer.issuer],
        bearer_methods_supported: ["header"],
      });
    }
    if (url.pathname !== mcpUrl.pathname) return json({ error: "not_found" }, 404);

    if (options.auth === "headers" && request.headers.get(headerName) !== expectedHeader) {
      return json({ error: "unauthorized", message: `Missing or wrong ${headerName}` }, 401);
    }
    if (gate) {
      const authInfo = await gate(request);
      if (authInfo instanceof Response) return authInfo;
      return mcp.fetch(request, { authInfo });
    }
    return mcp.fetch(request);
  });

  mcpUrl = new URL("/mcp", listening.url);
  if (authServer) {
    gate = requireBearerAuth({
      verifier: authServer.verifier,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
      expectedResource: mcpUrl,
    });
  }

  return {
    url: listening.url,
    mcpUrl: mcpUrl.href,
    authServer,
    toolCalls,
    async close() {
      await mcp.close();
      await listening.close();
      if (ownsAuthServer) await authServer?.close();
    },
  };
}
