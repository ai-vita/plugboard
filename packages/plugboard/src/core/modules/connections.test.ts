import { type FixtureTool, type McpFixture, startMcpServer } from "@ai-vita/plugboard-fixtures";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { PlugboardConfig } from "../config.ts";
import { createCrypto } from "../crypto.ts";
import { aad, encryptJson } from "../encrypted.ts";
import { isPlugboardError } from "../errors.ts";
import { toolListing } from "../live-tools.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import { createRuntime } from "../runtime.ts";
import type { Store } from "../store.ts";
import { sessionServer } from "../testing/session-server.ts";
import { connectionRow, connectorRow } from "../testing/store-contract.ts";
import type {
  CheckedFetch,
  Connection,
  ConnectionSecrets,
  Connector,
  Context,
  NewConnector,
  ToolDef,
} from "../types.ts";
import { connectionsModule } from "./connections.ts";

const ORIGIN = "http://localhost:3000";
const ORG = "org_a";
const SECRET = "s".repeat(32);
const crypto = createCrypto([SECRET]);
const admin: Context = { userId: "u_admin", orgId: ORG, role: "admin" };
const alice: Context = { userId: "u_alice", orgId: ORG, role: "member" };
const users: Record<string, Context> = {
  admin,
  alice,
  bob: { userId: "u_bob", orgId: ORG, role: "member" },
  adminB: { userId: "u_admin_b", orgId: "org_b", role: "admin" },
};

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (closers.length > 0) await closers.pop()?.();
});

