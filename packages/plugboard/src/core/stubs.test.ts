// The shared files of contracts.md §5 exist with their final signatures. Each owner issue
// replaces a body and deletes its line here.

import { expect, test } from "vitest";
import { loadCatalog } from "./catalog.ts";
import { assertAllowedUrl, createCheckedFetch, redact, validateReturnTo } from "./checked-fetch.ts";
import type { ResolvedConfig } from "./config.ts";
import { createCrypto } from "./crypto.ts";
import { resolveGatewayContext } from "./gateway-context.ts";
import { createMemoryStore } from "./memory-store.ts";
import type { ModuleDeps } from "./module.ts";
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
import { MODULE_NAMES } from "./routes.ts";
import { createRuntime } from "./runtime.ts";
import { updateToolCache } from "./tool-cache.ts";

test("one module per name of the route table, with no routes yet", () => {
  const modules = {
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
  expect(Object.keys(modules).sort()).toEqual([...MODULE_NAMES].sort());
  for (const module of Object.values(modules)) expect(module.routes).toEqual([]);
});

test("unfilled stubs say they are not implemented", async () => {
  const deps = {} as ModuleDeps;
  const notYet = /not implemented yet/;
  expect(() => createCrypto(["s"])).toThrow(notYet);
  expect(() => createCheckedFetch({ allowPrivateNetwork: false })).toThrow(notYet);
  expect(() => assertAllowedUrl("https://x.example", { allowPrivateNetwork: false })).toThrow(
    notYet,
  );
  expect(() => validateReturnTo("/")).toThrow(notYet);
  expect(() => redact("https://x.example")).toThrow(notYet);
  expect(() => loadCatalog({} as ResolvedConfig)).toThrow(notYet);
  expect(() => createRuntime(deps)).toThrow(notYet);
  await expect(updateToolCache(createMemoryStore(), "o", "c", [])).rejects.toThrow(notYet);
  await expect(resolveGatewayContext(new Request("https://x.example"), deps)).rejects.toThrow(
    notYet,
  );
});
