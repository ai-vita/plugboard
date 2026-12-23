import { describe, expect, test, vi } from "vitest";
import type { PlugboardConfig } from "../config.ts";
import { createCrypto } from "../crypto.ts";
import { aad, decryptJson, encryptJson } from "../encrypted.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import type { Store } from "../store.ts";
import { connectionRow } from "../testing/store-contract.ts";
import type {
  CatalogEntry,
  ConnectionSecrets,
  ConnectorClient,
  Context,
  Encrypted,
} from "../types.ts";
import type { ConnectorView, RegistryResult } from "../views.ts";

const ORIGIN = "https://app.example.com";
const SECRET = "s".repeat(32);
/** The same cipher `plugboard()` builds from SECRET, for writing and checking envelopes. */
const cipher = createCrypto([SECRET]);
const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };
const member: Context = { userId: "u_member", orgId: "org_a", role: "member" };
const other: Context = { userId: "u_other", orgId: "org_a", role: "member" };
const elsewhere: Context = { userId: "u_admin_b", orgId: "org_b", role: "admin" };
const users: Record<string, Context> = { admin, member, other, elsewhere };

// A fixture curated catalog, so these tests do not change when #36 fills catalog.json.
const { curated } = vi.hoisted(() => ({
  curated: {
    id: "tracker",
    title: "Tracker",
    description: "Issue tracker",
    url: "https://mcp.tracker.example/mcp",
    iconUrl: "https://tracker.example/icon.png",
    auth: "headers",
    headers: [{ name: "Authorization", value: "Bearer {api_key}", variables: { api_key: {} } }],
    sharing: "personal",
    tags: ["issues"],
  } as const,
}));
vi.mock("../catalog.json", () => ({ default: [curated] }));

const docs: CatalogEntry = {
  id: "docs",
  title: "Docs",
  description: "Team wiki",
  url: "https://docs.example/mcp",
  auth: "oauth",
};

const registryResult: RegistryResult = {
  name: "io.example/search",
  title: "Example Search",
  description: "Searches things",
  url: "https://search.example/mcp",
  headers: [{ name: "X-Api-Key", isSecret: true }],
  repositoryUrl: "https://github.com/example/search",
  verified: false,
};

function setup(overrides: Partial<PlugboardConfig> = {}) {
  const store: Store = overrides.store ?? createMemoryStore();
  const caps = plugboard({
    baseURL: ORIGIN,
    secret: SECRET,
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    catalog: { add: [docs] },
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
  return { caps, store };
}

function request(
  path: string,
  opts: { method?: string; user?: string; json?: unknown } = {},
): Request {
  const headers = new Headers({ origin: ORIGIN });
  if (opts.user) headers.set("x-test-user", opts.user);
  if (opts.json !== undefined) headers.set("content-type", "application/json");
  return new Request(`${ORIGIN}/api/plugboard${path}`, {
    method: opts.method ?? "GET",
    headers,
    ...(opts.json === undefined ? {} : { body: JSON.stringify(opts.json) }),
  });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; details?: Record<string, unknown> } })
    .error;
}

const custom = (title: string, extra: Record<string, unknown> = {}) => ({
  url: `https://${title.toLowerCase().replace(/\W+/g, "-")}.example/mcp`,
  title,
  ...extra,
});

