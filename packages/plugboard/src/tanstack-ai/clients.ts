// The MCP clients of the harness plugin (runtime.md §2): one `@tanstack/ai-mcp` client per
// connection, shared by the turns of this process.

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMCPClient, MCPConnectionError, type McpServerTool } from "@tanstack/ai-mcp";
import { type CacheableClient, ClientCache } from "../core/client-cache.ts";
import type { Caps } from "../core/config.ts";
import { PlugboardError } from "../core/errors.ts";
import { toolCallFailure } from "../core/tool-call.ts";
import type { RuntimeConnection, ToolDef } from "../core/types.ts";
import { toToolDef } from "../core/upstream.ts";

/**
 * Longest a turn, or a call that has to reconnect, waits for one connector to connect and list its
 * tools; the SDK alone would wait a minute per request. A mutable object so tests can shorten it.
 */
export const listing = { timeoutMs: 15_000 };

export interface Listing {
  /** Every tool, as the server listed it: what the tool cache stores. */
  defs: ToolDef[];
  /** The tools that ai-mcp can call, by the server's name. */
  tools: Map<string, { def: ToolDef; tool: McpServerTool }>;
}

interface ListingClient extends CacheableClient {
  list(): Promise<Listing>;
  /** Removes the credentials this client sends from an error text. */
  redact(text: string): string;
}

async function connectClient(
  appName: string,
  transport: StreamableHTTPClientTransport,
  redact: (text: string) => string,
): Promise<ListingClient> {
  // ai-mcp's tools do not carry the definition as the server listed it: the title, description and
  // schema are filled in, and a tool that it cannot call is missing. The filter is the one hook
  // that sees every definition. It is not the policy, which belongs to one turn; it only leaves out
  // a name that is listed twice, for which ai-mcp would refuse the whole list.
  let defs = new Map<string, ToolDef>();
  const mcp = await createMCPClient({
    transport,
    name: appName,
    toolFilter: (tool) => {
      if (defs.has(tool.name)) return false;
      defs.set(tool.name, toToolDef(tool));
      return true;
    },
    onClose: () => client.onclose?.(),
  });

  async function read(): Promise<Listing> {
    defs = new Map();
    // Its own limit, not a turn's: later turns must not wait for a listing that hangs.
    const tools = await mcp.tools({ signal: AbortSignal.timeout(listing.timeoutMs) });
    return {
      defs: [...defs.values()],
      tools: new Map(
        tools.map((tool) => {
          const { serverToolName } = tool.metadata.mcp;
          return [serverToolName, { def: defs.get(serverToolName) as ToolDef, tool }];
        }),
      ),
    };
  }

  // One listing at a time, shared by the turns that want one, so `defs` is always of one listing.
  let current: Promise<Listing> | undefined;
  const client: ListingClient = {
    list() {
      current ??= read().finally(() => {
        current = undefined;
      });
      return current;
    },
    redact,
    async close() {
      await mcp.close();
      client.onclose?.();
    },
  };
  return client;
}

/**
 * Per `caps`, not per plugin: the harness builds its plugins again for every session. Connection
 * ids and credential versions belong to one instance's database.
 */
const caches = new WeakMap<Caps, ClientCache<ListingClient>>();

/**
 * One ready connection during one turn: lists its tools, and finds one again for a call. What it
 * throws is mapped and redacted already. It takes no abort signal, because its requests may serve
 * other turns too; a caller that stops waiting leaves them running.
 */
export class LiveConnection {
  private client: ListingClient | undefined;
  private listed: Listing | undefined;

  constructor(
    private readonly caps: Caps,
    private readonly conn: RuntimeConnection,
  ) {}

  /** Lists the tools live. */
  async list(): Promise<Listing> {
    let client = await this.open();
    let listed: Listing;
    try {
      listed = await client.list();
    } catch (error) {
      // Servers end sessions between two turns. The cache no longer hands out such a client, and a
      // listing is safe to repeat, so the turn does not lose the connector for it.
      const next = await this.open();
      if (next === client) throw toolCallFailure(error, client.redact).error;
      client = next;
      listed = await client.list().catch((again: unknown) => {
        throw toolCallFailure(again, next.redact).error;
      });
    }
    this.client = client;
    this.listed = listed;
    return listed;
  }

  /**
   * The tool to call. ai-mcp binds a tool to the client that listed it, so when that client is
   * gone (closed after its idle time, or its session ended) the tools are listed again.
   */
  async tool(serverToolName: string): Promise<McpServerTool> {
    const isCurrent = (await this.open()) === this.client;
    const listed = isCurrent && this.listed ? this.listed : await this.list();
    const live = listed.tools.get(serverToolName);
    if (live) return live.tool;
    throw new PlugboardError("upstream_error", "The MCP server failed", {
      message: `The server no longer has the tool ${serverToolName}`,
    });
  }

  /** For the error of a call. */
  redact(text: string): string {
    return this.client ? this.client.redact(text) : text;
  }

  private open(): Promise<ListingClient> {
    const { caps, conn } = this;
    const { transport } = conn;
    if (!transport) throw new TypeError("Only a ready connection has a client");
    let cache = caches.get(caps);
    if (!cache) {
      cache = new ClientCache<ListingClient>();
      caches.set(caps, cache);
    }
    return cache.get(`${conn.connectionId}:${conn.credentialsVersion}`, async (track) => {
      const { url, authProvider, redact } = transport;
      const fetch = track(transport.fetch);
      const http = new StreamableHTTPClientTransport(new URL(url), {
        fetch: authProvider ? authProvider.wrapFetch(fetch) : fetch,
        ...(authProvider && { authProvider }),
      });
      try {
        return await connectClient(caps.config.appName, http, redact);
      } catch (error) {
        // ai-mcp's own message only says that connecting failed; the reason is the cause.
        const reason = error instanceof MCPConnectionError ? error.cause : error;
        throw toolCallFailure(reason ?? error, redact).error;
      }
    });
  }
}
