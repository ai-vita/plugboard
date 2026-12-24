// Owner: #24 (the gateway). The tools of the gateway for one token's user (gateway.md §3–§5): which
// ones a client sees, and what a call does. `modules/gateway.ts` serves them over MCP.

import type { Tool } from "@modelcontextprotocol/client";
import type { CallToolRequestParams, CallToolResult } from "@modelcontextprotocol/server";
import { nearest } from "../vendor/executor/suggestions.ts";
import { isAuthRequired, ServerFault } from "./errors.ts";
import type { GatewayContext } from "./gateway-context.ts";
import { listInTime } from "./live-tools.ts";
import type { ModuleDeps } from "./module.ts";
import {
  reportToolCall,
  type ToolCallFailure,
  toolCallFailure,
  toolErrorText,
} from "./tool-call.ts";
import type { Runtime, RuntimeConnection, ToolCallEvent, ToolDef } from "./types.ts";

/**
 * Longest a gateway request waits for one connector to connect and list its tools (gateway.md §3).
 * A mutable object so tests can shorten it.
 */
export const gatewayListing = { timeoutMs: 10_000 };

/** Exposed names are at most this long (contracts.md §3), so a longer name is compared cut. */
const MAX_NAME = 64;
const MAX_SUGGESTIONS = 3;

/** A tool that gateway clients may see and call. */
interface Offered {
  conn: RuntimeConnection;
  def: ToolDef;
  name: string;
  ask: boolean;
}

const byName = (a: ToolDef, b: ToolDef) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The tools of `defs` that the connector's policy offers here (gateway.md §4), named and in a
 * stable order. The one place that decides it, for listing, calling and suggesting names.
 */
function offered(conn: RuntimeConnection, defs: readonly ToolDef[]): Offered[] {
  const seen = new Set<string>();
  return [...defs].sort(byName).flatMap((def) => {
    if (seen.has(def.name)) return []; // listed twice
    seen.add(def.name);
    // The tier first: asking for the name of a live-only tool reserves it (runtime.md §1).
    const tier = conn.tier(def);
    if (tier === "block" || (tier === "ask" && conn.policy.gatewayAsk === "hide")) return [];
    const name = conn.exposedName(def.name);
    return name === undefined ? [] : [{ conn, def, name, ask: tier === "ask" }];
  });
}

/** What the client sees in `tools/list`. */
function toTool({ conn, def, name, ask }: Offered): Tool {
  const { description, annotations } = def;
  return {
    ...def,
    name,
    description: `[${conn.connector.title}] ${description ?? ""}`.trimEnd(),
    // The gateway cannot pause for approval, so the client has to ask. `destructiveHint` counts
    // only for a tool that is not read-only, whatever its server says (gateway.md §4).
    ...(ask && { annotations: { ...annotations, readOnlyHint: false, destructiveHint: true } }),
  } as Tool;
}

const toolError = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

function unknownTool(name: string, tools: readonly Offered[]): CallToolResult {
  // Cut, because comparing takes time in proportion to the length and the client picks the name.
  const shown = name.slice(0, MAX_NAME);
  const names = nearest(
    shown,
    tools.map((tool) => tool.name),
    MAX_SUGGESTIONS,
  );
  const hint = names.length > 0 ? ` Did you mean ${names.join(", ")}?` : "";
  return toolError(`Unknown tool ${JSON.stringify(shown)}.${hint}`);
}

/** `result` with every string value redacted: a server may repeat a rejected key in a tool's error. */
const redacted = (result: CallToolResult, redact: (text: string) => string): CallToolResult =>
  JSON.parse(JSON.stringify(result, (_key, v) => (typeof v === "string" ? redact(v) : v)));

/** The error text a tool reported in its result. */
const resultText = (result: CallToolResult) =>
  result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");

function logFailure(what: string, { error, event }: ToolCallFailure): void {
  if (error instanceof ServerFault) console.error(`[plugboard] ${what}:`, error.cause);
  else console.warn(`[plugboard] ${what}: ${event.code}: ${event.message}`);
}

