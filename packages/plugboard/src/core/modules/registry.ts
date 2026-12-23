// Owner: #14 (registry search). Implements the routes of the route table whose module is "registry".
// `GET /registry/search` needs no route of its own: the handler wraps `caps.api.registry.search`.
//
// The registry is written by any publisher: `toRegistryResult` maps each server and skips the
// ones that cannot become a valid result, so one bad entry never fails the whole page.

import { redact } from "../checked-fetch.ts";
import { PlugboardError } from "../errors.ts";
import type { Module, ModuleDeps } from "../module.ts";
import { toRegistryResult } from "../registry-result.ts";
import type { RegistryResult } from "../views.ts";

/** Results per page asked of the registry (catalog.md §1.2). */
const REGISTRY_PAGE_SIZE = 30;

/** Longest piece of a registry error body kept in `upstream_error` details. */
const MAX_MESSAGE = 300;

type JsonObject = Record<string, unknown>;

export const registryModule: Module = {
  routes: [],
  api: (deps) => ({
    registry: {
      async search(ctx, input) {
        // With search turned off the route answers as if it did not exist (catalog.md §1.2).
        if (!deps.config.registry.enabled) {
          throw new PlugboardError("not_found", "registry search is turned off");
        }
        await deps.authorize(ctx, "catalog.read");
        return searchRegistry(deps, input?.q, input?.cursor);
      },
    },
  }),
};

async function searchRegistry(
  deps: ModuleDeps,
  q: string | undefined,
  cursor: string | undefined,
): Promise<{ items: RegistryResult[]; nextCursor: string | null }> {
  // Through URL, so a configured URL with a path prefix or a query keeps both.
  const url = new URL(deps.config.registry.url);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/v0.1/servers`;
  url.hash = "";
  const search = q?.trim();
  if (search) url.searchParams.set("search", search);
  url.searchParams.set("version", "latest");
  url.searchParams.set("limit", String(REGISTRY_PAGE_SIZE));
  if (cursor) url.searchParams.set("cursor", cursor);

  const body = await fetchJson(deps, url);
  if (!isObject(body) || !Array.isArray(body.servers)) {
    throw registryError("the registry answered without a server list");
  }
  const next = isObject(body.metadata) ? body.metadata.nextCursor : undefined;

  const allowPrivateNetwork = deps.config.dangerouslyAllowPrivateNetwork;
  const items: RegistryResult[] = [];
  for (const entry of body.servers) {
    if (!isObject(entry) || !isListed(entry)) continue;
    const result = toRegistryResult(entry.server, allowPrivateNetwork);
    if (result) items.push(result);
  }
  return { items, nextCursor: typeof next === "string" && next !== "" ? next : null };
}

async function fetchJson(deps: ModuleDeps, url: URL): Promise<unknown> {
  let response: Response;
  let text: string;
  try {
    response = await deps.fetch(url.href, {
      purpose: "metadata",
      headers: { accept: "application/json" },
    });
    text = await response.text();
  } catch (error) {
    throw toRegistryError(error);
  }
  if (!response.ok) {
    throw registryError(
      text.trim() ? clip(text.trim()) : `${redact(url.href)} answered ${response.status}`,
      response.status,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw registryError("the registry answered with a body that is not JSON", response.status);
  }
}

function toRegistryError(error: unknown): PlugboardError {
  // Plugboard's own errors from the checked fetch (blocked_url, a timeout) pass through.
  if (error instanceof PlugboardError) return error;
  return registryError(clip(error instanceof Error ? error.message : String(error)));
}

function registryError(message: string, status?: number): PlugboardError<"upstream_error"> {
  return new PlugboardError("upstream_error", "The MCP registry failed", {
    ...(status !== undefined && { status }),
    message,
  });
}

/** Cuts by code points, so a surrogate pair is never split. */
function clip(text: string): string {
  const chars = Array.from(text);
  return chars.length > MAX_MESSAGE ? `${chars.slice(0, MAX_MESSAGE).join("")}…` : text;
}

const OFFICIAL_META = "io.modelcontextprotocol.registry/official";

/**
 * The registry marks servers `deprecated` or `deleted` in its own metadata; neither is offered,
 * because a publisher marks them that way to say they should not be used. An entry without the
 * metadata is listed.
 */
function isListed(entry: JsonObject): boolean {
  const meta = isObject(entry._meta) ? entry._meta[OFFICIAL_META] : undefined;
  const status = isObject(meta) ? meta.status : undefined;
  return status !== "deprecated" && status !== "deleted";
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
