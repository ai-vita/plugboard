// Owner: #32 (connections). The live listing behind `GET /connectors/:id/tools?refresh=1`
// (connections.md §2), and the bounded listing the gateway shares with it (gateway.md §3).

import { PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import { authRequiredError, reasonFor } from "./runtime.ts";
import type {
  ConnectionScope,
  Connector,
  Context,
  McpClient,
  RuntimeConnection,
  ToolDef,
} from "./types.ts";
import { listToolDefs, toUpstreamError } from "./upstream.ts";

/**
 * Longest a `refresh=1` waits for the server to connect and list its tools; the SDK alone would
 * wait a minute per request. A mutable object so tests can shorten it.
 */
export const toolListing = { timeoutMs: 15_000 };

/** The connection a run of the caller would use (connections.md §1), or why there is none. */
async function resolveForCaller(
  deps: ModuleDeps,
  ctx: Context,
  connector: Connector,
): Promise<RuntimeConnection> {
  if (!connector.enabled) {
    throw new PlugboardError("validation", "The connector is turned off", {
      issues: [
        { path: ["query", "refresh"], code: "connector_disabled", message: "Turn it on first" },
      ],
    });
  }
  const { connections } = await deps.runtime.runtime({ orgId: ctx.orgId, userId: ctx.userId });
  const conn = connections.find((c) => c.connector.id === connector.id);
  if (conn) return conn;
  // Without cached tools, a connector that nobody connected contributes nothing to a runtime.
  const personal = deps.config.connectionModes.personal && connector.sharing !== "shared";
  const scope: ConnectionScope = personal ? "personal" : "shared";
  const row = await deps.store.connections.find(
    ctx.orgId,
    connector.id,
    personal ? ctx.userId : null,
  );
  throw authRequiredError(deps.config, { connector, scope }, reasonFor(row), row?.id);
}

/** Lists the server's tools through a ready connection. */
async function listLive(
  deps: Pick<ModuleDeps, "runtime">,
  conn: RuntimeConnection,
  signal: AbortSignal,
): Promise<ToolDef[]> {
  const list = async (client: McpClient) => {
    try {
      return await listToolDefs(client, signal);
    } catch (error) {
      throw toUpstreamError(error, conn.transport?.redact);
    }
  };
  const client = await deps.runtime.connect(conn);
  try {
    return await list(client);
  } catch (error) {
    // The server may have ended the session of a client that earlier runs used; the next one is
    // new then (runtime.md §1), and a listing is safe to repeat.
    const next = await deps.runtime.connect(conn);
    if (next === client) throw error;
    return list(next);
  }
}

/**
 * A ready connection's tools as its server lists them now, or `upstream_error` when connecting and
 * listing together take longer than `timeoutMs`. Does not write the tool cache.
 */
export async function listInTime(
  deps: Pick<ModuleDeps, "runtime">,
  conn: RuntimeConnection,
  timeoutMs: number,
): Promise<ToolDef[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  // Raced, because a connect takes no signal: other runs may be waiting for the same client.
  const late = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => {
      reject(
        new PlugboardError("upstream_error", "The MCP server failed", {
          message: `The server did not list its tools within ${timeoutMs / 1000} s`,
        }),
      );
    });
  });
  return Promise.race([late, listLive(deps, conn, signal)]);
}

/**
 * The connector's tools as its server lists them now, through the connection a run of the caller
 * would use. Takes no longer than `toolListing.timeoutMs`, and does not write the tool cache.
 */
export async function listThroughCaller(
  deps: ModuleDeps,
  ctx: Context,
  connector: Connector,
): Promise<ToolDef[]> {
  const conn = await resolveForCaller(deps, ctx, connector);
  return listInTime(deps, conn, toolListing.timeoutMs);
}
