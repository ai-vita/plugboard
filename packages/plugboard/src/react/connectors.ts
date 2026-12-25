// Connector hooks of client.md §1, over the routes of http-api.md §1.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { z } from "zod";
import type * as s from "../core/schemas.ts";
import type { CatalogEntry, ConnectionScope, Policy } from "../core/types.ts";
import type { ConnectionView, ConnectorView, RegistryResult } from "../core/views.ts";
import { keyPath, keyPrefix, type QueryCache } from "./cache.ts";
import { PlugboardClientError, queryString, routePath } from "./client.ts";
import type { ConnectResult } from "./connect-return.ts";
import { usePlugboardContext } from "./provider.tsx";
import { type MutationState, type QueryResult, useApiQuery, useMutationRunner } from "./query.ts";

export type CreateConnectorInput = z.infer<typeof s.createConnectorBody>;
export type UpdateConnectorInput = z.infer<typeof s.updateConnectorBody>;
export type SetClientInput = z.infer<typeof s.setClientBody>;
export type UpdateConnectionInput = z.infer<typeof s.updateConnectionBody>;
export type ConnectorTools = z.infer<typeof s.toolsOutput>;
export type ConnectorTool = ConnectorTools["tools"][number];
export interface RegistrySearchPage {
  items: RegistryResult[];
  nextCursor: string | null;
}

const connectorPath = (id: string) => routePath("/connectors/:id", { id });
const toolsPath = (id: string) => routePath("/connectors/:id/tools", { id });

/** After any change to a connector: the list, the connector and everything below it. */
function invalidateConnector(cache: QueryCache, id: string | null): void {
  cache.invalidate(keyPath("/connectors"));
  if (id !== null) cache.invalidate(keyPrefix(connectorPath(id)));
}

/**
 * For each provider's cache, the last policy change of a connector, settled or not, which the next
 * one waits for. Kept with the cache, so that every component under the provider shares it.
 */
const policyChanges = new WeakMap<QueryCache, Map<string, Promise<unknown>>>();

/** `GET /catalog`: curated and host entries, optionally filtered by `q`. */
export function useCatalog(q?: string): QueryResult<CatalogEntry[]> {
  const result = useApiQuery<{ items: CatalogEntry[] }>(`/catalog${queryString({ q: q || null })}`);
  return { ...result, data: result.data?.items };
}

/**
 * `GET /registry/search`: one page of MCP registry results. Pass the previous page's
 * `nextCursor` for the next page, and null as `q` to search nothing yet.
 */
export function useRegistrySearch(
  q: string | null,
  cursor?: string | null,
): QueryResult<RegistrySearchPage> {
  return useApiQuery<RegistrySearchPage>(
    q === null ? null : `/registry/search${queryString({ q: q || null, cursor })}`,
  );
}

/** `GET /connectors`: the organization's connectors with the shared and the caller's connection. */
export function useConnectors(): QueryResult<ConnectorView[]> {
  const result = useApiQuery<{ items: ConnectorView[] }>("/connectors");
  return { ...result, data: result.data?.items };
}

/** `GET /connectors/:id`; a missing id disables the query. */
export function useConnector(id: string | null | undefined): QueryResult<ConnectorView> {
  return useApiQuery<ConnectorView>(id ? connectorPath(id) : null);
}

export interface ConnectorToolsResult extends QueryResult<ConnectorTools> {
  /** Lists the tools from the server again (`?refresh=1`) instead of reading the cache. */
  refresh(): Promise<void>;
}

/** `GET /connectors/:id/tools`: the cached tool list with each tool's tier. */
export function useConnectorTools(id: string | null | undefined): ConnectorToolsResult {
  const { cache, client } = usePlugboardContext();
  const key = id ? toolsPath(id) : null;
  const result = useApiQuery<ConnectorTools>(key);
  const refresh = useCallback(async () => {
    if (key === null || !id) return;
    await cache.refetch(key, () => client.request("GET", key, { query: { refresh: 1 } }));
    // `toolsFetchedAt` of the connector changed too.
    cache.invalidate(keyPath("/connectors"));
    cache.invalidate(keyPath(connectorPath(id)));
  }, [cache, client, id, key]);
  return { ...result, refresh };
}

export interface ConnectorMutations extends MutationState {
  create(input: CreateConnectorInput): Promise<ConnectorView>;
  update(id: string, patch: UpdateConnectorInput): Promise<ConnectorView>;
  /** Deletes the connector and its connections. */
  delete(id: string): Promise<void>;
  /** Stores an admin-entered OAuth client (auth.md §1.2 step 4). */
  setClient(id: string, client: SetClientInput): Promise<void>;
  deleteClient(id: string): Promise<void>;
  /** Replaces the whole policy. */
  setPolicy(id: string, policy: Policy): Promise<Policy>;
  /**
   * Changes a part of the policy: reads the connector again, and replaces its policy with what
   * `change` makes of it. The route only replaces whole policies, so an edit of the policy that a
   * page loaded earlier would undo what others changed since. Calls for one connector under
   * one provider run one after another; only a change by someone else between this read and this write can be lost.
   */
  updatePolicy(id: string, change: (policy: Policy) => Policy): Promise<Policy>;
  /** Renames the shared or the caller's connection. */
  updateConnection(id: string, input: UpdateConnectionInput): Promise<ConnectionView>;
  /** Deletes the shared or the caller's connection and its secrets. */
  disconnect(id: string, scope: ConnectionScope): Promise<void>;
}

