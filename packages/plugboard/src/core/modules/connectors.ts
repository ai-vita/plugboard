// Owner: #8 (connectors). Implements the routes of the route table whose module is "connectors":
// install from a catalog entry, a registry result or a custom URL, list, read, update, delete,
// and the admin-entered OAuth client (catalog.md §2, §2.1; http-api.md §1).
// Every route is a table route with a `caps.api` function, so the handler wraps them all.

import type { z } from "zod";
import type { Api } from "../api.ts";
import { assertAllowedUrl } from "../checked-fetch.ts";
import { connectorView } from "../connector-view.ts";
import { aad, encryptJson } from "../encrypted.ts";
import { isPlugboardError, PlugboardError } from "../errors.ts";
import type { Module, ModuleDeps } from "../module.ts";
import type * as s from "../schemas.ts";
import { defaultSlug, uniqueSlug } from "../tool-names.ts";
import type {
  Connection,
  Connector,
  ConnectorClient,
  ConnectorPatch,
  Context,
  NewConnector,
  Sharing,
} from "../types.ts";
import type { ConnectorView } from "../views.ts";

type CreateInput = z.infer<typeof s.createConnectorBody>;

/** `title` is varchar(255) (data-model.md §1); registry titles have no limit. */
const TITLE_MAX = 255;
/** How often a default slug is chosen again when a concurrent install took it first. */
const SLUG_ATTEMPTS = 5;

function invalid(path: string, code: string, message: string): PlugboardError<"validation"> {
  return new PlugboardError("validation", message, {
    issues: [{ path: [path], code, message }],
  });
}

/** Whether a sharing value leaves at least one scope that `config.connectionModes` allows. */
function sharingAllowed(sharing: Sharing, modes: ModuleDeps["config"]["connectionModes"]) {
  if (sharing === "shared") return modes.shared;
  if (sharing === "personal") return modes.personal;
  return modes.shared || modes.personal;
}

/** An explicit `sharing` must be allowed by the host (catalog.md §2.1, connections.md §1). */
function checkSharing(sharing: Sharing, deps: ModuleDeps): Sharing {
  if (!sharingAllowed(sharing, deps.config.connectionModes)) {
    throw invalid(
      "sharing",
      "sharing_not_allowed",
      `sharing "${sharing}" needs a connection scope that this host turns off`,
    );
  }
  return sharing;
}

/**
 * A suggested `sharing` (a catalog entry's, else "both") that the host does not allow falls
 * back to the scope the host allows, so every curated entry stays installable (catalog.md §2.1).
 */
function suggestedSharing(sharing: Sharing | undefined, deps: ModuleDeps): Sharing {
  const wanted = sharing ?? "both";
  if (sharingAllowed(wanted, deps.config.connectionModes)) return wanted;
  return deps.config.connectionModes.shared ? "shared" : "personal";
}

/** The URL policy of the checked fetch (security.md §1), applied before anything is stored. */
function allowedUrl(url: string, deps: ModuleDeps): string {
  return assertAllowedUrl(url, {
    allowPrivateNetwork: deps.config.dangerouslyAllowPrivateNetwork,
  }).href;
}

/** What a create input installs, before the slug is chosen. */
type Draft = Omit<NewConnector, "orgId" | "slug" | "createdBy"> & { slug?: string };

function draftFrom(input: CreateInput, deps: ModuleDeps): Draft {
  const common = { policy: {}, client: null, tools: null, enabled: true } as const;
  if ("catalogId" in input) {
    const entry = deps.catalog.find((e) => e.id === input.catalogId);
    if (!entry) {
      throw invalid("catalogId", "unknown_catalog_id", `no catalog entry ${input.catalogId}`);
    }
    return {
      ...common,
      title: entry.title,
      description: entry.description,
      iconUrl: entry.iconUrl ?? null,
      catalogId: entry.id,
      source: "curated",
      url: allowedUrl(entry.url, deps),
      sharing: suggestedSharing(entry.sharing, deps),
      headers: entry.headers ? structuredClone(entry.headers) : null,
    };
  }
  if ("registry" in input) {
    if (!deps.config.registry.enabled) {
      throw invalid("registry", "registry_disabled", "registry search is turned off");
    }
    const r = input.registry;
    return {
      ...common,
      title: (r.title?.trim() || r.name).slice(0, TITLE_MAX),
      description: r.description,
      iconUrl: null,
      catalogId: null,
      source: "registry",
      url: allowedUrl(r.url, deps),
      sharing: suggestedSharing(undefined, deps),
      headers: r.headers ? structuredClone(r.headers) : null,
    };
  }
  return {
    ...common,
    title: input.title,
    description: null,
    iconUrl: null,
    catalogId: null,
    source: "custom",
    url: allowedUrl(input.url, deps),
    sharing:
      input.sharing === undefined
        ? suggestedSharing(undefined, deps)
        : checkSharing(input.sharing, deps),
    headers: input.headers ? structuredClone(input.headers) : null,
    ...(input.slug === undefined ? {} : { slug: input.slug }),
  };
}

