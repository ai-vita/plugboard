import { describe, expect, test } from "vitest";
import { composeModules } from "./compose.ts";
import type { Module, ModuleDeps, Route } from "./module.ts";
import { MODULE_NAMES, type ModuleName } from "./routes.ts";

const deps = { marker: "deps" } as unknown as ModuleDeps;
const empty = () =>
  Object.fromEntries(MODULE_NAMES.map((n) => [n, { routes: [] as Route[] }])) as unknown as Record<
    ModuleName,
    Module
  >;
const route = (method: Route["method"], path: string, auth: Route["auth"]): Route => ({
  method,
  path,
  auth,
  handle: async () => new Response(null, { status: 204 }),
});

describe("composeModules", () => {
  test("collects module routes by method and path", () => {
    const mcp = route("POST", "/mcp", "token");
    const { routes } = composeModules({ ...empty(), gateway: { routes: [mcp] } }, deps);
    expect(routes.get("POST /mcp")).toBe(mcp);
    expect(routes.size).toBe(1);
  });

  test("calls each api factory with the deps and merges namespaces across modules", async () => {
    let seen: unknown;
    const list = async () => ({ items: [] });
    const setPolicy = async () => ({});
    const { api } = composeModules(
      {
        ...empty(),
        connectors: {
          routes: [],
          api: (d) => {
            seen = d;
            return { connectors: { list } };
          },
        },
        policy: { routes: [], api: () => ({ connectors: { setPolicy } }) },
      },
      deps,
    );
    expect(seen).toBe(deps);
    expect(api.connectors.list).toBe(list);
    expect(api.connectors.setPolicy).toBe(setPolicy);
  });

  test("every other api function exists and rejects as not implemented", async () => {
    const { api } = composeModules(empty(), deps);
    expect(Object.keys(api).sort()).toEqual(
      ["catalog", "connections", "connectors", "registry", "skills", "tokens"].sort(),
    );
    expect(Object.keys(api.skills)).toHaveLength(13);
    await expect(api.tokens.list({ userId: "u", orgId: "o", role: "admin" })).rejects.toThrow(
      /caps\.api\.tokens\.list is not implemented yet/,
    );
  });

  test.each<[string, Partial<Record<ModuleName, Module>>, RegExp]>([
    [
      "a route outside the table",
      { gateway: { routes: [route("GET", "/nope", "token")] } },
      /not in the route table/,
    ],
    [
      "another module's route",
      { skills: { routes: [route("POST", "/mcp", "token")] } },
      /belongs to module gateway/,
    ],
    [
      "the wrong auth",
      { gateway: { routes: [route("POST", "/mcp", "public")] } },
      /must have auth "token"/,
    ],
    [
      "a route defined twice",
      { gateway: { routes: [route("POST", "/mcp", "token"), route("POST", "/mcp", "token")] } },
      /defined twice/,
    ],
    [
      "an api function outside http-api.md §2",
      {
        connectors: { routes: [], api: () => ({ connectors: { nope: async () => {} } }) as never },
      },
      /not in http-api.md/,
    ],
    [
      "another module's api function",
      { connectors: { routes: [], api: () => ({ connectors: { setPolicy: async () => ({}) } }) } },
      /belongs to module policy/,
    ],
    [
      "purge",
      { connectors: { routes: [], api: () => ({ purge: { x: async () => {} } }) as never } },
      /not in http-api.md/,
    ],
    [
      "a non-function",
      { catalog: { routes: [], api: () => ({ catalog: { list: "x" } }) as never } },
      /must be a function/,
    ],
  ])("throws on %s", (_name, overrides, message) => {
    expect(() => composeModules({ ...empty(), ...overrides }, deps)).toThrow(message);
  });
});