/** Changes to connectors and their connections; each success invalidates what it changed. */
export function useConnectorMutations(): ConnectorMutations {
  const { cache, client } = usePlugboardContext();
  const { run, ...state } = useMutationRunner();

  const call = useCallback(
    <T>(id: string | null, fn: () => Promise<T>): Promise<T> =>
      run(async () => {
        const result = await fn();
        invalidateConnector(cache, id);
        return result;
      }),
    [cache, run],
  );

  const calls = useMemo<Omit<ConnectorMutations, keyof MutationState>>(
    () => ({
      create: (input) =>
        call(null, () => client.request<ConnectorView>("POST", "/connectors", { body: input })),
      update: (id, patch) =>
        call(id, () => client.request<ConnectorView>("PATCH", connectorPath(id), { body: patch })),
      delete: (id) => call(id, () => client.request<void>("DELETE", connectorPath(id))),
      setClient: (id, body) =>
        call(id, () =>
          client.request<void>("PUT", routePath("/connectors/:id/client", { id }), { body }),
        ),
      deleteClient: (id) =>
        call(id, () => client.request<void>("DELETE", routePath("/connectors/:id/client", { id }))),
      setPolicy: (id, policy) =>
        call(id, () =>
          client.request<Policy>("PUT", routePath("/connectors/:id/policy", { id }), {
            body: policy,
          }),
        ),
      updatePolicy: (id, change) =>
        call(id, () => {
          const changes = policyChanges.get(cache) ?? new Map<string, Promise<unknown>>();
          policyChanges.set(cache, changes);
          const next = (changes.get(id) ?? Promise.resolve()).then(async () => {
            const connector = await client.request<ConnectorView>("GET", connectorPath(id));
            const policy = await client.request<Policy>(
              "PUT",
              routePath("/connectors/:id/policy", { id }),
              { body: change(connector.policy) },
            );
            cache.set(connectorPath(id), { ...connector, policy });
            return policy;
          });
          changes.set(
            id,
            next.catch(() => {}),
          );
          return next;
        }),
      updateConnection: (id, body) =>
        call(id, () =>
          client.request<ConnectionView>("PATCH", routePath("/connectors/:id/connection", { id }), {
            body,
          }),
        ),
      disconnect: (id, scope) =>
        call(id, () =>
          client.request<void>("DELETE", routePath("/connectors/:id/connection", { id }), {
            query: { scope },
          }),
        ),
    }),
    [cache, call, client],
  );
  return { ...state, ...calls };
}

export interface ConnectOptions {
  scope: ConnectionScope;
  /** API-key header values, keyed by header or variable name (auth.md §2). */
  headerValues?: Record<string, string>;
  /** Where the callback sends the browser back to; default the current path and query. */
  returnTo?: string;
}

export interface UseConnect extends MutationState {
  /**
   * Connects the connector. Resolves with `connected` when no authorization was needed; on
   * `redirect` it sends the browser to the authorization server and the page unloads. Rejects
   * with the server's error, such as `headers_required` (show the API-key form from its
   * `details.headers`) or `client_registration_required`.
   */
  connect(id: string, options: ConnectOptions): Promise<z.infer<typeof s.connectOutput>>;
  /**
   * The outcome of the last connect: set by `connect` when it finished without a redirect, or
   * read from the callback's query parameters when the browser comes back. A new `connect`
   * clears it.
   */
  result: ConnectResult | null;
  clearResult(): void;
}

export function useConnect(): UseConnect {
  const { cache, client, connectReturn, navigate } = usePlugboardContext();
  const { run, ...state } = useMutationRunner();
  const result = useSyncExternalStore(
    connectReturn.subscribe,
    connectReturn.getSnapshot,
    connectReturn.getSnapshot,
  );

  useEffect(() => {
    const returned = connectReturn.consumeLocation();
    if (returned) invalidateConnector(cache, returned.connectorId);
  }, [cache, connectReturn]);

  const connect = useCallback(
    (id: string, options: ConnectOptions) =>
      run(async () => {
        connectReturn.set(null);
        // Only the route's fields: its body schema is strict, and options may be a wider object.
        const body = {
          scope: options.scope,
          headerValues: options.headerValues,
          returnTo: options.returnTo ?? currentPath(),
        };
        const res = await client.request<z.infer<typeof s.connectOutput>>(
          "POST",
          routePath("/connectors/:id/connect", { id }),
          { body },
        );
        if (res.status === "redirect") {
          navigate(checkedRedirect(res.url));
          return res;
        }
        invalidateConnector(cache, id);
        connectReturn.set({ status: "connected", connectorId: id });
        return res;
      }),
    [cache, client, connectReturn, navigate, run],
  );

  const clearResult = useCallback(() => connectReturn.set(null), [connectReturn]);
  return { ...state, connect, result, clearResult };
}

function currentPath(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return `${window.location.pathname}${window.location.search}`;
}

/** The server only sends https (or local http) URLs; refuse anything else, such as `javascript:`. */
function checkedRedirect(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    parsed = new URL("invalid:");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new PlugboardClientError(
      "http_error",
      "The Plugboard API sent a redirect that is not an http(s) URL",
      200,
    );
  }
  return parsed.href;
}
