import { describe, expect, test } from "vitest";
import type { PlugboardConfig } from "../config.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import type { CatalogEntry, Context } from "../types.ts";

const ORIGIN = "https://app.example.com";
const member: Context = { userId: "u_member", orgId: "org_a", role: "member" };
const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };

const entry = (id: string, title: string, tags?: string[]): CatalogEntry => ({
  id,
  title,
  description: `${title} server`,
  url: `https://${id}.example/mcp`,
  auth: "oauth",
  ...(tags ? { tags } : {}),
});
const docs = entry("docs", "Docs", ["wiki"]);
const tracker = entry("tracker", "Tracker");

function caps(overrides: Partial<PlugboardConfig> = {}) {
  return plugboard({
    baseURL: ORIGIN,
    secret: "s".repeat(32),
    store: createMemoryStore(),
    getContext: async (req) => {
      const who = req.headers.get("x-test-user");
      return who === "admin" ? admin : who === "member" ? member : null;
    },
    catalog: { add: [docs, tracker] },
    ...overrides,
  });
}

const get = (path: string, user?: string) =>
  new Request(`${ORIGIN}/api/plugboard${path}`, {
    headers: user ? { "x-test-user": user } : {},
  });

describe("caps.api.catalog.list", () => {
  test("lists the catalog, filtered by q", async () => {
    const c = caps();
    expect((await c.api.catalog.list(member)).items.map((e) => e.id)).toEqual(["docs", "tracker"]);
    expect((await c.api.catalog.list(admin, { q: "WIKI" })).items).toEqual([docs]);
  });

  test("checks catalog.read", async () => {
    const c = caps({ authorize: (_ctx, action) => action !== "catalog.read" });
    await expect(c.api.catalog.list(member)).rejects.toMatchObject({
      code: "forbidden",
      details: { action: "catalog.read" },
    });
  });
});

describe("GET /catalog", () => {
  test("answers { items } for members", async () => {
    const res = await caps().handler(get("/catalog?q=track", "member"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [tracker] });
  });

  test("an empty q lists everything", async () => {
    const res = await caps().handler(get("/catalog?q=", "member"));
    expect((await res.json()).items).toHaveLength(2);
  });

  test("needs a context", async () => {
    expect((await caps().handler(get("/catalog"))).status).toBe(401);
  });

  test("disable hides curated entries only, not the host's own", async () => {
    const res = await caps({ catalog: { add: [docs], disable: ["docs"] } }).handler(
      get("/catalog", "member"),
    );
    expect((await res.json()).items).toEqual([docs]);
  });
});