/** `tools/list` and `tools/call` for the user of one token. */
export function gatewayTools(deps: ModuleDeps, { orgId, userId }: GatewayContext) {
  const resolve = () => deps.runtime.runtime({ orgId, userId });

  /** Lists a ready connection live and refreshes the connector's tool cache. */
  async function listLive(conn: RuntimeConnection): Promise<ToolDef[]> {
    // Tagged, because a store failure comes as it is and must not pass for the MCP server's.
    const defs = await ServerFault.tag(() => listInTime(deps, conn, gatewayListing.timeoutMs));
    await conn.noteTools(defs);
    return defs;
  }

  /** Every tool of a runtime: the live ones of a listed connection (by its id), else the cached. */
  const offeredBy = (runtime: Runtime, live?: ReadonlyMap<string | null, ToolDef[]>) =>
    runtime.connections.flatMap((conn) =>
      offered(conn, live?.get(conn.connectionId) ?? conn.cachedTools),
    );

  async function list(): Promise<{ tools: Tool[] }> {
    const runtime = await resolve();
    const live = new Map<string | null, ToolDef[]>();
    await Promise.all(
      runtime.connections.map(async (conn) => {
        if (conn.state !== "ready") return;
        try {
          live.set(conn.connectionId, await listLive(conn));
        } catch (thrown) {
          const failure = toolCallFailure(thrown);
          // The cached tools say that the user has to connect. Without any, the connector is gone.
          if (!isAuthRequired(failure.error) || conn.cachedTools.length === 0) {
            logFailure(`could not list the tools of connector ${conn.connector.id}`, failure);
          }
        }
      }),
    );
    // Named by a runtime that knows the refreshed cache, as the next call's will: two tools whose
    // names clash get their hashed names now, not after the client has listed.
    const named = live.size > 0 ? await resolve() : runtime;
    return { tools: offeredBy(named, live).map(toTool) };
  }

  /** What the client reads about a failure of `conn`, and what `onToolCall` hears about it. */
  function failureOf(conn: RuntimeConnection, thrown: unknown) {
    const redact = conn.transport?.redact;
    const failure = toolCallFailure(thrown, redact);
    const { error, event } = failure;
    if (isAuthRequired(error)) {
      const url = connectUrl(error.details.connectUrl);
      const text = `Connect your ${conn.connector.title} account to use this tool`;
      return { event, result: toolError(url ? `${text}: ${url}` : text) };
    }
    if (error instanceof ServerFault) {
      logFailure(`a call to connector ${conn.connector.id} failed`, failure);
    }
    return { event, result: toolError(toolErrorText(thrown, failure, redact)) };
  }

  /**
   * The tool with an exposed name, or the error to answer. Members' own connections of one
   * connector can list different tools while they share its cache, so a name that the cache lacks
   * is looked for once more in what the user's own connection lists now.
   */
  async function find(name: string): Promise<Offered | CallToolResult> {
    const runtime = await resolve();
    const tools = offeredBy(runtime);
    const tool = tools.find((t) => t.name === name);
    if (tool) return tool;
    // Known, but not offered here: an unknown tool, and no reason to ask the server.
    if (runtime.lookup(name)) return unknownTool(name, tools);
    // Slugs have no "_", so at most one connector can own the name.
    const conn = runtime.connections.find(
      (c) => c.state === "ready" && name.startsWith(`${c.connector.slug}_`),
    );
    if (!conn) return unknownTool(name, tools);
    let defs: ToolDef[];
    try {
      defs = await listLive(conn);
    } catch (thrown) {
      return failureOf(conn, thrown).result;
    }
    const now = offeredBy(await resolve(), new Map([[conn.connectionId, defs]]));
    return now.find((t) => t.name === name) ?? unknownTool(name, now);
  }

  async function call(params: CallToolRequestParams, signal: AbortSignal): Promise<CallToolResult> {
    const found = await find(params.name);
    if (!("def" in found)) return found;
    const { conn, def, name } = found as Offered;
    const input = params.arguments ?? {};
    const startedAt = performance.now();
    const report = (outcome: Pick<ToolCallEvent, "ok" | "error">) =>
      reportToolCall(deps.config, {
        orgId,
        userId,
        connectorId: conn.connector.id,
        connectionId: conn.connectionId,
        tool: def.name,
        exposedName: name,
        via: "gateway",
        input,
        ...outcome,
        durationMs: Math.round(performance.now() - startedAt),
      });

    let result: CallToolResult;
    try {
      const client = await ServerFault.tag(() => deps.runtime.connect(conn));
      // With the cached definition, which has no output schema, the SDK does not check the result
      // against a schema that this shared client may have listed: the caller gets it as it is.
      const options = { signal, toolDefinition: def as Tool };
      result = await client.callTool({ name: def.name, arguments: input }, options);
      // Inside the try: a result nested too deeply to walk is a failed call like any other.
      if (result.isError && conn.transport) result = redacted(result, conn.transport.redact);
    } catch (thrown) {
      const failure = failureOf(conn, thrown);
      await report({ ok: false, error: failure.event });
      return failure.result;
    }
    if (result.isError) {
      // The tool's own error: the client gets all of it, and the host hears of a failed call.
      const { event } = toolCallFailure(new Error(resultText(result)));
      await report({ ok: false, error: event });
    } else {
      await report({ ok: true });
    }
    return result;
  }

  /** A host may give a path; a client outside the host's pages needs the whole address. */
  const connectUrl = (url: string | undefined) =>
    url && URL.canParse(url, deps.config.baseURL) ? new URL(url, deps.config.baseURL).href : url;

  return { list, call };
}