describe("POST /connectors", () => {
  test("installs a curated entry with its catalog id as the slug", async () => {
    const { caps, store } = setup();
    const res = await caps.handler(
      request("/connectors", { method: "POST", user: "admin", json: { catalogId: "tracker" } }),
    );
    expect(res.status).toBe(200);
    const view = (await res.json()) as ConnectorView;
    expect(view).toEqual({
      id: expect.stringMatching(/^con_/),
      slug: "tracker",
      title: "Tracker",
      description: "Issue tracker",
      iconUrl: "https://tracker.example/icon.png",
      source: "curated",
      catalogId: "tracker",
      url: "https://mcp.tracker.example/mcp",
      sharing: "personal",
      enabled: true,
      headers: curated.headers,
      policy: {},
      client: null,
      shared: null,
      personal: null,
      toolsFetchedAt: null,
    });
    // Installing stores the row only (catalog.md §2).
    const [row] = await store.connectors.list("org_a");
    expect(row).toMatchObject({ createdBy: "u_admin", tools: null, client: null });
  });

  test("installs a host catalog entry, defaulting sharing to both", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    expect(view).toMatchObject({ slug: "docs", source: "curated", sharing: "both", headers: null });
  });

  test("an unknown or disabled catalog id is a validation error", async () => {
    const { caps } = setup({ catalog: { disable: ["tracker"] } });
    for (const catalogId of ["nope", "tracker"]) {
      await expect(caps.api.connectors.create(admin, { catalogId })).rejects.toMatchObject({
        code: "validation",
        details: { issues: [{ path: ["catalogId"], code: "unknown_catalog_id" }] },
      });
    }
  });

  test("installs a registry result as an unverified registry connector", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, { registry: registryResult });
    expect(view).toMatchObject({
      slug: "example-search",
      title: "Example Search",
      description: "Searches things",
      source: "registry",
      catalogId: null,
      url: "https://search.example/mcp",
      sharing: "both",
      headers: registryResult.headers,
    });
  });

  test("a registry result without a title takes its name", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, {
      registry: { ...registryResult, title: null, name: "io.github.acme/Big Tool" },
    });
    expect(view).toMatchObject({
      title: "io.github.acme/Big Tool",
      slug: "io-github-acme-big-tool",
    });
  });

  test("registry installs are refused when the registry is turned off", async () => {
    const { caps } = setup({ registry: { enabled: false } });
    await expect(
      caps.api.connectors.create(admin, { registry: registryResult }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  test("installs a custom URL with its options", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, {
      url: "https://mcp.acme.example/v1/mcp?team=7",
      title: "Acme Internal",
      slug: "acme",
      sharing: "shared",
      headers: [{ name: "X-Key" }],
    });
    expect(view).toMatchObject({
      slug: "acme",
      title: "Acme Internal",
      description: null,
      source: "custom",
      url: "https://mcp.acme.example/v1/mcp?team=7",
      sharing: "shared",
      headers: [{ name: "X-Key" }],
    });
  });

  test("default slugs come from the title and get clash suffixes", async () => {
    const { caps } = setup();
    const slugs: string[] = [];
    for (let i = 0; i < 3; i++) {
      slugs.push((await caps.api.connectors.create(admin, custom("My Server!"))).slug);
    }
    expect(slugs).toEqual(["my-server", "my-server-2", "my-server-3"]);
    // The catalog id is the default slug too, and clashes the same way.
    expect((await caps.api.connectors.create(admin, { catalogId: "docs" })).slug).toBe("docs");
    expect((await caps.api.connectors.create(admin, { catalogId: "docs" })).slug).toBe("docs-2");
    // A long title is cut to 24 characters, and the suffix still fits.
    const long = "A very long connector title indeed";
    expect((await caps.api.connectors.create(admin, custom(long))).slug).toBe(
      "a-very-long-connector-ti",
    );
    expect((await caps.api.connectors.create(admin, custom(long))).slug).toBe(
      "a-very-long-connector-2",
    );
    // A title with no letters or digits falls back to "connector".
    expect((await caps.api.connectors.create(admin, custom("!!!"))).slug).toBe("connector");
  });

  test("slugs are unique per organization only", async () => {
    const { caps } = setup();
    await caps.api.connectors.create(admin, { catalogId: "docs" });
    expect((await caps.api.connectors.create(elsewhere, { catalogId: "docs" })).slug).toBe("docs");
  });

  test("a taken explicit slug is a conflict, never renamed", async () => {
    const { caps } = setup();
    await caps.api.connectors.create(admin, custom("One", { slug: "acme" }));
    const res = await caps.handler(
      request("/connectors", {
        method: "POST",
        user: "admin",
        json: custom("Two", { slug: "acme" }),
      }),
    );
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatchObject({ code: "conflict", details: { field: "slug" } });
  });

  test("an invalid explicit slug is a validation error", async () => {
    const { caps } = setup();
    for (const slug of ["Acme", "1acme", "a".repeat(25), "ac_me"]) {
      const res = await caps.handler(
        request("/connectors", { method: "POST", user: "admin", json: custom("X", { slug }) }),
      );
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe("validation");
    }
  });

  test("chooses the default slug again when a concurrent install took it", async () => {
    const memory = createMemoryStore();
    let raced = false;
    const store: Store = {
      ...memory,
      connectors: {
        ...memory.connectors,
        async create(row) {
          if (!raced) {
            raced = true;
            // Another install creates the same slug between the list and this create.
            await memory.connectors.create({ ...row, title: "Racer" });
          }
          return memory.connectors.create(row);
        },
      },
    };
    const { caps } = setup({ store });
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    expect(view.slug).toBe("docs-2");
  });

  test("an input that matches no create shape is a validation error", async () => {
    const { caps } = setup();
    for (const json of [{}, { catalogId: "docs", title: "x" }, { url: "https://a.example" }]) {
      const res = await caps.handler(
        request("/connectors", { method: "POST", user: "admin", json }),
      );
      expect(res.status).toBe(400);
    }
  });
});

