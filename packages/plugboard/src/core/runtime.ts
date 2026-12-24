// Owner: the runtime issue (#9). `caps.runtime` and `caps.connect` (runtime.md §1): which
// connection each connector uses in a run (connections.md §1), the names of its tools
// (contracts.md §3), and connected MCP clients for the ready ones.

import { ClientCache } from "./client-cache.ts";
import type { ResolvedConfig } from "./config.ts";
import { aad, decryptJson } from "./encrypted.ts";
import {
  type AuthRequiredDetails,
  isPlugboardError,
  PlugboardError,
  ServerFault,
} from "./errors.ts";
import { redactor, upstreamFailure } from "./headers.ts";
import type { ModuleDeps, RuntimeApi } from "./module.ts";
import { createRuntimeOAuth } from "./oauth/runtime-provider.ts";
import { updateToolCache } from "./tool-cache.ts";
import { exposedName, exposedNames } from "./tool-names.ts";
import { resolveTier } from "./tool-policy.ts";
import type {
  CheckedFetch,
  Connection,
  ConnectionScope,
  ConnectionSecrets,
  Connector,
  McpClient,
  RuntimeConnection,
} from "./types.ts";
import { connectUpstream, createUpstreamFetch } from "./upstream.ts";

/** Everything a module gets except the runtime itself, which this builds. */
export type RuntimeDeps = Omit<ModuleDeps, "runtime">;

type Reason = AuthRequiredDetails["reason"];

/** The connection one connector uses in a run, or why it has none that works. */
export type Resolution =
  | { state: "ready"; scope: ConnectionScope; row: Connection }
  | { state: "auth_required"; scope: ConnectionScope; reason: Reason; row: Connection | undefined };

/** Why a connection that is not active cannot be used: a pending one was never connected. */
export const reasonFor = (row: Connection | null | undefined): Reason =>
  row?.status === "needs_reauth" ? "needs_reauth" : "not_connected";

/** The `auth_required` error of a connector whose connection in `scope` cannot be used. */
export function authRequiredError(
  config: Pick<ResolvedConfig, "connectUrl">,
  { connector, scope }: { connector: Connector; scope: ConnectionScope },
  reason: Reason,
  connectionId?: string,
): PlugboardError<"auth_required"> {
  const connectUrl = config.connectUrl?.({ id: connector.id, slug: connector.slug });
  return new PlugboardError(
    "auth_required",
    reason === "needs_reauth"
      ? "The connection needs to be authorized again"
      : "The connection is not connected",
    {
      connectorId: connector.id,
      connectorSlug: connector.slug,
      ...(connectionId !== undefined && { connectionId }),
      scope,
      reason,
      ...(connectUrl !== undefined && { connectUrl }),
    },
  );
}

/**
 * connections.md §1: steps 1–5 for one connector. `rows` are the organization's shared
 * connections and this user's personal ones. null = the connector contributes nothing.
 */
export function resolveConnection(
  connector: Connector,
  rows: readonly Connection[],
  userId: string | null,
  modes: ResolvedConfig["connectionModes"],
): Resolution | null {
  if (!connector.enabled) return null;
  const allows = (scope: ConnectionScope) =>
    modes[scope] && (connector.sharing === "both" || connector.sharing === scope);
  const find = (ownerUserId: string | null) =>
    rows.find((r) => r.connectorId === connector.id && r.ownerUserId === ownerUserId);

  const usesPersonal = userId !== null && allows("personal");
  const personal = usesPersonal ? find(userId) : undefined;
  if (personal?.status === "active") return { state: "ready", scope: "personal", row: personal };
  const shared = allows("shared") ? find(null) : undefined;
  if (shared?.status === "active") return { state: "ready", scope: "shared", row: shared };

  if (!connector.tools?.tools.length) return null;
  if (usesPersonal) {
    return {
      state: "auth_required",
      scope: "personal",
      reason: reasonFor(personal),
      row: personal,
    };
  }
  if (shared?.status === "needs_reauth") {
    return { state: "auth_required", scope: "shared", reason: "needs_reauth", row: shared };
  }
  return null;
}

interface NamedTool {
  connection: RuntimeConnection;
  serverToolName: string;
}

/**
 * The exposed names of one runtime (runtime.md §1): computed once over the union of the cached
 * tools, then extended with the live-only tools an adapter names.
 */
class NameTable {
  private readonly byName = new Map<string, NamedTool>();
  /** Per connection and server tool name; undefined for a tool that is left out. */
  private readonly byTool = new Map<RuntimeConnection, Map<string, string | undefined>>();

