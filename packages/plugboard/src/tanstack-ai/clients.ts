// The MCP clients of the harness plugin (runtime.md §2): one `@tanstack/ai-mcp` client per
// connection, shared by the turns of this process.

import {
  InsufficientScopeError,
  type PriorDiscovery,
  SdkError,
  SdkErrorCode,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { createMCPClient, MCPConnectionError, type McpServerTool } from "@tanstack/ai-mcp";
import { type CacheableClient, ClientCache, type Track } from "../core/client-cache.ts";
import type { Caps } from "../core/config.ts";
import { PlugboardError } from "../core/errors.ts";
import { toolCallFailure } from "../core/tool-call.ts";
import type { RuntimeConnection, ToolDef } from "../core/types.ts";
import { toToolDef } from "../core/upstream.ts";

/** Limits of connecting and listing. A mutable object so tests can shorten them. */
export const listing = {
  /**
   * Longest a turn, or a call that has to reconnect, waits for one connector to connect and list
   * its tools; the SDK alone would wait a minute per request.
   */
  timeoutMs: 15_000,
  /**
   * Longest wait for the answer to ai-mcp's protocol probe. The 2025 handshake after it must fit in
   * `timeoutMs` too, or fail there: the checked fetch gives up connecting to a host after 10 s.
   */
  probeTimeoutMs: 4_000,
};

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
  prior: PriorDiscovery | undefined,
): Promise<ListingClient> {
  // ai-mcp's tools do not carry the definition as the server listed it: the title, description and
  // schema are filled in, and a tool that it cannot call is missing. The filter is the one hook
  // that sees every definition. It is not the policy, which belongs to one turn; it only leaves out
  // a name that is listed twice, for which ai-mcp would refuse the whole list.
  let defs = new Map<string, ToolDef>();
  const mcp = await createMCPClient({
    transport,
    name: appName,
    clientOptions: { versionNegotiation: { probe: { timeoutMs: listing.probeTimeoutMs } } },
    ...(prior && { prior }),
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
 * Whether connecting failed at ai-mcp's protocol probe (`server/discover`, spec 2026-07-28) in a
 * way that a server of 2025 can cause: it answered, but not as a server does that knows the probe
 * or wants a sign-in, or it never answered. `answered` tells an answer that the SDK cannot use
 * from a request that failed, which it reports with the same code.
 */
function failedProbe(reason: unknown, answered: boolean): boolean {
  // A 403 that asks for a scope: a server can want one for each method it does not know.
  if (reason instanceof InsufficientScopeError) return true;
  if (!(reason instanceof SdkError)) return false;
  switch (reason.code) {
    case SdkErrorCode.ClientHttpForbidden:
    case SdkErrorCode.EraNegotiationFailed:
      return answered;
    case SdkErrorCode.RequestTimeout:
      // The handshake after the probe has the SDK's own, longer limit.
      return (reason.data as { timeout?: number } | undefined)?.timeout === listing.probeTimeoutMs;
    default:
      return false;
  }
}

/**
 * Connects to a ready connection. A server that fails the protocol probe gets the 2025 handshake,
 * which `caps.connect` always uses, on a transport of its own. Nothing remembers that beyond the
 * client: after the server is upgraded, a remembered verdict would go unnoticed.
 */
async function openClient(
  appName: string,
  { url, fetch, authProvider, redact }: NonNullable<RuntimeConnection["transport"]>,
  track: Track,
): Promise<ListingClient> {
  let answered = false;
  const tracked = track(async (input, init: RequestInit | undefined) => {
    answered = false; // the SDK repeats the probe after an OAuth refresh
    const response = await fetch(input, init);
    answered = true;
    return response;
  });
  const connect = async (prior?: PriorDiscovery) => {
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      fetch: authProvider ? authProvider.wrapFetch(tracked) : tracked,
      ...(authProvider && { authProvider }),
    });
    try {
      return await connectClient(appName, transport, redact, prior);
    } catch (error) {
      // ai-mcp's own message only says that connecting failed; the reason is the cause.
      throw error instanceof MCPConnectionError ? (error.cause ?? error) : error;
    }
  };
  try {
    return await connect().catch((reason: unknown) => {
      if (failedProbe(reason, answered)) return connect({ kind: "legacy" });
      throw reason;
    });
  } catch (reason) {
    throw toolCallFailure(reason, redact).error;
  }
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
    return cache.get(`${conn.connectionId}:${conn.credentialsVersion}`, (track) =>
      openClient(caps.config.appName, transport, track),
    );
  }
}