function setup(overrides: Partial<PlugboardConfig> = {}) {
  const store = createMemoryStore();
  const caps = plugboard({
    baseURL: ORIGIN,
    secret: SECRET,
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    connectUrl: (c) => `/connect/${c.slug}`,
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
  const connector = (row: Partial<NewConnector> = {}) =>
    store.connectors.create(connectorRow({ orgId: ORG, ...row }));
  const call = (user: string, method: string, path: string, body?: unknown) =>
    caps.handler(
      new Request(`${ORIGIN}/api/plugboard${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          "x-test-user": user,
          ...(body !== undefined && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );
  return { store, caps, connector, call };
}

/** An active connection: with an API key, or without credentials. */
async function connection(
  store: Store,
  connector: Connector,
  ownerUserId: string | null,
  key?: string,
): Promise<Connection> {
  const row = await store.connections.upsertPending(
    connectionRow(connector.id, { orgId: ORG, ownerUserId }),
  );
  const secrets: ConnectionSecrets = { headers: { "X-API-Key": key ?? "" } };
  const updated = await store.connections.update(ORG, row.id, {
    status: "active",
    authType: key === undefined ? "none" : "headers",
    ...(key !== undefined && {
      secrets: encryptJson(crypto, secrets, aad.connectionSecrets(row.id)),
    }),
  });
  if (!updated) throw new Error("no row");
  return updated;
}

async function errorOf(res: Response) {
  const body = (await res.json()) as {
    error: { code: string; message: string; details?: Record<string, unknown> };
  };
  return { status: res.status, ...body.error };
}

describe("DELETE /connectors/:id/connection", () => {
  async function connected() {
    const s = setup();
    const c = await s.connector();
    const shared = await connection(s.store, c, null, "team-key");
    const ofAlice = await connection(s.store, c, "u_alice", "alice-key");
    const ofBob = await connection(s.store, c, "u_bob", "bob-key");
    const path = (scope: string) => `/connectors/${c.id}/connection?scope=${scope}`;
    const left = async () =>
      (await s.store.connections.listByConnector(ORG, c.id)).map((row) => row.id).sort();
    return { ...s, c, shared, ofAlice, ofBob, path, left };
  }

  test("a member cannot disconnect the shared connection", async () => {
    const { call, path, left, shared, ofAlice, ofBob } = await connected();
    expect(await errorOf(await call("alice", "DELETE", path("shared")))).toMatchObject({
      status: 403,
      code: "forbidden",
      details: { action: "connection.shared.manage" },
    });
    expect(await left()).toEqual([shared.id, ofAlice.id, ofBob.id].sort());
    // Forbidden for an unknown connector too, so ids are not probed.
    const unknown = await call("alice", "DELETE", "/connectors/con_x/connection?scope=shared");
    expect(unknown.status).toBe(403);
  });

  test("the personal scope is always the caller's own, for an admin too", async () => {
    const { call, path, left, shared, ofAlice, ofBob } = await connected();
    // The admin has no personal connection; nobody else's is touched or revealed.
    expect((await call("admin", "DELETE", path("personal"))).status).toBe(404);
    expect(await left()).toEqual([shared.id, ofAlice.id, ofBob.id].sort());

    const res = await call("alice", "DELETE", path("personal"));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(await left()).toEqual([shared.id, ofBob.id].sort());
    expect((await call("alice", "DELETE", path("personal"))).status).toBe(404);
  });

  test("an admin disconnects the shared connection, and runs stop using it", async () => {
    const { caps, call, path, left, ofAlice, ofBob } = await connected();
    expect((await caps.runtime({ orgId: ORG })).connections).toHaveLength(1);
    expect((await call("admin", "DELETE", path("shared"))).status).toBe(204);
    expect(await left()).toEqual([ofAlice.id, ofBob.id].sort());
    expect((await caps.runtime({ orgId: ORG })).connections).toEqual([]);
  });

  test("a connection of a scope that is no longer allowed can still be removed", async () => {
    const { store, c, call, path, left, shared, ofBob } = await connected();
    await store.connectors.update(ORG, c.id, { sharing: "shared" });
    expect((await call("alice", "DELETE", path("personal"))).status).toBe(204);
    expect(await left()).toEqual([shared.id, ofBob.id].sort());
  });

  test("another organization, an unknown connector and a missing scope", async () => {
    const { call, path, left } = await connected();
    expect((await call("adminB", "DELETE", path("shared"))).status).toBe(404);
    const unknown = await call("admin", "DELETE", "/connectors/con_x/connection?scope=shared");
    expect(unknown.status).toBe(404);
    const noScope = await call("admin", "DELETE", path("").split("?")[0] as string);
    expect(await errorOf(noScope)).toMatchObject({ status: 400, code: "validation" });
    expect((await call("nobody", "DELETE", path("shared"))).status).toBe(401);
    expect(await left()).toHaveLength(3);
  });

  test("a host's authorize decides, but never gives away another member's connection", async () => {
    const authorize = vi.fn(async () => true);
    const { store, caps, connector } = setup({ authorize });
    const c = await connector();
    const shared = await connection(store, c, null);
    const ofBob = await connection(store, c, "u_bob");
    await caps.api.connections.delete(alice, { id: c.id, scope: "shared" });
    expect(authorize).toHaveBeenLastCalledWith(alice, "connection.shared.manage", {
      type: "connection",
      connectorId: c.id,
      scope: "shared",
      ownerUserId: null,
    });
    expect(await store.connections.get(ORG, shared.id)).toBeNull();
    await expect(
      caps.api.connections.delete(alice, { id: c.id, scope: "personal" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await store.connections.get(ORG, ofBob.id)).not.toBeNull();
  });
});

describe("PATCH /connectors/:id/connection", () => {
  test("renames the connection and changes nothing else", async () => {
    const { store, connector, call } = setup();
    const c = await connector();
    const before = await connection(store, c, "u_alice", "alice-key");
    const path = `/connectors/${c.id}/connection`;
    const res = await call("alice", "PATCH", path, { scope: "personal", accountLabel: " Work " });
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view).toMatchObject({
      id: before.id,
      scope: "personal",
      status: "active",
      authType: "headers",
      accountLabel: "Work",
    });
    expect(JSON.stringify(view)).not.toContain("secrets");
    const after = await store.connections.get(ORG, before.id);
    expect(after).toEqual({
      ...before,
      accountLabel: "Work",
      version: before.version + 1,
      updatedAt: after?.updatedAt,
    });

    // Blank or null clears it.
    for (const accountLabel of ["  ", null]) {
      await store.connections.update(ORG, before.id, { accountLabel: "Work" });
      const cleared = await call("alice", "PATCH", path, { scope: "personal", accountLabel });
      expect(await cleared.json()).toMatchObject({ accountLabel: null });
    }
  });

  test("only an admin renames the shared connection, and nobody another member's", async () => {
    const { store, connector, call } = setup();
    const c = await connector();
    const shared = await connection(store, c, null);
    const ofBob = await connection(store, c, "u_bob");
    const path = `/connectors/${c.id}/connection`;
    const rename = (user: string, scope: string) =>
      call(user, "PATCH", path, { scope, accountLabel: "Mine" });
    expect((await rename("alice", "shared")).status).toBe(403);
    expect((await rename("alice", "personal")).status).toBe(404);
    expect((await rename("admin", "personal")).status).toBe(404);
    expect((await rename("adminB", "shared")).status).toBe(404);
    expect((await store.connections.get(ORG, shared.id))?.accountLabel).toBeNull();
    expect((await rename("admin", "shared")).status).toBe(200);
    expect((await store.connections.get(ORG, shared.id))?.accountLabel).toBe("Mine");
    expect((await store.connections.get(ORG, ofBob.id))?.accountLabel).toBeNull();
  });

  test.each([
    ["256 characters", "x".repeat(256)],
    ["NUL, which Postgres text cannot store", "a\u0000b"],
  ])("rejects a label with %s, also through caps.api", async (_name, accountLabel) => {
    const { store, caps, connector, call } = setup();
    const c = await connector();
    await connection(store, c, "u_alice");
    const input = { scope: "personal", accountLabel } as const;
    const res = await call("alice", "PATCH", `/connectors/${c.id}/connection`, input);
    expect(await errorOf(res)).toMatchObject({ status: 400, code: "validation" });
    await expect(caps.api.connections.update(alice, { id: c.id, ...input })).rejects.toMatchObject({
      code: "validation",
      details: { issues: [expect.objectContaining({ path: ["accountLabel"] })] },
    });
  });
});

const search: ToolDef = {
  name: "search",
  description: "Searches.",
  inputSchema: { type: "object", properties: { q: { type: "string" } } },
  annotations: { readOnlyHint: true },
};
const write: ToolDef = { name: "write", inputSchema: { type: "object" } };
const cached = (...tools: ToolDef[]) => ({ tools, fetchedAt: "2026-12-01T00:00:00.000Z" });

describe("GET /connectors/:id/tools", () => {
  test("a member reads the cache with each tool's tier, without asking the server", async () => {
    const { connector, call } = setup();
    const c = await connector({
      url: "http://127.0.0.1:1/mcp",
      tools: cached(search, write),
      policy: { tools: { write: "block" } },
    });
    const res = await call("alice", "GET", `/connectors/${c.id}/tools`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      tools: [
        { ...search, tier: "allow" },
        { ...write, tier: "block" },
      ],
      fetchedAt: "2026-12-01T00:00:00.000Z",
    });
    expect((await call("alice", "GET", `/connectors/${c.id}/tools?refresh=0`)).status).toBe(200);
  });

  test("a connector that was never listed has no tools", async () => {
    const { connector, call } = setup();
    const c = await connector();
    const res = await call("alice", "GET", `/connectors/${c.id}/tools`);
    expect(await res.json()).toEqual({ tools: [], fetchedAt: null });
  });

  test("needs connector.read in the connector's organization", async () => {
    const { connector, call } = setup();
    const c = await connector({ tools: cached(search) });
    for (const query of ["", "?refresh=1"]) {
      expect((await call("adminB", "GET", `/connectors/${c.id}/tools${query}`)).status).toBe(404);
      expect((await call("nobody", "GET", `/connectors/${c.id}/tools${query}`)).status).toBe(401);
    }
    const closed = setup({ authorize: () => false });
    const other = await closed.connector();
    expect((await closed.call("admin", "GET", `/connectors/${other.id}/tools`)).status).toBe(403);
  });
});

describe("GET /connectors/:id/tools?refresh=1", () => {
  const start = async (options: Parameters<typeof startMcpServer>[0]): Promise<McpFixture> => {
    const mcp = await startMcpServer(options);
    closers.push(() => mcp.close());
    return mcp;
  };

  test("lists through the server and updates the cache", async () => {
    const tools: FixtureTool[] = [{ name: "one", annotations: { readOnlyHint: true } }];
    const mcp = await start({ auth: "none", tools });
    const { store, connector, call } = setup();
    const c = await connector({ url: mcp.mcpUrl, tools: cached(write) });
    await connection(store, c, null);
    const refresh = async () => {
      const res = await call("alice", "GET", `/connectors/${c.id}/tools?refresh=1`);
      expect(res.status).toBe(200);
      return (await res.json()) as { tools: { name: string; tier: string }[]; fetchedAt: string };
    };

    const first = await refresh();
    expect(first.tools).toMatchObject([{ name: "one", tier: "allow" }]);
    expect(Date.parse(first.fetchedAt)).toBeGreaterThan(Date.parse("2026-12-01T00:00:00.000Z"));
    const row = await store.connectors.get(ORG, c.id);
    expect(row?.tools?.tools.map((t) => t.name)).toEqual(["one"]);
    expect(row?.tools?.fetchedAt).toBe(first.fetchedAt);

    // An unchanged list does not rewrite the row.
    const update = vi.spyOn(store.connectors, "update");
    expect(await refresh()).toEqual(first);
    expect(update).not.toHaveBeenCalled();

    // A changed one does, through the same cached client.
    tools.unshift({ name: "another" });
    expect((await refresh()).tools).toMatchObject([
      { name: "another", tier: "ask" },
      { name: "one", tier: "allow" },
    ]);
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("uses the caller's own connection, else the shared one", async () => {
    const mcp = await start({ auth: "headers", expectedHeader: "alice-key" });
    const { store, connector, call } = setup();
    const c = await connector({ url: mcp.mcpUrl });
    await connection(store, c, "u_alice", "alice-key");
    const shared = await connection(store, c, null, "old-team-key");
    const path = `/connectors/${c.id}/tools?refresh=1`;
    // The server refuses the shared key, so only Alice's own connection can list.
    expect(await errorOf(await call("bob", "GET", path))).toMatchObject({
      status: 401,
      code: "auth_required",
      details: { connectionId: shared.id, scope: "shared", reason: "needs_reauth" },
    });
    expect((await store.connectors.get(ORG, c.id))?.tools).toBeNull();
    expect((await call("alice", "GET", path)).status).toBe(200);
    expect((await store.connectors.get(ORG, c.id))?.tools?.tools.length).toBeGreaterThan(0);
  });

  test.each([
    ["with cached tools", cached(search)],
    ["without cached tools", null],
  ])("without a usable connection it is auth_required, %s", async (_name, tools) => {
    const { store, connector, call } = setup();
    const both = await connector({ tools });
    const base = { connectorId: both.id, connectorSlug: "notion", connectUrl: "/connect/notion" };
    const refresh = async (id: string) =>
      errorOf(await call("alice", "GET", `/connectors/${id}/tools?refresh=1`));
    expect(await refresh(both.id)).toMatchObject({ status: 401, code: "auth_required" });
    expect((await refresh(both.id)).details).toEqual({
      ...base,
      scope: "personal",
      reason: "not_connected",
    });

    const mine = await connection(store, both, "u_alice");
    await store.connections.update(ORG, mine.id, { status: "needs_reauth" });
    expect((await refresh(both.id)).details).toEqual({
      ...base,
      connectionId: mine.id,
      scope: "personal",
      reason: "needs_reauth",
    });

    const sharedOnly = await connector({ slug: "team", sharing: "shared", tools });
    const never = await refresh(sharedOnly.id);
    expect(never.details).toMatchObject({ scope: "shared", reason: "not_connected" });
    const team = await connection(store, sharedOnly, null);
    await store.connections.update(ORG, team.id, { status: "needs_reauth" });
    expect((await refresh(sharedOnly.id)).details).toMatchObject({
      connectionId: team.id,
      scope: "shared",
      reason: "needs_reauth",
    });
  });

  test("asks for the shared connection when the host turns personal ones off", async () => {
    const { connector, call } = setup({ connectionModes: { personal: false } });
    const c = await connector({ sharing: "both" });
    const res = await call("alice", "GET", `/connectors/${c.id}/tools?refresh=1`);
    expect((await errorOf(res)).details).toMatchObject({ scope: "shared" });
  });

  test("a disabled connector is not listed; its cache can still be read", async () => {
    const { store, connector, call } = setup();
    const c = await connector({ enabled: false, tools: cached(search) });
    await connection(store, c, null);
    const res = await call("admin", "GET", `/connectors/${c.id}/tools?refresh=1`);
    expect(await errorOf(res)).toMatchObject({
      status: 400,
      code: "validation",
      details: { issues: [{ code: "connector_disabled" }] },
    });
    expect((await call("admin", "GET", `/connectors/${c.id}/tools`)).status).toBe(200);
  });

  describe("failures", () => {
    /** `caps.api.connections.tools` over an upstream that is a function. */
    async function over(fetch: CheckedFetch) {
      const { store, caps, connector } = setup();
      const c = await connector({
        url: "https://mcp.example.com/mcp",
        tools: cached(search),
      });
      await connection(store, c, null, "team-key-1");
      const { config } = caps;
      const base = { config, store, crypto, catalog: [], fetch, authorize: async () => {} };
      const runtime = createRuntime(base);
      const { connections } = connectionsModule.api?.({ ...base, runtime }) ?? {};
      const refresh = async () => {
        const result = await connections?.tools?.(alice, { id: c.id, refresh: true });
        return result?.tools.map((t) => t.name);
      };
      return { store, c, refresh };
    }
    const failure = async (work: Promise<unknown>) => {
      const error = await work.catch((e: unknown) => e);
      if (!isPlugboardError(error)) throw error;
      return error;
    };

    test("lists again once when the server ended the session of the shared client", async () => {
      const server = sessionServer({ unknownSession: 404 });
      const { refresh } = await over(server.fetch);
      expect(await refresh()).toEqual(["echo"]);
      server.restart();
      expect(await refresh()).toEqual(["echo"]);
    });

    test("an upstream error keeps the cache and never shows the key", async () => {
      const server = sessionServer({ unknownSession: 404 });
      let listings = 0;
      const { store, c, refresh } = await over(async (input, init) => {
        const message = JSON.parse(String(init.body ?? "{}")) as { id?: number; method?: string };
        if (message.method !== "tools/list") return server.fetch(input, init);
        listings++;
        const error = { code: -32001, message: "key team-key-1 is not allowed to list" };
        return Response.json({ jsonrpc: "2.0", id: message.id, error });
      });
      const error = await failure(refresh());
      expect(error.code).toBe("upstream_error");
      expect(JSON.stringify(error)).toContain("key [redacted] is not allowed to list");
      expect(JSON.stringify(error)).not.toContain("team-key-1");
      expect(listings).toBe(1);
      expect((await store.connectors.get(ORG, c.id))?.tools).toEqual(cached(search));
    });

    test.each(["initialize", "tools/list"])("gives up on a server that hangs at %s", async (at) => {
      const before = toolListing.timeoutMs;
      toolListing.timeoutMs = 50;
      try {
        const server = sessionServer({ unknownSession: 404 });
        const methods: (string | undefined)[] = [];
        const { refresh } = await over((input, init) => {
          const { method } = JSON.parse(String(init.body ?? "{}")) as { method?: string };
          methods.push(method);
          return method === at ? new Promise(() => {}) : server.fetch(input, init);
        });
        const error = await failure(refresh());
        expect(error.toJSON().error).toMatchObject({
          code: "upstream_error",
          details: { message: "The server did not list its tools within 0.05 s" },
        });
        // The listing itself stops too, instead of running on over the shared client.
        if (at === "tools/list") {
          await vi.waitFor(() => expect(methods).toContain("notifications/cancelled"));
        }
      } finally {
        toolListing.timeoutMs = before;
      }
    });

    test("a store failure is a server fault, not the MCP server's", async () => {
      const { store, refresh } = await over(sessionServer({ unknownSession: 404 }).fetch);
      const down = new Error("connect ECONNREFUSED db");
      vi.spyOn(store.connections, "get").mockRejectedValue(down);
      await expect(refresh()).rejects.toBe(down);
    });

    test("a connector deleted while the server lists is not_found", async () => {
      const server = sessionServer({ unknownSession: 404 });
      let onList = async () => {};
      const { store, c, refresh } = await over(async (input, init) => {
        if (String(init.body).includes("tools/list")) await onList();
        return server.fetch(input, init);
      });
      onList = () => store.connectors.delete(ORG, c.id);
      expect((await failure(refresh())).code).toBe("not_found");
    });
  });
});