  constructor(connections: readonly RuntimeConnection[]) {
    const tools = connections.flatMap((connection) =>
      connection.cachedTools.map((tool) => ({
        connection,
        slug: connection.connector.slug,
        serverToolName: tool.name,
      })),
    );
    const names = exposedNames(tools);
    tools.forEach((tool, i) => {
      this.claim(tool, names[i] as string);
    });
  }

  lookup(name: string): NamedTool | undefined {
    return this.byName.get(name);
  }

  name(connection: RuntimeConnection, serverToolName: string): string | undefined {
    const known = this.byTool.get(connection);
    if (known?.has(serverToolName)) return known.get(serverToolName);
    return this.claim(
      { connection, serverToolName },
      exposedName(connection.connector.slug, serverToolName),
    );
  }

  /** Gives the name to the tool, unless another tool has it: then the tool is left out. */
  private claim({ connection, serverToolName }: NamedTool, name: string): string | undefined {
    const known = this.byTool.get(connection) ?? new Map<string, string | undefined>();
    this.byTool.set(connection, known);
    if (known.has(serverToolName)) return known.get(serverToolName); // listed twice
    const free = !this.byName.has(name);
    known.set(serverToolName, free ? name : undefined);
    if (free) {
      this.byName.set(name, { connection, serverToolName });
      return name;
    }
    console.warn(
      `[plugboard] left out tool ${JSON.stringify(serverToolName)} of connector ` +
        `${connection.connector.id}: the name ${name} is taken by another tool`,
    );
    return undefined;
  }
}

/** What `caps.connect` needs beyond the public fields of a `RuntimeConnection`. */
interface Source {
  connector: Connector;
  scope: ConnectionScope;
  /** The redaction of every client that `caps.connect` returned for this connection. */
  redactors: Set<Redact>;
}

type Redact = (text: string) => string;

/**
 * What an error text must not show of the credentials a request carried: each value, what follows
 * its scheme (`Bearer <key>`), and its parts of 8 or more characters, since a server may name the
 * key without the rest of `Token token="<key>"`. Shorter parts are scheme and parameter names.
 */
