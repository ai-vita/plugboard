import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { Module } from "./module.ts";
import { MODULE_NAMES, routeTable } from "./routes.ts";
import * as s from "./schemas.ts";

const httpApi = readFileSync(
  new URL("../../../../docs/design/http-api.md", import.meta.url),
  "utf8",
);
const section = (n: number) =>
  httpApi.split(/^## /m).find((part) => part.startsWith(`${n}.`)) ?? "";
const unquote = (cell: string) => cell.trim().replace(/^`|`$/g, "");

/** Rows of the route table in http-api.md §1: method, path, auth, action. */
function documentedRoutes() {
  const rows = section(1)
    .split("\n")
    .filter((line) => /^\| (GET|POST|PUT|PATCH|DELETE) \|/.test(line))
    .map((line) => line.split("|").slice(1, -1));
  const routes = rows.map(([method, path, auth, action]) => ({
    method: (method ?? "").trim(),
    path: unquote(path ?? ""),
    auth: (auth ?? "").trim(),
    action: unquote(action ?? "") === "–" ? null : unquote(action ?? ""),
  }));
  // The PUT client row says "`DELETE` removes it".
  routes.push({
    method: "DELETE",
    path: "/connectors/:id/client",
    auth: "context",
    action: "connector.manage",
  });
  return routes;
}

/** `caps.api` names of http-api.md §2 with the module named in brackets after them. */
function documentedApi() {
  const owners = new Map<string, string>();
  for (const segment of section(2).split(/[;\n]/)) {
    const module = segment.match(/\[([a-z-]+)\]\s*$/)?.[1];
    if (!module) continue;
    for (const [, name] of segment.matchAll(/`([a-z]+\.[A-Za-z]+)`/g))
      owners.set(name as string, module);
  }
  return owners;
}

describe("route table", () => {
  test("has exactly the routes of http-api.md §1", () => {
    const table = routeTable.map((r) => ({
      method: r.method,
      path: r.path,
      auth: r.auth,
      action: r.action,
    }));
    const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
    expect(table.map(key).sort()).toEqual(documentedRoutes().map(key).sort());
    for (const route of documentedRoutes()) {
      expect(
        table.find((r) => key(r) === key(route)),
        key(route),
      ).toEqual(route);
    }
  });

  test("has the caps.api names and owning modules of http-api.md §2", () => {
    const owners = documentedApi();
    expect(owners.size).toBeGreaterThan(20);
    const tableApi = routeTable.filter((r) => r.api !== null);
    expect(tableApi.map((r) => r.api).sort()).toEqual([...owners.keys()].sort());
    for (const route of tableApi)
      expect(route.module, route.api ?? "").toBe(owners.get(route.api ?? ""));
  });

  test("method and path pairs and api names are unique", () => {
    const pairs = routeTable.map((r) => `${r.method} ${r.path}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    const names = routeTable.flatMap((r) => (r.api ? [r.api] : []));
    expect(new Set(names).size).toBe(names.length);
  });

  test("every module is one of contracts.md §5, and each has its file", async () => {
    for (const route of routeTable) expect(MODULE_NAMES).toContain(route.module);
    for (const name of MODULE_NAMES) {
      const file = (await import(`./modules/${name}.ts`)) as Record<string, Module>;
      const exported = Object.values(file);
      expect(exported, name).toHaveLength(1);
      expect(Array.isArray(exported[0]?.routes), name).toBe(true);
    }
  });

  test("params schemas name exactly the path's parameters", () => {
    for (const route of routeTable) {
      const names = [...route.path.matchAll(/[:*]([a-z]+)/gi)].map((m) => m[1]).sort();
      const params =
        "params" in route ? Object.keys((route.params as { shape: object }).shape).sort() : [];
      expect(params, `${route.method} ${route.path}`).toEqual(names);
    }
  });

  test("only token routes and the OAuth endpoints skip the context", () => {
    for (const route of routeTable) {
      if (route.auth !== "context") expect(route.action).toBeNull();
      else expect(route.action).not.toBeNull();
    }
  });
});

describe("schemas", () => {
  const connection = {
    id: "cnx_1",
    scope: "personal",
    status: "active",
    authType: "oauth",
    accountLabel: "a@example.com",
    expiresAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
  };

  test("a ConnectorView round-trips", () => {
    const view = {
      id: "con_1",
      slug: "notion",
      title: "Notion",
      description: null,
      iconUrl: null,
      source: "curated",
      catalogId: "notion",
      url: "https://mcp.notion.com/mcp",
      sharing: "both",
      enabled: true,
      headers: null,
      policy: { default: "ask", tools: { search: "allow" } },
      client: null,
      shared: null,
      personal: connection,
      toolsFetchedAt: null,
    };
    expect(s.connectorViewSchema.parse(view)).toEqual(view);
  });

  test("policies reject unknown keys and tiers", () => {
    expect(s.policySchema.safeParse({ default: "deny" }).success).toBe(false);
    expect(s.policySchema.safeParse({ defaults: "ask" }).success).toBe(false);
    expect(s.policySchema.parse({ gatewayAsk: "hide" })).toEqual({ gatewayAsk: "hide" });
  });

  test("the three forms of POST /connectors", () => {
    expect(s.createConnectorBody.safeParse({ catalogId: "notion" }).success).toBe(true);
    expect(
      s.createConnectorBody.safeParse({
        url: "https://mcp.example.com/mcp",
        title: "Example",
        slug: "ex",
      }).success,
    ).toBe(true);
    expect(
      s.createConnectorBody.safeParse({ url: "https://x.example", title: "X", slug: "Bad Slug" })
        .success,
    ).toBe(false);
    expect(
      s.createConnectorBody.safeParse({ catalogId: "notion", url: "https://x.example" }).success,
    ).toBe(false);
  });

  test("catalog entries need an http(s) URL and a slug id", () => {
    const entry = {
      id: "linear",
      title: "Linear",
      description: "",
      url: "https://mcp.linear.app/mcp",
      auth: "oauth",
    };
    expect(s.catalogEntrySchema.safeParse(entry).success).toBe(true);
    expect(
      s.catalogEntrySchema.safeParse({ ...entry, url: "http://127.0.0.1:4000/mcp" }).success,
    ).toBe(true);
    expect(s.catalogEntrySchema.safeParse({ ...entry, url: "ftp://x.example/mcp" }).success).toBe(
      false,
    );
    expect(s.catalogEntrySchema.safeParse({ ...entry, id: "Linear" }).success).toBe(false);
  });

  test("skill install takes a repo or a GitHub URL", () => {
    expect(
      s.installSkillBody.safeParse({ scope: "org", repo: "anthropics/skills", path: "pdf" })
        .success,
    ).toBe(true);
    expect(
      s.installSkillBody.safeParse({ scope: "personal", url: "https://github.com/o/r" }).success,
    ).toBe(true);
    expect(s.installSkillBody.safeParse({ scope: "team", repo: "o/r" }).success).toBe(false);
    expect(s.installSkillBody.safeParse({ scope: "org", repo: "no-slash" }).success).toBe(false);
    expect(s.installSkillBody.safeParse({ scope: "org", repo: "o/r/extra" }).success).toBe(false);
  });

  test("tool listing accepts refresh=0 and =1; tokens expire within ten years", () => {
    expect(s.toolsQuery.safeParse({ refresh: "0" }).success).toBe(true);
    expect(s.toolsQuery.safeParse({ refresh: "yes" }).success).toBe(false);
    expect(s.toolsQuery.parse({ refresh: "1" })).toEqual({ refresh: true });
    expect(s.toolsQuery.parse({})).toEqual({ refresh: false });
    expect(s.createTokenBody.safeParse({ name: "x", expiresInDays: 3650 }).success).toBe(true);
    expect(s.createTokenBody.safeParse({ name: "x", expiresInDays: 1e12 }).success).toBe(false);
  });
});
