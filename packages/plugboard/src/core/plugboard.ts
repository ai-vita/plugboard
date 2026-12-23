// `plugboard(config)` (integration.md §3): validates the config, wires every shared stub of
// contracts.md §5 into `ModuleDeps` and `caps`, merges the feature modules and returns `caps`.

import type { Api } from "./api.ts";
import { loadCatalog } from "./catalog.ts";
import { createCheckedFetch } from "./checked-fetch.ts";
import { type Composed, composeModules } from "./compose.ts";
import type { Caps, PlugboardConfig, ResolvedConfig } from "./config.ts";
import { createCrypto } from "./crypto.ts";
import { createHandler } from "./handler.ts";
import type { Module, ModuleDeps } from "./module.ts";
import { catalogModule } from "./modules/catalog.ts";
import { connectionsModule } from "./modules/connections.ts";
import { connectorsModule } from "./modules/connectors.ts";
import { gatewayModule } from "./modules/gateway.ts";
import { oauthModule } from "./modules/oauth.ts";
import { policyModule } from "./modules/policy.ts";
import { registryModule } from "./modules/registry.ts";
import { skillSourcesModule } from "./modules/skill-sources.ts";
import { skillsModule } from "./modules/skills.ts";
import { tokensModule } from "./modules/tokens.ts";
import { createAuthorize } from "./permissions.ts";
import { resolveConfig } from "./resolve-config.ts";
import type { ModuleName } from "./routes.ts";
import { createRuntime } from "./runtime.ts";
import type { CheckedFetch, Cipher } from "./types.ts";

export const modules: Readonly<Record<ModuleName, Module>> = {
  catalog: catalogModule,
  registry: registryModule,
  connectors: connectorsModule,
  connections: connectionsModule,
  oauth: oauthModule,
  policy: policyModule,
  skills: skillsModule,
  "skill-sources": skillSourcesModule,
  tokens: tokensModule,
  gateway: gatewayModule,
};

/** Builds a value on first use and keeps it. */
function lazy<T>(build: () => T): () => T {
  let made = false;
  let value: T;
  return () => {
    if (!made) {
      value = build();
      made = true;
    }
    return value;
  };
}

/**
 * The shared services of `ModuleDeps`. The catalog is loaded now, so an invalid `config.catalog`
 * fails at startup; the others are built on first use: a module that never needs the cipher or
 * the runtime does not pay for it, and a stub that is not implemented yet only throws where it is
 * actually called.
 */
function createDeps(config: ResolvedConfig): ModuleDeps {
  const cipher = lazy(() => createCrypto(config.secrets));
  const checkedFetch = lazy(() =>
    createCheckedFetch({ allowPrivateNetwork: config.dangerouslyAllowPrivateNetwork }),
  );
  const catalog = loadCatalog(config);
  const crypto: Cipher = {
    encrypt: (plaintext, aad) => cipher().encrypt(plaintext, aad),
    decrypt: (envelope, aad) => cipher().decrypt(envelope, aad),
  };
  const fetch: CheckedFetch = async (input, init) => checkedFetch()(input, init);

  const deps: ModuleDeps = {
    config,
    store: config.store,
    crypto,
    fetch,
    catalog,
    authorize: createAuthorize(config),
    runtime: {
      runtime: async (input) => runtimeApi().runtime(input),
      connect: async (conn) => runtimeApi().connect(conn),
    },
  };
  const runtimeApi = lazy(() => createRuntime(deps));
  return deps;
}

/** `caps.api.purge` (integration.md §7): rows in one store transaction, then each skill's files. */
function createPurge(config: ResolvedConfig): Api["purge"] {
  return async (target) => {
    const { skills } = await config.store.purge(target);
    const errors: unknown[] = [];
    for (const ref of skills) {
      try {
        await config.skillFiles.delete(ref);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `purge deleted the rows but ${errors.length} skill file deletions failed`,
      );
    }
  };
}

/** `plugboard()` with the given modules; tests pass their own. */
export function createCaps(
  input: PlugboardConfig,
  withModules: Readonly<Record<string, Module>> = modules,
): Caps {
  const config = resolveConfig(input);
  const deps = createDeps(config);
  const composed: Composed = composeModules(withModules as Record<ModuleName, Module>, deps);
  const api: Api = { ...composed.api, purge: createPurge(config) };
  const handler = createHandler({ config, deps, routes: composed.routes, api: composed.api });
  return {
    handler,
    handlers: { GET: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler },
    api,
    runtime: deps.runtime.runtime,
    connect: deps.runtime.connect,
    config,
  };
}

/**
 * Validates `config` and returns `caps`: the HTTP handler, `caps.api`, the runtime and the
 * resolved config (integration.md §3). Throws `PlugboardConfigError` on an invalid config.
 */
export function plugboard(config: PlugboardConfig): Caps {
  return createCaps(config);
}