function credentialsIn(init: HeadersInit | undefined, names: readonly string[]): string[] {
  const headers = new Headers(init);
  return names.flatMap((name) => {
    const value = headers.get(name);
    if (!value) return [];
    const parts = value.split(/[\s=:,;"']+/).filter((part) => part.length >= 8);
    return [value, value.replace(/^\S+\s+/, ""), ...parts];
  });
}

const bySlug = (a: Connector, b: Connector) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

export function createRuntime(deps: RuntimeDeps): RuntimeApi {
  const { config, store, crypto } = deps;
  const oauth = createRuntimeOAuth({ config, store, crypto });
  const clients = new ClientCache();
  const sources = new WeakMap<RuntimeConnection, Source>();
  const redactors = new WeakMap<McpClient, Redact>();

  const authRequired = (source: Source, reason: Reason, connectionId?: string) =>
    authRequiredError(config, source, reason, connectionId);

  /**
   * The stored header values of a connection with `auth_type = headers`. Throws a plain error when
   * they cannot be decrypted: a server fault, never an upstream error.
   */
  function headersOf(row: Connection): Record<string, string> | undefined {
    if (row.authType !== "headers" || !row.secrets) return undefined;
    return decryptJson<ConnectionSecrets>(crypto, row.secrets, aad.connectionSecrets(row.id))
      .headers;
  }

  /**
   * The checked fetch of one connection. Error bodies end up in the SDK's error messages, so they
   * never show the credentials the request carried. Without OAuth (whose provider handles its own
   * 401s), a 401 means the server no longer accepts what is stored: `auth_required`, for every
   * caller. `redact` does the same for a message that came another way.
   */
  function guarded(
    source: Source,
    row: Connection,
    headers: Record<string, string> = {},
  ): { fetch: CheckedFetch; redact: Redact } {
    const names = ["authorization", ...Object.keys(headers)];
    // All of them, not the last request's: a refresh may replace a token while a call still runs.
    const sent = new Set<string>();
    return {
      async fetch(input, init) {
        if (init.purpose !== "mcp") return deps.fetch(input, init);
        const credentials = credentialsIn(init.headers, names);
        for (const credential of credentials) sent.add(credential);
        const response = await deps.fetch(input, init);
        if (response.ok) return response;
        if (response.status === 401) {
          if (row.authType === "oauth") return response;
          await response.body?.cancel().catch(() => {});
          throw authRequired(source, "needs_reauth", row.id);
        }
        if (!response.body) return response;
        const body = await response.text().catch(() => "");
        return new Response(redactor(credentials)(body), response);
      },
      redact: (text) => redactor([...sent])(text),
    };
  }

  /** The transport of a ready connection, for adapters that build their own client. */
  function transportOf(source: Source, row: Connection): RuntimeConnection["transport"] {
    const { connector } = source;
    // Decrypted on first use, so one unreadable row fails its own connection, not the whole run.
    let upstream: ReturnType<typeof createUpstreamFetch> | undefined;
    let redact: Redact = (text) => text;
    return {
      url: connector.url,
      async fetch(input, init) {
        if (!upstream) {
          // Tagged because this runs inside the SDK of the adapter's client.
          const headers = await ServerFault.tag(() => headersOf(row));
          const guard = guarded(source, row, headers);
          redact = guard.redact;
          upstream = createUpstreamFetch(
            { fetch: guard.fetch },
            new URL(connector.url),
            headers && { headers },
          );
        }
        return upstream(input, init);
      },
      ...(row.authType === "oauth" && { authProvider: oauth.provider(connector, row) }),
      redact: (text) => [...source.redactors].reduce((out, next) => next(out), redact(text)),
    };
  }

  function toRuntimeConnection(
    source: Source,
    resolution: Resolution,
    names: () => NameTable,
  ): RuntimeConnection {
    const { connector } = source;
    const { row } = resolution;
    const connection: RuntimeConnection = {
      connector: { id: connector.id, slug: connector.slug, title: connector.title },
      connectionId: row?.id ?? null,
      credentialsVersion: row?.credentialsVersion ?? null,
      policy: connector.policy,
      state: resolution.state,
      ...(resolution.state === "ready"
        ? { transport: transportOf(source, resolution.row) }
        : { authRequired: authRequired(source, resolution.reason, row?.id).details }),
      cachedTools: connector.tools?.tools ?? [],
      tier: (tool) => resolveTier(connector.policy, tool),
      exposedName: (serverToolName) => names().name(connection, serverToolName),
      async noteTools(tools) {
        try {
          await updateToolCache(store, connector.orgId, connector.id, tools);
        } catch (error) {
          const detail = isPlugboardError(error) ? `${error.code}: ${error.message}` : error;
          console.warn(
            `[plugboard] could not refresh the tool cache of connector ${connector.id}: ${detail}`,
          );
        }
      },
    };
    sources.set(connection, source);
    return connection;
  }

  return {
    async runtime(input) {
      const { orgId } = input;
      const userId = input.userId || null; // "" is not a user
      const [connectors, rows] = await Promise.all([
        store.connectors.list(orgId),
        store.connections.listForUser(orgId, userId),
      ]);
      // The store's list order is not part of its contract; a stable one keeps prompts stable.
      const connections: RuntimeConnection[] = [];
      for (const connector of [...connectors].sort(bySlug)) {
        const resolution = resolveConnection(connector, rows, userId, config.connectionModes);
        if (!resolution) continue;
        const source: Source = { connector, scope: resolution.scope, redactors: new Set() };
        connections.push(toRuntimeConnection(source, resolution, () => names));
      }
      const names = new NameTable(connections);
      return { orgId, userId, connections, lookup: (name) => names.lookup(name) };
    },

    async connect(conn) {
      const source = sources.get(conn);
      if (!source) {
        throw new TypeError("caps.connect() takes a connection that caps.runtime() returned");
      }
      const { connector } = source;
      if (conn.authRequired) {
        const { reason, connectionId } = conn.authRequired;
        throw authRequired(source, reason, connectionId);
      }
      // Read again: the run may be older than a disconnect, a new connect or a dead grant.
      const id = conn.connectionId as string;
      const row = await store.connections.get(connector.orgId, id);
      if (row?.status !== "active") throw authRequired(source, reasonFor(row), id);

      const client = await clients.get(`${row.id}:${row.credentialsVersion}`, async (track) => {
        const headers = headersOf(row);
        const { fetch, redact } = guarded(source, row, headers);
        const credentials =
          row.authType === "oauth"
            ? { authProvider: oauth.provider(connector, row) }
            : headers && { headers };
        try {
          const connected = await connectUpstream(
            { config, fetch: track(fetch) },
            connector,
            credentials,
          );
          redactors.set(connected, redact);
          return connected;
        } catch (error) {
          throw upstreamFailure(error, redact);
        }
      });
      const redact = redactors.get(client);
      if (redact) source.redactors.add(redact);
      return client;
    },
  };
}
