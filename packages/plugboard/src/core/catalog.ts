// Owner: the catalog issue (#13). Curated entries plus the host's add, override and disable.

import type { ResolvedConfig } from "./config.ts";
import { notImplemented } from "./errors.ts";
import type { CatalogEntry } from "./types.ts";

export function loadCatalog(_config: ResolvedConfig): CatalogEntry[] {
  return notImplemented("loadCatalog");
}