async function install(deps: ModuleDeps, ctx: Context, input: CreateInput): Promise<Connector> {
  const { slug: explicit, ...fields } = draftFrom(input, deps);
  const row = (slug: string): NewConnector => ({
    ...fields,
    orgId: ctx.orgId,
    slug,
    createdBy: ctx.userId,
  });
  // An explicit slug is the admin's choice: a clash is a conflict, never a silent rename.
  if (explicit !== undefined) return deps.store.connectors.create(row(explicit));
  const base = defaultSlug({ catalogId: fields.catalogId, title: fields.title });
  for (let attempt = 1; ; attempt++) {
    const taken = (await deps.store.connectors.list(ctx.orgId)).map((c) => c.slug);
    try {
      return await deps.store.connectors.create(row(uniqueSlug(base, taken)));
    } catch (error) {
      // Another install took the slug between the list and the create: choose again.
      const lostRace = isPlugboardError(error, "conflict") && error.details?.field === "slug";
      if (!lostRace || attempt >= SLUG_ATTEMPTS) throw error;
    }
  }
}

/** One connector of the caller's organization, or `not_found`. */
async function load(deps: ModuleDeps, ctx: Context, id: string): Promise<Connector> {
  const row = await deps.store.connectors.get(ctx.orgId, id);
  if (!row) throw new PlugboardError("not_found", "connector not found");
  return row;
}

/**
 * Whether the caller may manage connectors (admins by default, or what `config.authorize`
 * says): only then does a view show the pre-registered client's issuer and id.
 */
async function canManage(deps: ModuleDeps, ctx: Context, id?: string): Promise<boolean> {
  try {
    await deps.authorize(ctx, "connector.manage", id ? { type: "connector", id } : undefined);
    return true;
  } catch (error) {
    if (isPlugboardError(error, "forbidden")) return false;
    throw error;
  }
}

function toView(
  deps: ModuleDeps,
  ctx: Context,
  row: Connector,
  connections: readonly Connection[],
  manage: boolean,
): ConnectorView {
  return connectorView(row, {
    userId: ctx.userId,
    connections,
    ...(manage ? { cipher: deps.crypto } : {}),
  });
}

/** The view of one connector, with its shared and the caller's personal connection. */
async function viewOne(deps: ModuleDeps, ctx: Context, row: Connector): Promise<ConnectorView> {
  const [connections, manage] = await Promise.all([
    deps.store.connections.listByConnector(ctx.orgId, row.id),
    canManage(deps, ctx, row.id),
  ]);
  return toView(deps, ctx, row, connections, manage);
}

function byInstallOrder(a: Connector, b: Connector): number {
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  // Same millisecond: by slug, which is unique per organization, so the order is stable.
  return t !== 0 ? t : a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

function connectorsApi(deps: ModuleDeps): Partial<Api["connectors"]> {
  return {
    async list(ctx) {
      await deps.authorize(ctx, "connector.read");
      const [rows, connections, manage] = await Promise.all([
        deps.store.connectors.list(ctx.orgId),
        deps.store.connections.listForUser(ctx.orgId, ctx.userId),
        canManage(deps, ctx),
      ]);
      // The store's list order is not part of its contract; the API lists in install order.
      rows.sort(byInstallOrder);
      return { items: rows.map((row) => toView(deps, ctx, row, connections, manage)) };
    },

    async create(ctx, input) {
      await deps.authorize(ctx, "connector.manage");
      return viewOne(deps, ctx, await install(deps, ctx, input));
    },

    async get(ctx, input) {
      await deps.authorize(ctx, "connector.read", { type: "connector", id: input.id });
      return viewOne(deps, ctx, await load(deps, ctx, input.id));
    },

    async update(ctx, input) {
      await deps.authorize(ctx, "connector.manage", { type: "connector", id: input.id });
      const current = await load(deps, ctx, input.id);
      const patch: ConnectorPatch = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.slug !== undefined) patch.slug = input.slug;
      if (input.description !== undefined) patch.description = input.description;
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (input.sharing !== undefined) patch.sharing = checkSharing(input.sharing, deps);
      if (input.headers !== undefined) {
        patch.headers = input.headers === null ? null : structuredClone(input.headers);
      }
      const row =
        Object.keys(patch).length === 0
          ? current
          : await deps.store.connectors.update(ctx.orgId, input.id, patch);
      return viewOne(deps, ctx, row);
    },

    async delete(ctx, input) {
      await deps.authorize(ctx, "connector.manage", { type: "connector", id: input.id });
      await load(deps, ctx, input.id);
      // The store deletes the connector's connections and their secrets with it (contracts.md §4).
      await deps.store.connectors.delete(ctx.orgId, input.id);
    },

    async setClient(ctx, input) {
      await deps.authorize(ctx, "connector.manage", { type: "connector", id: input.id });
      await load(deps, ctx, input.id);
      const client: ConnectorClient = {
        issuer: input.issuer,
        clientId: input.clientId,
        ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret }),
      };
      await deps.store.connectors.update(ctx.orgId, input.id, {
        client: encryptJson(deps.crypto, client, aad.connectorClient(input.id)),
      });
    },

    async deleteClient(ctx, input) {
      await deps.authorize(ctx, "connector.manage", { type: "connector", id: input.id });
      await load(deps, ctx, input.id);
      await deps.store.connectors.update(ctx.orgId, input.id, { client: null });
    },
  };
}

export const connectorsModule: Module = {
  routes: [],
  api: (deps) => ({ connectors: connectorsApi(deps) }),
};
