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
import { defaultSlug, isValidSlug, uniqueSlug } from "../tool-names.ts";
import type {
  Connection,
  Connector,
  ConnectorClient,
  ConnectorPatch,
  Context,
  HeaderDecl,
  NewConnector,
  Sharing,
} from "../types.ts";
import type { ConnectorView } from "../views.ts";

type CreateInput = z.infer<typeof s.createConnectorBody>;

/** `title` is varchar(255) (data-model.md §1), counted in characters. */
const TITLE_MAX = 255;
/** Fits MySQL's `text` (65,535 bytes) at 4 bytes per character (catalog.md §2.1). */
const DESCRIPTION_MAX = 10_000;
/** How often a default slug is chosen again when a concurrent install took it first. */
const SLUG_ATTEMPTS = 5;

interface Issue {
  path: (string | number)[];
  code: string;
  message: string;
}

function invalid(path: string, code: string, message: string): PlugboardError<"validation"> {
  return new PlugboardError("validation", message, { issues: [{ path: [path], code, message }] });
}

/** At most `max` characters (code points, so a surrogate pair is never split). */
function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

/** An RFC 9110 field name. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Headers the HTTP stack or the MCP transport sets; a connector may not declare them. */
const RESERVED_HEADERS = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "host",
  "keep-alive",
  "last-event-id",
  "mcp-protocol-version",
  "mcp-session-id",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Header declarations come from admins and from registry publishers, and #6 and the runtime build
 * real headers from them, so they are checked before they are stored (catalog.md §2.1).
 */
function checkHeaders(headers: readonly HeaderDecl[] | null | undefined): HeaderDecl[] | null {
  if (!headers) return null;
  const issues: Issue[] = [];
  const seen = new Set<string>();
  headers.forEach((h, i) => {
    const issue = (code: string, message: string) =>
      issues.push({ path: ["headers", i, "name"], code, message });
    const lower = h.name.toLowerCase();
    if (!HEADER_NAME.test(h.name)) issue("invalid_header_name", `"${h.name}" is not a header name`);
    else if (RESERVED_HEADERS.has(lower)) issue("reserved_header", `${h.name} is set by Plugboard`);
    else if (seen.has(lower)) issue("duplicate_header", `${h.name} is declared twice`);
    seen.add(lower);
    for (const [, variable] of (h.value ?? "").matchAll(/\{([^{}]*)\}/g)) {
      if (!h.variables || !Object.hasOwn(h.variables, variable as string)) {
        issues.push({
          path: ["headers", i, "value"],
          code: "undeclared_variable",
          message: `{${variable}} is not declared in variables`,
        });
      }
    }
  });
  if (issues.length > 0) {
    throw new PlugboardError("validation", "invalid header declarations", { issues });
  }
  return structuredClone([...headers]);
}

/** `caps.api` callers skip the route schemas, so an explicit slug is checked here too. */
function checkSlug(slug: string): string {
  if (!isValidSlug(slug)) {
    throw invalid(
      "slug",
      "invalid_slug",
      "a slug is a-z, 0-9 and -, starts with a letter, at most 24",
    );
  }
  return slug;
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

/**
 * The OAuth client is used only when its issuer matches the discovered one as a string (auth.md
 * §1.2, `issuersMatch`), so it must be an issuer identifier (RFC 8414 §2): an absolute https URL
 * without query or fragment. It is stored as given rather than normalized by `URL`.
 */
function checkIssuer(issuer: string, deps: ModuleDeps): void {
  const url = URL.parse(issuer);
  const schemeOk =
    url?.protocol === "https:" ||
    (url?.protocol === "http:" && deps.config.dangerouslyAllowPrivateNetwork);
  if (!url || !schemeOk || /[?#]/.test(issuer) || url.username || url.password) {
    throw invalid(
      "issuer",
      "invalid_issuer",
      "the issuer is an https URL without query or fragment",
    );
  }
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
      title: clip(entry.title, TITLE_MAX),
      description: clip(entry.description, DESCRIPTION_MAX),
      iconUrl: entry.iconUrl ?? null,
      catalogId: entry.id,
      source: "curated",
      url: allowedUrl(entry.url, deps),
      sharing: suggestedSharing(entry.sharing, deps),
      headers: checkHeaders(entry.headers),
    };
  }
  if ("registry" in input) {
    if (!deps.config.registry.enabled) {
      throw invalid("registry", "registry_disabled", "registry search is turned off");
    }
    const r = input.registry;
    const url = allowedUrl(r.url, deps);
    return {
      ...common,
      // Registry fields come from any publisher: an empty title and name fall back to the host.
      title: clip(r.title?.trim() || r.name.trim() || new URL(url).hostname, TITLE_MAX),
      description: r.description === null ? null : clip(r.description, DESCRIPTION_MAX),
      iconUrl: null,
      catalogId: null,
      source: "registry",
      url,
      sharing: suggestedSharing(undefined, deps),
      headers: checkHeaders(r.headers),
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
    headers: checkHeaders(input.headers),
    ...(input.slug === undefined ? {} : { slug: checkSlug(input.slug) }),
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
 * Whether `deps.authorize` allows the action. `connector.manage` on a connector decides whether
 * its view shows the pre-registered client's issuer and id (admins by default).
 */
async function allowed(
  deps: ModuleDeps,
  ctx: Context,
  action: "connector.read" | "connector.manage",
  resource: { type: "connector"; id: string },
): Promise<boolean> {
  try {
    await deps.authorize(ctx, action, resource);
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
    allowed(deps, ctx, "connector.manage", { type: "connector", id: row.id }),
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
      const [rows, connections] = await Promise.all([
        deps.store.connectors.list(ctx.orgId),
        deps.store.connections.listForUser(ctx.orgId, ctx.userId),
      ]);
      // The store's list order is not part of its contract; the API lists in install order.
      rows.sort(byInstallOrder);
      const items: ConnectorView[] = [];
      for (const row of rows) {
        // Per connector, as GET /connectors/:id checks, so a host's authorize rule that decides
        // by connector hides the same connectors and shows the same clients in both.
        const resource = { type: "connector", id: row.id } as const;
        if (!(await allowed(deps, ctx, "connector.read", resource))) continue;
        const manage = await allowed(deps, ctx, "connector.manage", resource);
        items.push(toView(deps, ctx, row, connections, manage));
      }
      return { items };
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
      if (input.slug !== undefined) patch.slug = checkSlug(input.slug);
      if (input.description !== undefined) {
        if (input.description !== null && Array.from(input.description).length > DESCRIPTION_MAX) {
          throw invalid("description", "too_long", `at most ${DESCRIPTION_MAX} characters`);
        }
        patch.description = input.description;
      }
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (input.sharing !== undefined) patch.sharing = checkSharing(input.sharing, deps);
      if (input.headers !== undefined) patch.headers = checkHeaders(input.headers);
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
      checkIssuer(input.issuer, deps);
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
