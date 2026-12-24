// Handlers for the `/connectors`, `/catalog` and `/registry` routes of the mock API that keep
// connectors, connections and policies the way the server does, with an answer to connect that a
// test chooses.

import { PlugboardError } from "../../core/errors.ts";
import type { ApiName } from "../../core/routes.ts";
import { resolveTier } from "../../core/tool-policy.ts";
import type { CatalogEntry, ConnectionScope, Policy, ToolDef } from "../../core/types.ts";
import type { ConnectorView, RegistryResult } from "../../core/views.ts";
import { catalogEntry, connectionView, connectorView, registryResult, T0 } from "./fixtures.ts";
import type { MockHandler } from "./mock-api.ts";

export interface ConnectBody {
  scope: ConnectionScope;
  returnTo?: string;
  headerValues?: Record<string, string>;
}

export interface ConnectorApi {
  connectors: ConnectorView[];
  catalog: CatalogEntry[];
  /** The registry's pages; a page's cursor is its index. */
  registry: RegistryResult[][];
  tools: ToolDef[];
  /** What connect does before it connects: throw an error, or answer a redirect. */
  onConnect: (body: ConnectBody, connector: ConnectorView) => { url: string } | undefined;
  handlers: Partial<Record<ApiName, MockHandler>>;
}

export const tools: ToolDef[] = [
  {
    name: "search",
    description: "Finds pages",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  },
  { name: "create_page", title: "Create a page", inputSchema: { type: "object" } },
];

export function createConnectorApi(initial: ConnectorView[] = [connectorView()]): ConnectorApi {
  const find = (id: string | undefined): ConnectorView => {
    const connector = state.connectors.find((c) => c.id === id);
    if (!connector) throw new PlugboardError("not_found", "connector not found");
    return connector;
  };
  const replace = (id: string | undefined, patch: Partial<ConnectorView>): ConnectorView => {
    const next = { ...find(id), ...patch };
    state.connectors = state.connectors.map((c) => (c.id === id ? next : c));
    return next;
  };

  const state: ConnectorApi = {
    connectors: [...initial],
    catalog: [catalogEntry],
    registry: [[registryResult]],
    tools,
    onConnect: () => undefined,
    handlers: {
      "catalog.list": ({ query }) => ({
        items: state.catalog.filter((e) =>
          e.title.toLowerCase().includes(String(query.q ?? "").toLowerCase()),
        ),
      }),
      "registry.search": ({ query }) => {
        const page = Number(query.cursor ?? 0);
        return {
          items: state.registry[page] ?? [],
          nextCursor: page + 1 < state.registry.length ? String(page + 1) : null,
        };
      },
      "connectors.list": () => ({ items: state.connectors }),
      "connectors.get": ({ params }) => find(params.id),
      "connectors.create": ({ body }) => {
        const input = body as {
          catalogId?: string;
          registry?: RegistryResult;
          title?: string;
          url?: string;
          headers?: ConnectorView["headers"];
        };
        const entry = state.catalog.find((e) => e.id === input.catalogId);
        const connector = connectorView({
          id: `con_${state.connectors.length + 1}`,
          title: entry?.title ?? input.registry?.title ?? input.title ?? "",
          source: entry ? "curated" : input.registry ? "registry" : "custom",
          catalogId: entry?.id ?? null,
          url: entry?.url ?? input.registry?.url ?? input.url ?? "",
          headers: input.headers ?? null,
        });
        state.connectors = [...state.connectors, connector];
        return connector;
      },
      "connectors.update": ({ params, body }) => replace(params.id, body as Partial<ConnectorView>),
      "connectors.delete": ({ params }) => {
        const { id } = find(params.id);
        state.connectors = state.connectors.filter((c) => c.id !== id);
        return undefined;
      },
      "connectors.setClient": ({ params, body }) => {
        const { issuer, clientId } = body as { issuer: string; clientId: string };
        replace(params.id, { client: { issuer, clientId } });
        return undefined;
      },
      "connectors.deleteClient": ({ params }) => {
        replace(params.id, { client: null });
        return undefined;
      },
      "connectors.setPolicy": ({ params, body }) =>
        replace(params.id, { policy: body as Policy }).policy,
      "connections.connect": ({ params, body }) => {
        const input = body as ConnectBody;
        const redirect = state.onConnect(input, find(params.id));
        if (redirect) return { status: "redirect", ...redirect };
        const connection = connectionView({ scope: input.scope, accountLabel: null });
        replace(params.id, { [input.scope]: connection, toolsFetchedAt: T0 });
        return { status: "connected" };
      },
      "connections.delete": ({ params, query }) => {
        replace(params.id, { [query.scope as ConnectionScope]: null });
        return undefined;
      },
      "connections.tools": ({ params }) => {
        const { policy, toolsFetchedAt } = find(params.id);
        const listed = toolsFetchedAt === null ? [] : state.tools;
        return {
          tools: listed.map((tool) => ({ ...tool, tier: resolveTier(policy, tool) })),
          fetchedAt: toolsFetchedAt,
        };
      },
    },
  };
  return state;
}
