// Owner: the OAuth connect issue (#6). `connectUpstream` is the one place that builds an MCP SDK
// `Client` for a connector (catalog.md §2): auth detection at connect, tool listing, the runtime
// and the gateway all go through it, so every request uses the checked fetch.

import {
  type AuthProvider,
  Client,
  type FetchLike,
  type OAuthClientProvider,
  SdkHttpError,
  StreamableHTTPClientTransport,
  type Tool,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { PlugboardError, ServerFault } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import type { Connector, McpClient, ToolDef } from "./types.ts";

/** Version Plugboard reports as its MCP client implementation. */
const CLIENT_VERSION = "1.0.0";

/** Longest piece of an upstream error message kept in `upstream_error` details. */
const MAX_MESSAGE = 300;

export interface UpstreamCredentials {
  /**
   * Header values (rendered API-key headers, or a bearer header) added only to requests whose
   * origin equals the connector URL's origin (security.md §1).
   */
  headers?: Record<string, string>;
  /** An auth provider, for example the runtime-mode one (auth.md §1.4). */
  authProvider?: OAuthClientProvider | AuthProvider;
}

export interface ConnectUpstreamOptions {
  /** Sees every response the transport receives, before the SDK reads it (auth detection). */
  onResponse?(response: Response): void;
  /** Aborts every request of this client, for callers that bound best-effort work. */
  signal?: AbortSignal;
}

/**
 * Connects an MCP SDK `Client` to the connector's URL through the checked fetch (purpose `mcp`)
 * and returns it connected. With no credentials this is auth detection (catalog.md §2): the
 * caller inspects a failure with `isUnauthorized`. The caller closes the client.
 */
export async function connectUpstream(
  deps: Pick<ModuleDeps, "config" | "fetch">,
  connector: Pick<Connector, "url">,
  credentials: UpstreamCredentials = {},
  options: ConnectUpstreamOptions = {},
): Promise<McpClient> {
  const url = new URL(connector.url);
  const fetch = createUpstreamFetch(deps, url, credentials, options);
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: hasWrapFetch(credentials.authProvider)
      ? credentials.authProvider.wrapFetch(fetch)
      : fetch,
    ...(credentials.authProvider && { authProvider: credentials.authProvider }),
  });
  const client = new Client({ name: deps.config.appName, version: CLIENT_VERSION });
  try {
    await client.connect(transport, options.signal ? { signal: options.signal } : undefined);
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
  return client;
}

/** An auth provider that wants to see each request's token, such as the runtime one. */
function hasWrapFetch(
  provider: UpstreamCredentials["authProvider"],
): provider is AuthProvider & { wrapFetch(fetch: FetchLike): FetchLike } {
  return typeof (provider as { wrapFetch?: unknown } | undefined)?.wrapFetch === "function";
}

/** The connector's MCP endpoint itself: same origin and path, whatever the query. */
function isEndpoint(target: URL, connectorUrl: URL): boolean {
  return target.origin === connectorUrl.origin && target.pathname === connectorUrl.pathname;
}

/**
 * The transport's fetch: the checked fetch, with purpose `mcp` for the connector's endpoint and
 * `discovery` for everything else the SDK fetches through it (OAuth discovery, registration and
 * token requests when an auth provider is set, security.md §1). Credential headers go only to
 * the connector URL's origin.
 */
export function createUpstreamFetch(
  deps: Pick<ModuleDeps, "fetch">,
  connectorUrl: URL,
  credentials: UpstreamCredentials = {},
  options: ConnectUpstreamOptions = {},
): FetchLike {
  return async (input, init) => {
    const target = new URL(input);
    const headers = new Headers(init?.headers);
    if (credentials.headers && target.origin === connectorUrl.origin) {
      for (const [name, value] of Object.entries(credentials.headers)) headers.set(name, value);
    }
    const signals = [init?.signal, options.signal].filter((x): x is AbortSignal => !!x);
    const response = await deps.fetch(target, {
      ...init,
      headers,
      ...(signals.length > 0 && { signal: AbortSignal.any(signals) }),
      purpose: isEndpoint(target, connectorUrl) ? "mcp" : "discovery",
    });
    options.onResponse?.(response);
    return response;
  };
}

/**
 * Whether an upstream failure is a 401: without an auth provider the SDK v2 client raises
 * `SdkHttpError` with status 401, with one `UnauthorizedError` (catalog.md §2).
 */
export function isUnauthorized(error: unknown): boolean {
  return (
    (error instanceof SdkHttpError && error.status === 401) || error instanceof UnauthorizedError
  );
}

/** The HTTP status of an upstream failure, when the SDK reports one. */
export function upstreamStatus(error: unknown): number | undefined {
  if (error instanceof SdkHttpError) return error.status;
  if (error instanceof UnauthorizedError) return 401;
  return undefined;
}

/**
 * Maps an upstream failure to a `PlugboardError`: Plugboard's own errors (such as `blocked_url`
 * from the checked fetch) pass through, however deep the SDK or an adapter wrapped them, and
 * anything else becomes `upstream_error`. A `ServerFault` is not an upstream failure: its cause
 * is thrown. `redact` sees the whole message before it is cut to length, so a key across the cut
 * cannot leak in part.
 */
export function toUpstreamError(
  error: unknown,
  redact: (text: string) => string = (text) => text,
): PlugboardError {
  let status: number | undefined;
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof PlugboardError) return cause;
    if (cause instanceof ServerFault) throw cause.cause;
    status ??= upstreamStatus(cause);
  }
  const raw = redact(error instanceof Error ? error.message : String(error));
  const message = raw.length > MAX_MESSAGE ? `${raw.slice(0, MAX_MESSAGE)}…` : raw;
  return new PlugboardError("upstream_error", "The MCP server failed", {
    ...(status !== undefined && { status }),
    message,
  });
}

/** The fields of an MCP tool that Plugboard keeps (contracts.md §1). */
export function toToolDef(tool: Tool): ToolDef {
  return {
    name: tool.name,
    ...(tool.title !== undefined && { title: tool.title }),
    ...(tool.description !== undefined && { description: tool.description }),
    inputSchema: tool.inputSchema as Record<string, unknown>,
    ...(tool.annotations !== undefined && { annotations: { ...tool.annotations } }),
  };
}

/** Most pages read from one `tools/list`, so a server cannot keep a listing going forever. */
const MAX_TOOL_PAGES = 50;

/**
 * Lists every tool of a connected client, following `nextCursor`. Always asks the server: the SDK
 * keeps a list that came with a `ttlMs` and would answer from it, while a listing here is what
 * refreshes the tool cache (connections.md §2).
 */
export async function listToolDefs(client: McpClient, signal?: AbortSignal): Promise<ToolDef[]> {
  const tools: ToolDef[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const result = await client.listTools(cursor === undefined ? {} : { cursor }, {
      cacheMode: "refresh",
      ...(signal && { signal }),
    });
    tools.push(...result.tools.map(toToolDef));
    cursor = result.nextCursor;
    if (!cursor) return tools;
  }
  throw new PlugboardError("upstream_error", "The MCP server failed", {
    message: `tools/list returned more than ${MAX_TOOL_PAGES} pages`,
  });
}
