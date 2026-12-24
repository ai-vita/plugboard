// The tools of one turn (runtime.md §2): names, tiers and approval from that turn's runtime, and
// what happens around each call.

import type { AnyServerTool } from "@tanstack/ai";
import { AuthRequiredError, type PluginSetupContext } from "@tanstack/ai-harness";
import { isMCPInputRequiredError } from "@tanstack/ai-mcp";
import type { Caps } from "../core/config.ts";
import { isAuthRequired, isPlugboardError, PlugboardError, ServerFault } from "../core/errors.ts";
import { reportToolCall, type ToolCallFailure, toolCallFailure } from "../core/tool-call.ts";
import type { Runtime, RuntimeConnection, ToolCallEvent, ToolDef } from "../core/types.ts";
import { LiveConnection, listing } from "./clients.ts";

/** One turn: the runtime it resolved, and the harness it runs in. */
export interface Turn {
  caps: Caps;
  runtime: Runtime;
  signal: AbortSignal;
  session: Pick<PluginSetupContext["session"], "authRequired">;
  logger: PluginSetupContext["logger"];
}

/** A tool before the turn names it. */
interface Offer {
  def: ToolDef;
  tool: Omit<AnyServerTool, "name" | "needsApproval" | "execute">;
  execute(args: unknown, context: unknown): unknown;
  /** Removes the connection's credentials from an error text. */
  redact(text: string): string;
}

const byName = (a: Offer, b: Offer) =>
  a.def.name < b.def.name ? -1 : a.def.name > b.def.name ? 1 : 0;

/** Every tool the turn's user may use, in a stable order. */
export async function turnTools(turn: Turn): Promise<AnyServerTool[]> {
  const { connections } = turn.runtime;
  const offers = await Promise.all(connections.map((conn) => offersOf(turn, conn)));
  // Named after every listing is in and in the runtime's order, because naming a live-only tool
  // reserves its name. Sorted like the tool cache, so a prompt does not change with the order a
  // server lists in, or when stubs stand in for the live tools.
  return connections.flatMap((conn, i) =>
    (offers[i] as Offer[]).sort(byName).flatMap((offer) => {
      const tier = conn.tier(offer.def);
      if (tier === "block") return [];
      const name = conn.exposedName(offer.def.name);
      if (name === undefined) return [];
      return [
        {
          ...offer.tool,
          name,
          ...(tier === "ask" && { needsApproval: true }),
          execute: observed(turn, conn, name, offer),
        },
      ];
    }),
  );
}

/** The live tools of a connection, or its cached ones as stubs that fail with the reason. */
async function offersOf(turn: Turn, conn: RuntimeConnection): Promise<Offer[]> {
  if (conn.authRequired) {
    return stubs(
      conn,
      new PlugboardError("auth_required", "The connection is not connected", conn.authRequired),
    );
  }
  const live = new LiveConnection(turn.caps, conn);
  try {
    const { defs, tools } = await inTime(live.list(), turn.signal);
    await conn.noteTools(defs);
    return [...tools.values()].map(({ def, tool }) => ({
      def,
      tool,
      execute: async (args, context) => {
        const { abortSignal } = (context ?? {}) as { abortSignal?: AbortSignal };
        const current: AnyServerTool = await inTime(live.tool(def.name), abortSignal);
        return current.execute?.(args, context);
      },
      redact: (text) => live.redact(text),
    }));
  } catch (thrown) {
    turn.signal.throwIfAborted();
    const failure = toolCallFailure(thrown);
    // The stubs say that the user has to connect. Without any, the connector would just be gone.
    if (!isAuthRequired(failure.error) || conn.cachedTools.length === 0) {
      logFailure(turn, `could not list the tools of connector ${conn.connector.id}`, failure);
    }
    return stubs(conn, failure.error);
  }
}

/** `work`, but no longer than `listing.timeoutMs` and only until `signal` aborts. */
function inTime<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  const timeout = AbortSignal.timeout(listing.timeoutMs);
  const ended = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      if (ended.aborted) reject(ended.reason);
      ended.addEventListener("abort", () => reject(ended.reason), { once: true });
    }),
  ]);
}

/** Tools from the cache, shaped as ai-mcp shapes live ones. Every call throws `error`. */
function stubs(conn: RuntimeConnection, error: Error): Offer[] {
  return conn.cachedTools.map((def) => ({
    def,
    tool: {
      __toolSide: "server",
      description: def.description ?? "",
      inputSchema: {
        ...def.inputSchema,
        type: def.inputSchema.type ?? "object",
        properties: def.inputSchema.properties ?? {},
      },
      metadata: {
        mcp: {
          serverToolName: def.name,
          title: def.title ?? def.annotations?.title ?? def.name,
          ...(def.annotations && { annotations: def.annotations }),
        },
      },
    },
    execute: () => {
      throw error;
    },
    redact: (text) => text, // `error` is redacted already
  }));
}

/** The tool's `execute`: runs the call, tells the host, and maps a failure for the model. */
function observed(turn: Turn, conn: RuntimeConnection, exposedName: string, offer: Offer) {
  const { caps, runtime } = turn;
  return async (args: unknown, context?: unknown): Promise<unknown> => {
    const startedAt = performance.now();
    const report = (outcome: Pick<ToolCallEvent, "ok" | "error">) =>
      reportToolCall(caps.config, {
        orgId: runtime.orgId,
        userId: runtime.userId,
        connectorId: conn.connector.id,
        connectionId: conn.connectionId,
        tool: offer.def.name,
        exposedName,
        via: "harness",
        input: args,
        ...outcome,
        durationMs: Math.round(performance.now() - startedAt),
      });

    let result: unknown;
    try {
      result = await offer.execute(args, context);
    } catch (thrown) {
      // Not a failure: the run pauses for the user's input and calls the tool again with it.
      if (isMCPInputRequiredError(thrown)) throw thrown;
      const failure = toolCallFailure(thrown, offer.redact);
      await report({ ok: false, error: failure.event });
      throw modelError(turn, exposedName, thrown, failure, offer.redact);
    }
    await report({ ok: true });
    return result;
  };
}

/** What the harness gets for a failed call; the model reads its message. */
function modelError(
  turn: Turn,
  exposedName: string,
  thrown: unknown,
  failure: ToolCallFailure,
  redact: (text: string) => string,
): Error {
  const { error, event } = failure;
  if (isAuthRequired(error)) {
    const { connectorSlug: connector, connectUrl: url } = error.details;
    turn.session.authRequired({ connector, ...(url !== undefined && { url }) });
    return new AuthRequiredError(connector, url);
  }
  if (error instanceof ServerFault) {
    logFailure(turn, `tool ${exposedName} failed`, failure);
    return error;
  }
  // The tool itself reported an error: the model gets all of its text. The text of a transport
  // failure can be a whole error page, so that one is the short form.
  const fromTool =
    isPlugboardError(error, "upstream_error") &&
    error !== thrown &&
    error.details.status === undefined;
  if (fromTool) return new Error(redact(thrown instanceof Error ? thrown.message : String(thrown)));
  const detail = event.message === error.message ? "" : `: ${event.message}`;
  return new Error(`${error.message}${detail}`);
}

function logFailure(turn: Turn, what: string, { error, event }: ToolCallFailure): void {
  if (error instanceof ServerFault) {
    turn.logger.error(`[plugboard] ${what}: ${event.message}`, { error: error.cause });
  } else {
    turn.logger.warn(`[plugboard] ${what}: ${event.code}: ${event.message}`);
  }
}
