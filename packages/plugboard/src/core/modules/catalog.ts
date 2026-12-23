// Owner: #13 (the catalog). Implements the routes of the route table whose module is "catalog".
// `GET /catalog` needs no route of its own: the handler wraps `caps.api.catalog.list`.

import { searchCatalog } from "../catalog.ts";
import type { Module } from "../module.ts";

export const catalogModule: Module = {
  routes: [],
  api: (deps) => ({
    catalog: {
      async list(ctx, input) {
        await deps.authorize(ctx, "catalog.read");
        return { items: searchCatalog(deps.catalog, input?.q) };
      },
    },
  }),
};