describe("URL policy", () => {
  const strict = () => setup({ dangerouslyAllowPrivateNetwork: false });

  test.each([
    ["http", "http://mcp.example.com/mcp"],
    ["loopback name", "https://localhost/mcp"],
    ["loopback address", "https://127.0.0.1/mcp"],
    ["private address", "https://10.1.2.3/mcp"],
    ["link-local metadata", "https://169.254.169.254/latest"],
    ["unique-local IPv6", "https://[fd00::1]/mcp"],
    ["userinfo", "https://user:pw@mcp.example.com/mcp"],
  ])("refuses a custom %s URL with blocked_url", async (_name, url) => {
    const { caps, store } = strict();
    const res = await caps.handler(
      request("/connectors", { method: "POST", user: "admin", json: { url, title: "Bad" } }),
    );
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(error.code).toBe("blocked_url");
    // The URL in the error is redacted.
    expect(JSON.stringify(error)).not.toContain("pw@");
    expect(await store.connectors.list("org_a")).toEqual([]);
  });

  test("refuses registry results with a private URL", async () => {
    const { caps } = strict();
    await expect(
      caps.api.connectors.create(admin, {
        registry: { ...registryResult, url: "https://192.168.0.10/mcp" },
      }),
    ).rejects.toMatchObject({ code: "blocked_url" });
  });

  test("accepts a public https URL", async () => {
    const { caps } = strict();
    const view = await caps.api.connectors.create(admin, custom("Fine"));
    expect(view.url).toBe("https://fine.example/mcp");
  });
});

describe("sharing and connectionModes", () => {
  const sharedOnly = () => setup({ connectionModes: { personal: false } });

  test("an explicit sharing the host turns off is refused on create and update", async () => {
    const { caps } = sharedOnly();
    await expect(
      caps.api.connectors.create(admin, custom("P", { sharing: "personal" })),
    ).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ path: ["sharing"], code: "sharing_not_allowed" }] },
    });
    const view = await caps.api.connectors.create(admin, custom("S", { sharing: "shared" }));
    await expect(
      caps.api.connectors.update(admin, { id: view.id, sharing: "personal" }),
    ).rejects.toMatchObject({ code: "validation" });
    // "both" leaves the shared scope, which the host allows.
    expect(
      (await caps.api.connectors.update(admin, { id: view.id, sharing: "both" })).sharing,
    ).toBe("both");
  });

  test("a suggested sharing the host turns off falls back to the allowed scope", async () => {
    const { caps } = sharedOnly();
    // The curated entry suggests "personal".
    expect((await caps.api.connectors.create(admin, { catalogId: "tracker" })).sharing).toBe(
      "shared",
    );
    const personalOnly = setup({ connectionModes: { shared: false } }).caps;
    expect(
      (await personalOnly.api.connectors.create(admin, { catalogId: "tracker" })).sharing,
    ).toBe("personal");
    expect((await personalOnly.api.connectors.create(admin, custom("X"))).sharing).toBe("both");
  });
});

