import { describe, expect, test, vi } from "vitest";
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

// A fixture curated catalog, so these tests do not change when #36 fills catalog.json.
const { curated } = vi.hoisted(() => ({
  curated: {
    id: "curated",
    title: "Curated",
    description: "Curated server",
    url: "https://curated.example/mcp",
    auth: "none",
  } as const,
}));
vi.mock("../catalog.json", () => ({ default: [curated] }));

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

const ids = (items: CatalogEntry[]) => items.map((e) => e.id);

describe("caps.api.catalog.list", () => {
  test("lists curated then host entries, filtered by q", async () => {
    const c = caps();
    expect(ids((await c.api.catalog.list(member)).items)).toEqual(["curated", "docs", "tracker"]);
    expect((await c.api.catalog.list(admin, { q: "WIKI" })).items).toEqual([docs]);
  });

  test("checks catalog.read", async () => {
    const c = caps({ authorize: (_ctx, action) => action !== "catalog.read" });
    await expect(c.api.catalog.list(member)).rejects.toMatchObject({
      code: "forbidden",
      details: { action: "catalog.read" },
    });
  });

  test("returns copies the caller may change", async () => {
    const c = caps();
    const [first] = (await c.api.catalog.list(member)).items;
    if (first) first.title = "changed";
    expect((await c.api.catalog.list(member)).items[0]?.title).toBe("Curated");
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
    expect(ids((await res.json()).items)).toEqual(["curated", "docs", "tracker"]);
  });

  test("needs a context", async () => {
    expect((await caps().handler(get("/catalog"))).status).toBe(401);
  });

  test("serves overrides and leaves out disabled curated entries", async () => {
    const overridden = await caps({
      catalog: { override: { curated: { title: "Renamed" } } },
    }).handler(get("/catalog", "member"));
    expect((await overridden.json()).items).toEqual([{ ...curated, title: "Renamed" }]);

    const disabled = await caps({
      catalog: { add: [docs], disable: ["curated", "docs"] },
    }).handler(get("/catalog", "member"));
    // disable hides curated entries only; the host leaves its own out of add.
    expect((await disabled.json()).items).toEqual([docs]);
  });
});
