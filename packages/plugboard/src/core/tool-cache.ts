// Owner: the OAuth connect issue (#6). The only writer of `pb_connector.tools` (connections.md §2).

import { notImplemented } from "./errors.ts";
import type { Store } from "./store.ts";
import type { ToolDef } from "./types.ts";

/** Replaces the cache when the list differs from it, compared after sorting by name. */
export async function updateToolCache(
  _store: Store,
  _orgId: string,
  _connectorId: string,
  _tools: ToolDef[],
): Promise<void> {
  notImplemented("updateToolCache");
}
