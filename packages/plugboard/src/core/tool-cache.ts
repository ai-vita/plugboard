// Owner: the OAuth connect issue (#6). The only writer of `pb_connector.tools` (connections.md §2).

import { PlugboardError } from "./errors.ts";
import type { Store } from "./store.ts";
import type { ToolDef } from "./types.ts";

/** JSON with object keys sorted, so two equal values always serialize the same way. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

const byName = (tools: readonly ToolDef[]): ToolDef[] =>
  [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

/**
 * Replaces the cache when the list differs from it, compared after sorting by name, so repeated
 * listings of an unchanged server never rewrite the row. The cache is stored sorted by name.
 * Throws `not_found` when the connector is gone; callers treat a failure as best-effort.
 */
export async function updateToolCache(
  store: Store,
  orgId: string,
  connectorId: string,
  tools: ToolDef[],
): Promise<void> {
  const connector = await store.connectors.get(orgId, connectorId);
  if (!connector) throw new PlugboardError("not_found", "Connector not found");
  const sorted = byName(tools);
  if (connector.tools && canonical(byName(connector.tools.tools)) === canonical(sorted)) return;
  await store.connectors.update(orgId, connectorId, {
    tools: { tools: sorted, fetchedAt: new Date().toISOString() },
  });
}
