// Merges the feature modules (contracts.md §5): their routes by the route table, their `api`
// namespaces into `caps.api`. A route or api function that is not the module's own, or that two
// modules both define, throws when `plugboard()` starts.

import type { Api } from "./api.ts";
import { notImplemented } from "./errors.ts";
import type { Module, ModuleDeps, Route } from "./module.ts";
import { type ApiName, type ModuleName, type RouteSpec, routeTable } from "./routes.ts";

type ApiFunction = (...args: never[]) => Promise<unknown>;
type ApiNamespaces = Record<string, Record<string, ApiFunction>>;

export interface Composed {
  /** Module routes by `METHOD path`; each matches a route-table entry of its own module. */
  routes: Map<string, Route>;
  /** Every `caps.api` function of http-api.md §2 except purge; missing ones throw "not implemented". */
  api: Omit<Api, "purge">;
}

const routeKey = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

export function composeModules(
  modules: Readonly<Record<ModuleName, Module>>,
  deps: ModuleDeps,
): Composed {
  const specs = new Map<string, RouteSpec>(routeTable.map((r) => [routeKey(r), r]));
  const apiOwners = new Map<string, ModuleName>(
    routeTable.flatMap((r) => (r.api ? [[r.api, r.module] as const] : [])),
  );

  const routes = new Map<string, Route>();
  const merged: ApiNamespaces = {};

  for (const [name, module] of Object.entries(modules) as [ModuleName, Module][]) {
    for (const route of module.routes) {
      const key = routeKey(route);
      const spec = specs.get(key);
      if (!spec) throw new Error(`module ${name}: ${key} is not in the route table`);
      if (spec.module !== name) {
        throw new Error(`module ${name}: ${key} belongs to module ${spec.module}`);
      }
      if (spec.auth !== route.auth) {
        throw new Error(`module ${name}: ${key} must have auth "${spec.auth}"`);
      }
      if (routes.has(key)) throw new Error(`module ${name}: ${key} is defined twice`);
      routes.set(key, route);
    }

    for (const [ns, fns] of Object.entries(module.api?.(deps) ?? {})) {
      for (const [fn, impl] of Object.entries(fns ?? {})) {
        const apiName = `${ns}.${fn}`;
        const owner = apiOwners.get(apiName);
        if (!owner) throw new Error(`module ${name}: caps.api.${apiName} is not in http-api.md §2`);
        if (owner !== name) {
          throw new Error(`module ${name}: caps.api.${apiName} belongs to module ${owner}`);
        }
        if (typeof impl !== "function") {
          throw new Error(`module ${name}: caps.api.${apiName} must be a function`);
        }
        merged[ns] ??= {};
        const target = merged[ns];
        if (target[fn]) throw new Error(`caps.api.${apiName} is defined twice`);
        target[fn] = impl as ApiFunction;
      }
    }
  }

  // Fill the functions no module provides yet, so caps.api always has the full Api shape.
  for (const apiName of apiOwners.keys() as IterableIterator<ApiName>) {
    const [ns, fn] = apiName.split(".") as [string, string];
    merged[ns] ??= {};
    merged[ns][fn] ??= async () => notImplemented(`caps.api.${apiName}`);
  }

  return { routes, api: merged as unknown as Omit<Api, "purge"> };
}