describe("reading connectors", () => {
  async function seeded() {
    const ctx = setup();
    const { caps, store } = ctx;
    // Install "zeta" first, a millisecond earlier: the list follows install time, not slugs.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T10:00:00Z") });
    const a = await caps.api.connectors.create(admin, custom("Zeta"));
    vi.setSystemTime(new Date("2026-12-23T10:00:00.001Z"));
    const b = await caps.api.connectors.create(admin, { catalogId: "docs" });
    vi.useRealTimers();
    const secrets = (connectionId: string) =>
      encryptJson<ConnectionSecrets>(
        cipher,
        { headers: { Authorization: "Bearer SECRET-VALUE" } },
        aad.connectionSecrets(connectionId),
      );
    const shared = await store.connections.upsertPending(connectionRow(a.id));
    await store.connections.update("org_a", shared.id, {
      status: "active",
      authType: "headers",
      secrets: secrets(shared.id),
      accountLabel: "team@example.com",
      expiresAt: new Date("2027-01-01T00:00:00Z"),
    });
    const mine = await store.connections.upsertPending(
      connectionRow(a.id, { ownerUserId: "u_member", createdBy: "u_member" }),
    );
    const theirs = await store.connections.upsertPending(
      connectionRow(a.id, { ownerUserId: "u_other", createdBy: "u_other" }),
    );
    await store.connections.update("org_a", theirs.id, { secrets: secrets(theirs.id) });
    return { ...ctx, a, b, shared, mine, theirs };
  }

  test("lists in install order with the shared and the caller's personal connection", async () => {
    const { caps, a, b, shared, mine } = await seeded();
    const res = await caps.handler(request("/connectors", { user: "member" }));
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: ConnectorView[] };
    expect(items.map((c) => c.id)).toEqual([a.id, b.id]);
    expect(items[0]?.shared).toEqual({
      id: shared.id,
      scope: "shared",
      status: "active",
      authType: "headers",
      accountLabel: "team@example.com",
      expiresAt: "2027-01-01T00:00:00.000Z",
      updatedAt: expect.any(String),
    });
    expect(items[0]?.personal).toMatchObject({ id: mine.id, scope: "personal", status: "pending" });
    expect(items[1]).toMatchObject({ shared: null, personal: null });
  });

  test("never shows another member's personal connection", async () => {
    const { caps, a, theirs } = await seeded();
    const forAdmin = await caps.api.connectors.get(admin, { id: a.id });
    expect(forAdmin.personal).toBeNull();
    const forOther = await caps.api.connectors.get(other, { id: a.id });
    expect(forOther.personal?.id).toBe(theirs.id);
  });

  test("GET /connectors/:id answers one view, and 404 outside the organization", async () => {
    const { caps, a } = await seeded();
    const res = await caps.handler(request(`/connectors/${a.id}`, { user: "member" }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as ConnectorView).slug).toBe("zeta");
    expect(
      (await caps.handler(request("/connectors/con_missing", { user: "member" }))).status,
    ).toBe(404);
    const foreign = await caps.handler(request(`/connectors/${a.id}`, { user: "elsewhere" }));
    expect(foreign.status).toBe(404);
    expect((await caps.api.connectors.list(elsewhere)).items).toEqual([]);
  });

  test("views never contain secrets", async () => {
    const { caps, a } = await seeded();
    await caps.api.connectors.setClient(admin, {
      id: a.id,
      issuer: "https://auth.docs.example",
      clientId: "client-123",
      clientSecret: "CLIENT-SECRET",
    });
    for (const user of ["admin", "member", "other"]) {
      const list = await (await caps.handler(request("/connectors", { user }))).text();
      const one = await (await caps.handler(request(`/connectors/${a.id}`, { user }))).text();
      const ctx = users[user] as Context;
      const fromApi = [
        JSON.stringify(await caps.api.connectors.list(ctx)),
        JSON.stringify(await caps.api.connectors.get(ctx, { id: a.id })),
      ];
      for (const body of [list, one, ...fromApi]) {
        expect(body).not.toContain("SECRET-VALUE");
        expect(body).not.toContain("CLIENT-SECRET");
        expect(body).not.toContain("secrets");
        expect(body).not.toContain("pb1.");
      }
    }
  });

  test("needs a context", async () => {
    const { caps } = setup();
    expect((await caps.handler(request("/connectors"))).status).toBe(401);
  });

  test("checks connector.read", async () => {
    const { caps } = setup({ authorize: (_ctx, action) => action !== "connector.read" });
    await expect(caps.api.connectors.list(member)).rejects.toMatchObject({
      code: "forbidden",
      details: { action: "connector.read" },
    });
    await expect(caps.api.connectors.get(member, { id: "con_x" })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("managing connectors", () => {
  test("members cannot create, update, delete or set the client", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    const attempts: [string, string, unknown][] = [
      ["POST", "/connectors", { catalogId: "docs" }],
      ["PATCH", `/connectors/${view.id}`, { title: "Mine" }],
      ["DELETE", `/connectors/${view.id}`, undefined],
      ["PUT", `/connectors/${view.id}/client`, { issuer: "https://i.example", clientId: "c" }],
      ["DELETE", `/connectors/${view.id}/client`, undefined],
    ];
    for (const [method, path, json] of attempts) {
      const res = await caps.handler(request(path, { method, user: "member", json }));
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await errorOf(res)).details).toEqual({ action: "connector.manage" });
    }
    expect((await caps.api.connectors.list(admin)).items).toHaveLength(1);
    expect((await caps.api.connectors.get(admin, { id: view.id })).title).toBe("Docs");
  });

  test("a host authorize rule can let members manage, and then shows them the client", async () => {
    const { caps } = setup({ authorize: () => true });
    const view = await caps.api.connectors.create(member, { catalogId: "docs" });
    await caps.api.connectors.setClient(member, {
      id: view.id,
      issuer: "https://i.example",
      clientId: "c1",
    });
    expect((await caps.api.connectors.get(member, { id: view.id })).client).toEqual({
      issuer: "https://i.example",
      clientId: "c1",
    });
  });

  test("PATCH changes the given fields and nothing else", async () => {
    const { caps, store } = setup();
    const view = await caps.api.connectors.create(
      admin,
      custom("Alpha", { headers: [{ name: "X" }] }),
    );
    const res = await caps.handler(
      request(`/connectors/${view.id}`, {
        method: "PATCH",
        user: "admin",
        json: { title: "Renamed", slug: "renamed", description: "About it", enabled: false },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      title: "Renamed",
      slug: "renamed",
      description: "About it",
      enabled: false,
      url: view.url,
      headers: [{ name: "X" }],
      sharing: "both",
    });
    const cleared = await caps.api.connectors.update(admin, {
      id: view.id,
      description: null,
      headers: null,
    });
    expect(cleared).toMatchObject({ description: null, headers: null, title: "Renamed" });
    // An empty patch changes nothing and still answers the view.
    const before = await store.connectors.get("org_a", view.id);
    expect(await caps.api.connectors.update(admin, { id: view.id })).toMatchObject({
      slug: "renamed",
    });
    expect((await store.connectors.get("org_a", view.id))?.updatedAt).toEqual(before?.updatedAt);
  });

  test("PATCH refuses a taken slug, unknown keys and the URL", async () => {
    const { caps } = setup();
    await caps.api.connectors.create(admin, custom("One", { slug: "one" }));
    const two = await caps.api.connectors.create(admin, custom("Two", { slug: "two" }));
    const taken = await caps.handler(
      request(`/connectors/${two.id}`, { method: "PATCH", user: "admin", json: { slug: "one" } }),
    );
    expect(taken.status).toBe(409);
    expect(await errorOf(taken)).toMatchObject({ code: "conflict", details: { field: "slug" } });
    for (const json of [{ url: "https://other.example/mcp" }, { source: "curated" }]) {
      const res = await caps.handler(
        request(`/connectors/${two.id}`, { method: "PATCH", user: "admin", json }),
      );
      expect(res.status).toBe(400);
    }
    // Keeping its own slug is not a clash.
    expect((await caps.api.connectors.update(admin, { id: two.id, slug: "two" })).slug).toBe("two");
  });

  test("PATCH and DELETE of a missing or foreign connector are not_found", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    await expect(
      caps.api.connectors.update(elsewhere, { id: view.id, title: "x" }),
    ).rejects.toMatchObject({ code: "not_found" });
    const res = await caps.handler(
      request(`/connectors/${view.id}`, { method: "DELETE", user: "elsewhere" }),
    );
    expect(res.status).toBe(404);
    expect((await caps.api.connectors.get(admin, { id: view.id })).id).toBe(view.id);
  });

  test("DELETE removes the connector and its connections", async () => {
    const { caps, store } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    await store.connections.upsertPending(connectionRow(view.id));
    await store.connections.upsertPending(connectionRow(view.id, { ownerUserId: "u_member" }));
    const res = await caps.handler(
      request(`/connectors/${view.id}`, { method: "DELETE", user: "admin" }),
    );
    expect(res.status).toBe(204);
    expect(await store.connectors.get("org_a", view.id)).toBeNull();
    expect(await store.connections.listByConnector("org_a", view.id)).toEqual([]);
    expect((await caps.handler(request(`/connectors/${view.id}`, { user: "admin" }))).status).toBe(
      404,
    );
  });
});

describe("the pre-registered client", () => {
  test("PUT stores it encrypted; admins see issuer and id, members see null", async () => {
    const { caps, store } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    const res = await caps.handler(
      request(`/connectors/${view.id}/client`, {
        method: "PUT",
        user: "admin",
        json: { issuer: "https://auth.docs.example", clientId: "cid", clientSecret: "csecret" },
      }),
    );
    expect(res.status).toBe(204);
    const row = await store.connectors.get("org_a", view.id);
    expect(row?.client).toMatch(/^pb1\./);
    expect(row?.client).not.toContain("csecret");
    // Bound to this connector's row (auth.md §3.1).
    expect(
      decryptJson(cipher, row?.client as Encrypted<ConnectorClient>, aad.connectorClient(view.id)),
    ).toEqual({ issuer: "https://auth.docs.example", clientId: "cid", clientSecret: "csecret" });

    expect((await caps.api.connectors.get(admin, { id: view.id })).client).toEqual({
      issuer: "https://auth.docs.example",
      clientId: "cid",
    });
    expect((await caps.api.connectors.list(admin)).items[0]?.client).toEqual({
      issuer: "https://auth.docs.example",
      clientId: "cid",
    });
    expect((await caps.api.connectors.get(member, { id: view.id })).client).toBeNull();
    expect((await caps.api.connectors.list(member)).items[0]?.client).toBeNull();
  });

  test("PUT replaces the client, and a client without a secret stores none", async () => {
    const { caps, store } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    await caps.api.connectors.setClient(admin, {
      id: view.id,
      issuer: "https://a.example",
      clientId: "one",
      clientSecret: "s1",
    });
    await caps.api.connectors.setClient(admin, {
      id: view.id,
      issuer: "https://b.example",
      clientId: "two",
    });
    const row = await store.connectors.get("org_a", view.id);
    expect(
      decryptJson(cipher, row?.client as Encrypted<ConnectorClient>, aad.connectorClient(view.id)),
    ).toEqual({ issuer: "https://b.example", clientId: "two" });
  });

  test("DELETE removes it", async () => {
    const { caps, store } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    await caps.api.connectors.setClient(admin, {
      id: view.id,
      issuer: "https://a.example",
      clientId: "one",
    });
    const res = await caps.handler(
      request(`/connectors/${view.id}/client`, { method: "DELETE", user: "admin" }),
    );
    expect(res.status).toBe(204);
    expect((await store.connectors.get("org_a", view.id))?.client).toBeNull();
    expect((await caps.api.connectors.get(admin, { id: view.id })).client).toBeNull();
  });

  test("PUT validates its body and needs an existing connector", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, { catalogId: "docs" });
    for (const json of [{ issuer: "https://a.example" }, { issuer: "", clientId: "c" }]) {
      const res = await caps.handler(
        request(`/connectors/${view.id}/client`, { method: "PUT", user: "admin", json }),
      );
      expect(res.status).toBe(400);
    }
    const missing = await caps.handler(
      request("/connectors/con_missing/client", {
        method: "PUT",
        user: "admin",
        json: { issuer: "https://a.example", clientId: "c" },
      }),
    );
    expect(missing.status).toBe(404);
    await expect(
      caps.api.connectors.deleteClient(elsewhere, { id: view.id }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("checks on what is stored", () => {
  test("refuses bad header declarations from every source, with every issue", async () => {
    const { caps } = setup();
    const res = await caps.handler(
      request("/connectors", {
        method: "POST",
        user: "admin",
        json: custom("Bad", {
          headers: [
            { name: "Bad Name" },
            { name: "X\r\nInjected" },
            { name: "Content-Type" },
            { name: "Mcp-Session-Id" },
            { name: "X-Key" },
            { name: "x-key" },
            { name: "Authorization", value: "Bearer {token}" },
          ],
        }),
      }),
    );
    expect(res.status).toBe(400);
    const issues = (await errorOf(res)).details?.issues as { path: unknown[]; code: string }[];
    expect(issues.map((i) => [i.path, i.code])).toEqual([
      [["headers", 0, "name"], "invalid_header_name"],
      [["headers", 1, "name"], "invalid_header_name"],
      [["headers", 2, "name"], "reserved_header"],
      [["headers", 3, "name"], "reserved_header"],
      [["headers", 5, "name"], "duplicate_header"],
      [["headers", 6, "value"], "undeclared_variable"],
    ]);

    await expect(
      caps.api.connectors.create(admin, {
        registry: { ...registryResult, headers: [{ name: "Host" }] },
      }),
    ).rejects.toMatchObject({ code: "validation" });
    const view = await caps.api.connectors.create(admin, custom("Good"));
    await expect(
      caps.api.connectors.update(admin, { id: view.id, headers: [{ name: "a b" }] }),
    ).rejects.toMatchObject({ code: "validation" });
    // A declared variable is fine.
    const ok = await caps.api.connectors.update(admin, {
      id: view.id,
      headers: [{ name: "Authorization", value: "Bearer {token}", variables: { token: {} } }],
    });
    expect(ok.headers?.[0]?.name).toBe("Authorization");
  });

  test("a registry result with an empty title and name takes the URL's host", async () => {
    const { caps } = setup();
    const view = await caps.api.connectors.create(admin, {
      registry: { ...registryResult, title: "  ", name: " " },
    });
    expect(view).toMatchObject({ title: "search.example", slug: "search-example" });
  });

  test("long titles and descriptions are cut by characters, never mid-pair", async () => {
    const { caps } = setup({
      catalog: {
        add: [
          { ...docs, id: "long", title: `${"t".repeat(254)}😀😀`, description: "d".repeat(20_000) },
        ],
      },
    });
    const curated = await caps.api.connectors.create(admin, { catalogId: "long" });
    expect(Array.from(curated.title)).toHaveLength(255);
    expect(curated.title.endsWith("😀")).toBe(true);
    expect(curated.description).toHaveLength(10_000);
    const fromRegistry = await caps.api.connectors.create(admin, {
      registry: { ...registryResult, title: "😀".repeat(300), description: "d".repeat(20_000) },
    });
    expect(Array.from(fromRegistry.title)).toHaveLength(255);
    expect(fromRegistry.description).toHaveLength(10_000);
    await expect(
      caps.api.connectors.update(admin, { id: curated.id, description: "d".repeat(10_001) }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  test("caps.api checks explicit slugs that bypass the route schemas", async () => {
    const { caps } = setup();
    await expect(
      caps.api.connectors.create(admin, custom("X", { slug: "Not A Slug" })),
    ).rejects.toMatchObject({ code: "validation" });
    const view = await caps.api.connectors.create(admin, custom("Y"));
    await expect(
      caps.api.connectors.update(admin, { id: view.id, slug: "x".repeat(25) }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  test("the client issuer must be an https issuer URL, stored as given", async () => {
    const { caps, store } = setup({ dangerouslyAllowPrivateNetwork: false });
    const view = await caps.api.connectors.create(admin, custom("Z"));
    for (const issuer of [
      "auth.example",
      "http://auth.example",
      "https://auth.example?x=1",
      "https://auth.example#",
      "https://u:p@auth.example",
    ]) {
      await expect(
        caps.api.connectors.setClient(admin, { id: view.id, issuer, clientId: "c" }),
      ).rejects.toMatchObject({ code: "validation" });
    }
    await caps.api.connectors.setClient(admin, {
      id: view.id,
      issuer: "https://auth.example",
      clientId: "c",
    });
    const row = await store.connectors.get("org_a", view.id);
    expect(
      decryptJson(cipher, row?.client as Encrypted<ConnectorClient>, aad.connectorClient(view.id))
        .issuer,
    ).toBe("https://auth.example");
  });

  test("the list applies a host's per-connector authorize rule like GET /connectors/:id", async () => {
    let hidden = "";
    let managed = "";
    const { caps } = setup({
      authorize: (ctx, action, resource) => {
        const id = resource?.type === "connector" ? resource.id : undefined;
        if (action === "connector.read") return id !== hidden;
        if (action === "connector.manage")
          return ctx.role === "admin" && (!id || !managed || id === managed);
        return true;
      },
    });
    const a = await caps.api.connectors.create(admin, custom("A"));
    const b = await caps.api.connectors.create(admin, custom("B"));
    const c = await caps.api.connectors.create(admin, custom("C"));
    for (const v of [a, b]) {
      await caps.api.connectors.setClient(admin, {
        id: v.id,
        issuer: "https://i.example",
        clientId: v.slug,
      });
    }
    hidden = c.id;
    managed = a.id;
    const items = (await caps.api.connectors.list(admin)).items;
    expect(items.map((v) => [v.slug, v.client?.clientId ?? null])).toEqual([
      ["a", "a"],
      ["b", null],
    ]);
    expect((await caps.api.connectors.get(admin, { id: b.id })).client).toBeNull();
    await expect(caps.api.connectors.get(admin, { id: c.id })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});
