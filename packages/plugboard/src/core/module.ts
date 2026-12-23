// Route modules (contracts.md §5): the handler composes them so parallel issues never edit one
// router file.

import type { Api } from "./api.ts";
import type { ResolvedConfig } from "./config.ts";
import type { Method, RouteAuth } from "./routes.ts";
import type { Store } from "./store.ts";
import type {
  Action,
  CatalogEntry,
  CheckedFetch,
  Context,
  Crypto,
  McpClient,
  ResourceRef,
  Runtime,
  RuntimeConnection,
} from "./types.ts";

export interface Module {
  routes: Route[];
  /**
   * Merged into `caps.api` by namespace; a duplicate key throws. Typed by `Api`, so a module
   * can only contribute functions of http-api.md §2 with their exact signatures.
   */
  api?: { [Namespace in Exclude<keyof Api, "purge">]?: Partial<Api[Namespace]> };
}

export interface RouteInput {
  req: Request;
  params: Record<string, string>;
  /** null for `public` and `token` routes; token routes call resolveGatewayContext. */
  ctx: Context | null;
  deps: ModuleDeps;
}

export interface Route {
  method: Method;
  /** Relative to basePath, with :params and a trailing *wildcard. */
  path: string;
  auth: RouteAuth;
  handle(input: RouteInput): Promise<Response>;
}

export interface RuntimeApi {
  runtime(input: { orgId: string; userId?: string | null }): Promise<Runtime>;
  connect(conn: RuntimeConnection): Promise<McpClient>;
}

/** What every module receives from the core (contracts.md §5). */
export interface ModuleDeps {
  /** With `skillFiles` always resolved. */
  config: ResolvedConfig;
  store: Store;
  crypto: Crypto;
  fetch: CheckedFetch;
  catalog: CatalogEntry[];
  runtime: RuntimeApi;
  /**
   * Throws `forbidden { action }` unless allowed: the integration.md §5 defaults, or
   * `config.authorize` when given, and the "own only" rule either way.
   */
  authorize(ctx: Context, action: Action, resource?: ResourceRef): Promise<void>;
}
