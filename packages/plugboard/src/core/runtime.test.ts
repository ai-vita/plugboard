import {
  defaultTools,
  followAuthorization,
  type McpFixture,
  startAuthServer,
  startMcpServer,
} from "@ai-vita/plugboard-fixtures";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Caps, PlugboardConfig } from "./config.ts";
import { createCrypto } from "./crypto.ts";
import { aad, encryptJson } from "./encrypted.ts";
import { PlugboardError } from "./errors.ts";
import { createMemoryStore } from "./memory-store.ts";
import { plugboard } from "./plugboard.ts";
import { createRuntime } from "./runtime.ts";
import type { Store } from "./store.ts";
import { sessionServer } from "./testing/session-server.ts";
import { connectionRow, connectorRow } from "./testing/store-contract.ts";
import { exposedName } from "./tool-names.ts";
import type {
  CheckedFetch,
  Connection,
  ConnectionPatch,
  ConnectionSecrets,
  Connector,
  Context,
  NewConnector,
  Runtime,
  RuntimeConnection,
  ToolDef,
} from "./types.ts";
import { listToolDefs, toUpstreamError } from "./upstream.ts";

const ORG = "org_a";
const ORIGIN = "http://localhost:3000";
const SECRET = "s".repeat(32);
const crypto = createCrypto([SECRET]);
const alice: Context = { userId: "u_alice", orgId: ORG, role: "admin" };

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (closers.length > 0) await closers.pop()?.();
});

const tool = (name: string, annotations?: ToolDef["annotations"]): ToolDef => ({
  name,
  inputSchema: { type: "object" },
  ...(annotations && { annotations }),
});
const cache = (...names: string[]) => ({
  tools: names.map((n) => tool(n)),
  fetchedAt: "2026-12-24T00:00:00.000Z",
});

function setup(overrides: Partial<PlugboardConfig> = {}) {
  const store = createMemoryStore();
  const caps = plugboard({
    baseURL: ORIGIN,
    secret: SECRET,
    store,
    getContext: async () => alice,
    connectUrl: (c) => `/connect/${c.slug}`,
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
  const connector = (row: Partial<NewConnector> = {}) =>
    store.connectors.create(connectorRow({ orgId: ORG, tools: cache("search"), ...row }));
  return { store, caps, connector };
}

/** A connection row in the given state, with its secrets encrypted. */
async function connection(
  store: Store,
  connector: Connector,
  ownerUserId: string | null,
  patch: Omit<ConnectionPatch, "secrets"> & { secrets?: ConnectionSecrets },
): Promise<Connection> {
  const row = await store.connections.upsertPending(
    connectionRow(connector.id, { orgId: ORG, ownerUserId }),
  );
  const { secrets, ...rest } = patch;
  const updated = await store.connections.update(ORG, row.id, {
    ...rest,
    ...(secrets && { secrets: encryptJson(crypto, secrets, aad.connectionSecrets(row.id)) }),
  });
  if (!updated) throw new Error("no row");
  return updated;
}

const active = { status: "active", authType: "none" } as const;
const only = (runtime: Runtime): RuntimeConnection => {
  expect(runtime.connections).toHaveLength(1);
  return runtime.connections[0] as RuntimeConnection;
};

async function failure(promise: Promise<unknown>): Promise<PlugboardError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlugboardError);
  return error as PlugboardError;
}

describe("resolution (connections.md §1)", () => {
  test("step 1: the user's active personal connection wins over the shared one", async () => {
    const { store, caps, connector } = setup();
    const c = await connector();
    await connection(store, c, null, active);
    const mine = await connection(store, c, "u_alice", active);
    await connection(store, c, "u_bob", active);
    const conn = only(await caps.runtime({ orgId: ORG, userId: "u_alice" }));
    expect(conn).toMatchObject({
      connector: { id: c.id, slug: "notion", title: "Notion" },
      connectionId: mine.id,
      credentialsVersion: mine.credentialsVersion,
      state: "ready",
      transport: { url: c.url },
    });
    expect(conn.authRequired).toBeUndefined();
  });

  test("step 2: else the active shared one, whatever state the personal one is in", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ tools: null });
    const shared = await connection(store, c, null, active);
    for (const userId of ["u_alice", undefined, null, ""]) {
      const runtime = await caps.runtime({ orgId: ORG, ...(userId !== undefined && { userId }) });
      expect(runtime.userId).toBe(userId || null);
      expect(only(runtime)).toMatchObject({ connectionId: shared.id, state: "ready" });
    }
    await connection(store, c, "u_alice", { status: "needs_reauth", authType: "oauth" });
    expect(only(await caps.runtime({ orgId: ORG, userId: "u_alice" })).connectionId).toBe(
      shared.id,
    );
  });

  test("step 3: else cached tools that need the user's personal connection", async () => {
    const { store, caps, connector } = setup();
    const c = await connector();
    await connection(store, c, "u_bob", active);
    const base = { connectorId: c.id, connectorSlug: "notion", scope: "personal" };
    const run = async () => only(await caps.runtime({ orgId: ORG, userId: "u_alice" }));

    const none = await run();
    expect(none).toMatchObject({ state: "auth_required", connectionId: null });
    expect(none.credentialsVersion).toBeNull();
    expect(none.transport).toBeUndefined();
    expect(none.authRequired).toEqual({
      ...base,
      reason: "not_connected",
      connectUrl: "/connect/notion",
    });
    expect(none.cachedTools.map((t) => t.name)).toEqual(["search"]);

    // A flow that was started and never finished is still not connected.
    const mine = await connection(store, c, "u_alice", { status: "pending" });
    expect((await run()).authRequired).toMatchObject({
      reason: "not_connected",
      connectionId: mine.id,
    });

    await store.connections.update(ORG, mine.id, { status: "needs_reauth" });
    const dead = await run();
    expect(dead.authRequired).toMatchObject({ ...base, reason: "needs_reauth" });
    const error = await failure(caps.connect(dead));
    expect(error.code).toBe("auth_required");
    expect(error.details).toEqual(dead.authRequired);
  });

  test("step 4: else cached tools of a shared connection that needs re-authorization", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ sharing: "shared" });
    const shared = await connection(store, c, null, { status: "needs_reauth", authType: "oauth" });
    for (const userId of [null, "u_alice"]) {
      expect(only(await caps.runtime({ orgId: ORG, userId })).authRequired).toEqual({
        connectorId: c.id,
        connectorSlug: "notion",
        connectionId: shared.id,
        scope: "shared",
        reason: "needs_reauth",
        connectUrl: "/connect/notion",
      });
    }
  });

  test("step 5: else nothing", async () => {
    const { store, caps, connector } = setup();
    const empty = await connector({ slug: "empty", tools: null });
    await connection(store, empty, null, { status: "needs_reauth" });
    const unlisted = await connector({ slug: "unlisted", tools: cache() });
    await connection(store, unlisted, "u_alice", { status: "needs_reauth" });
    const pending = await connector({ slug: "pending", sharing: "shared" });
    await connection(store, pending, null, { status: "pending" });
    await connector({ slug: "never", sharing: "shared" });
    const disabled = await connector({ slug: "disabled", enabled: false });
    await connection(store, disabled, null, active);
    const other = await store.connectors.create(
      connectorRow({ orgId: "org_b", slug: "other", tools: cache("search") }),
    );
    expect(other.orgId).toBe("org_b");
    expect((await caps.runtime({ orgId: ORG, userId: "u_alice" })).connections).toEqual([]);
    // Without a user, a connector that only has personal connections contributes nothing.
    await connector({ slug: "personal" });
    expect((await caps.runtime({ orgId: ORG })).connections).toEqual([]);
  });

  test("a scope must be allowed by the connector's sharing and by connectionModes", async () => {
    for (const [sharing, connectionModes, used] of [
      ["both", undefined, "personal"],
      ["personal", undefined, "personal"],
      ["shared", undefined, "shared"],
      ["both", { personal: false }, "shared"],
      ["both", { shared: false }, "personal"],
      ["personal", { personal: false }, null],
      ["shared", { shared: false }, null],
    ] as const) {
      const { store, caps, connector } = setup(connectionModes && { connectionModes });
      const c = await connector({ sharing });
      const rows = {
        shared: await connection(store, c, null, active),
        personal: await connection(store, c, "u_alice", active),
      };
      const { connections } = await caps.runtime({ orgId: ORG, userId: "u_alice" });
      expect(connections.map((x) => x.connectionId)).toEqual(used ? [rows[used].id] : []);
      // The other scope never shows up as something to authorize either.
      await store.connections.update(ORG, rows.shared.id, { status: "needs_reauth" });
      await store.connections.update(ORG, rows.personal.id, { status: "needs_reauth" });
      const after = await caps.runtime({ orgId: ORG, userId: "u_alice" });
      expect(after.connections.map((x) => x.authRequired?.scope)).toEqual(used ? [used] : []);
    }
  });

  test("makes two store reads and orders connectors by slug", async () => {
    const { store, caps, connector } = setup();
    for (const slug of ["zeta", "alpha", "mid"]) {
      await connection(store, await connector({ slug }), null, active);
    }
    const list = vi.spyOn(store.connectors, "list");
    const listForUser = vi.spyOn(store.connections, "listForUser");
    const get = vi.spyOn(store.connections, "get");
    const runtime = await caps.runtime({ orgId: ORG, userId: "u_alice" });
    expect(runtime.connections.map((c) => c.connector.slug)).toEqual(["alpha", "mid", "zeta"]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(listForUser).toHaveBeenCalledTimes(1);
    expect(get).not.toHaveBeenCalled();
  });
});

describe("tool names, tiers and the tool cache", () => {
  test("names the union of cached tools once and looks them up", async () => {
    const { store, caps, connector } = setup();
    const a = await connector({ slug: "alpha", tools: cache("search", "notes.search") });
    await connection(store, a, null, active);
    // Not connected for this user, but its cached tools are offered and named too.
    await connector({ slug: "beta", tools: cache("search") });
    const runtime = await caps.runtime({ orgId: ORG, userId: "u_alice" });
    const [alpha, beta] = runtime.connections as [RuntimeConnection, RuntimeConnection];
    expect(beta.state).toBe("auth_required");
    expect(alpha.exposedName("search")).toBe("alpha_search");
    expect(alpha.exposedName("notes.search")).toBe("alpha_notes_search");
    expect(beta.exposedName("search")).toBe("beta_search");
    expect(runtime.lookup("alpha_notes_search")).toEqual({
      connection: alpha,
      serverToolName: "notes.search",
    });
    expect(runtime.lookup("beta_search")?.connection).toBe(beta);
    expect(runtime.lookup("alpha_nothing")).toBeUndefined();
    expect(runtime.lookup("constructor")).toBeUndefined();
  });

  test("two cached tools with one name both get the hash suffix", async () => {
    const { store, caps, connector } = setup();
    const a = await connector({ slug: "alpha", tools: cache("a.b", "a_b") });
    await connection(store, a, null, active);
    // A slug with "_" is not valid, but names stay unique across connectors even for such a row.
    const b = await connector({ slug: "alpha_a", tools: cache("b") });
    await connection(store, b, null, active);
    const runtime = await caps.runtime({ orgId: ORG });
    const [first, second] = runtime.connections as [RuntimeConnection, RuntimeConnection];
    const names = [first.exposedName("a.b"), first.exposedName("a_b"), second.exposedName("b")];
    expect(names).toEqual([
      exposedName("alpha", "a.b", true),
      exposedName("alpha", "a_b", true),
      exposedName("alpha_a", "b", true),
    ]);
    expect(names.map((n) => runtime.lookup(n as string)?.serverToolName)).toEqual([
      "a.b",
      "a_b",
      "b",
    ]);
    expect(runtime.lookup("alpha_a_b")).toBeUndefined();
  });

  test("a live-only tool gets its plain name, or is left out when that name is taken", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { store, caps, connector } = setup();
    const a = await connector({ slug: "alpha", tools: cache("a.b") });
    await connection(store, a, null, active);
    const runtime = await caps.runtime({ orgId: ORG });
    const conn = only(runtime);
    expect(conn.exposedName("new.tool")).toBe("alpha_new_tool");
    expect(runtime.lookup("alpha_new_tool")).toEqual({
      connection: conn,
      serverToolName: "new.tool",
    });
    expect(warn).not.toHaveBeenCalled();

    // Collides with a cached tool, and with another live-only one.
    expect(conn.exposedName("a_b")).toBeUndefined();
    expect(conn.exposedName("a_b")).toBeUndefined();
    expect(conn.exposedName("new_tool")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toContain('"a_b"');
    expect(conn.exposedName("a.b")).toBe("alpha_a_b");
    expect(runtime.lookup("alpha_a_b")?.serverToolName).toBe("a.b");
    expect(runtime.lookup("alpha_new_tool")?.serverToolName).toBe("new.tool");
  });

  test("a tool listed twice in the cache is one tool", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { store, caps, connector } = setup();
    await connection(store, await connector({ tools: cache("x", "x") }), null, active);
    expect(only(await caps.runtime({ orgId: ORG })).exposedName("x")).toBe("notion_x");
    expect(warn).not.toHaveBeenCalled();
  });

  test("tier applies the connector's policy, and the policy is on the connection", async () => {
    const { store, caps, connector } = setup();
    const policy = { tools: { drop: "block" }, gatewayAsk: "hide" } as const;
    await connection(store, await connector({ policy }), null, active);
    const conn = only(await caps.runtime({ orgId: ORG }));
    expect(conn.tier(tool("drop"))).toBe("block");
    expect(conn.tier(tool("read", { readOnlyHint: true }))).toBe("allow");
    expect(conn.tier(tool("write"))).toBe("ask");
    expect(conn.policy).toEqual(policy);
  });

  test("noteTools updates the connector's cache; a failure is logged, not thrown", async () => {
    const { store, caps, connector } = setup();
    const c = await connector();
    await connection(store, c, null, active);
    const conn = only(await caps.runtime({ orgId: ORG }));
    await conn.noteTools([tool("b"), tool("a")]);
    expect((await store.connectors.get(ORG, c.id))?.tools?.tools.map((t) => t.name)).toEqual([
      "a",
      "b",
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await store.connectors.delete(ORG, c.id);
    await conn.noteTools([tool("c")]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("not_found");
  });
});

describe("caps.connect and the transport", () => {
  /** A runtime over the same store whose requests go through `fetch`. */
  const runtimeOver = (caps: Caps, store: Store, fetch: CheckedFetch) =>
    createRuntime({
      config: caps.config,
      store,
      crypto,
      catalog: [],
      authorize: async () => {},
      fetch,
    });
  const start = async (options: Parameters<typeof startMcpServer>[0]): Promise<McpFixture> => {
    const mcp = await startMcpServer(options);
    closers.push(() => mcp.close());
    return mcp;
  };
  const connect = async (caps: Caps, conn: RuntimeConnection) => {
    const client = await caps.connect(conn);
    closers.unshift(() => client.close());
    return client;
  };
  const keyed = (key: string) =>
    ({
      status: "active",
      authType: "headers",
      secrets: { headers: { "X-API-Key": key } },
    }) as const;

  test("lists and calls a tool, and reuses the client across turns", async () => {
    const { store, caps, connector } = setup();
    const mcp = await start({ auth: "none" });
    const c = await connector({ url: mcp.mcpUrl, tools: null });
    await connection(store, c, null, active);
    const conn = only(await caps.runtime({ orgId: ORG }));
    const client = await connect(caps, conn);
    const tools = await listToolDefs(client);
    await conn.noteTools(tools);

    // The next turn or gateway request knows the tools from the cache.
    const runtime = await caps.runtime({ orgId: ORG });
    const found = runtime.lookup("notion_notes_search");
    expect(found?.serverToolName).toBe("notes.search");
    const again = await caps.connect(found?.connection as RuntimeConnection);
    expect(again).toBe(client);
    await again.callTool({ name: "notes.search", arguments: { query: "x" } });
    expect(mcp.toolCalls).toEqual([{ name: "notes.search", arguments: { query: "x" } }]);
  });

  test("sends stored headers, and builds a new client when the credentials change", async () => {
    const { store, caps, connector } = setup();
    const mcp = await start({ auth: "headers" });
    const c = await connector({ url: mcp.mcpUrl });
    const row = await connection(store, c, null, {
      ...keyed("test-api-key"),
      credentialsVersion: 1,
    });
    const conn = only(await caps.runtime({ orgId: ORG }));
    const first = await connect(caps, conn);
    expect(await listToolDefs(first)).toHaveLength(defaultTools.length);

    // Any other update keeps the client.
    await store.connections.update(ORG, row.id, { accountLabel: "Team" });
    expect(await caps.connect(conn)).toBe(first);

    // New header values: the same runtime connection picks them up on its next connect.
    await store.connections.update(ORG, row.id, {
      credentialsVersion: 2,
      secrets: encryptJson<ConnectionSecrets>(
        crypto,
        { headers: { "X-API-Key": "wrong" } },
        aad.connectionSecrets(row.id),
      ),
    });
    const error = await failure(caps.connect(conn));
    expect(error.code).toBe("auth_required");
    expect(error.details).toMatchObject({
      connectionId: row.id,
      scope: "shared",
      reason: "needs_reauth",
      connectUrl: "/connect/notion",
    });
    // A 401 to a key does not prove that it is dead for good, so the row stays active.
    expect((await store.connections.get(ORG, row.id))?.status).toBe("active");
  });

  test("a key rejected in the middle of a run is auth_required", async () => {
    const { store, caps, connector } = setup();
    const mcp = await start({ auth: "headers", expectedHeader: "k1" });
    const c = await connector({ url: mcp.mcpUrl });
    await connection(store, c, null, keyed("k1"));
    let status = 200;
    const runtime = runtimeOver(caps, store, async (input, { purpose: _p, ...init }) =>
      status === 200 ? fetch(input, init) : new Response("bad key k1", { status }),
    );
    const own = only(await runtime.runtime({ orgId: ORG }));
    const client = await runtime.connect(own);
    closers.unshift(() => client.close());
    await client.callTool({ name: "list_items" });
    status = 401;
    expect((await failure(client.callTool({ name: "list_items" }))).code).toBe("auth_required");
    // Other failures stay upstream errors, without the header value the server echoed.
    status = 500;
    await expect(client.callTool({ name: "list_items" })).rejects.toThrow("bad key [redacted]");
  });

  describe("errors never show the credentials a request carried", () => {
    const KEY = "key-12345";
    const refuse =
      (body: string, status = 403): CheckedFetch =>
      async () =>
        new Response(body, { status });
    const rpcError: CheckedFetch = async (_input, init) => {
      const { id } = JSON.parse(String(init.body)) as { id: number };
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32001, message: `no ${KEY}` } });
    };
    test.each([
      ["the whole value", { "X-API-Key": KEY }, refuse(`no ${KEY}`)],
      ["a bearer token", { Authorization: `Bearer ${KEY}` }, refuse(`no Bearer ${KEY} / ${KEY}`)],
      ["a short bearer token", { Authorization: "Bearer k3y" }, refuse("no k3y")],
      ["a parameter", { Authorization: `Token token="${KEY}"` }, refuse(`no ${KEY}`, 500)],
      ["a JSON-RPC error", { Authorization: `Bearer ${KEY}` }, rpcError],
    ])("%s", async (_name, headers, fetch) => {
      const { store, caps, connector } = setup();
      const c = await connector({ url: "https://mcp.example.com/mcp" });
      await connection(store, c, null, {
        status: "active",
        authType: "headers",
        secrets: { headers },
      });
      const runtime = runtimeOver(caps, store, fetch);
      const error = await failure(runtime.connect(only(await runtime.runtime({ orgId: ORG }))));
      expect(error.code).toBe("upstream_error");
      expect(JSON.stringify(error)).toContain("no [redacted]");
      expect(JSON.stringify(error)).not.toMatch(/key-12345|k3y/);
    });

    test("an OAuth access token, and the status of a cut body stays", async () => {
      const { store, caps, connector } = setup();
      const c = await connector({ url: "https://mcp.example.com/mcp" });
      await connection(store, c, null, {
        status: "active",
        authType: "oauth",
        secrets: { tokens: { access_token: KEY, token_type: "Bearer" } },
      });
      const over = async (fetch: CheckedFetch) => {
        const runtime = runtimeOver(caps, store, fetch);
        return failure(runtime.connect(only(await runtime.runtime({ orgId: ORG }))));
      };
      const refused = await over(refuse(`no ${KEY}`));
      expect(refused.details).toMatchObject({
        status: 403,
        message: expect.stringContaining("no [redacted]"),
      });
      const cut = await over(
        async () =>
          new Response(new ReadableStream({ start: (x) => x.error(new Error("cut")) }), {
            status: 503,
          }),
      );
      expect(cut.details).toMatchObject({ status: 503 });
    });
  });

  test("transport.redact covers the later errors of a caps.connect client", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ url: "https://mcp.example.com/mcp" });
    await connection(store, c, null, keyed("key-12345"));
    const server = sessionServer({ unknownSession: 404 });
    const runtime = runtimeOver(caps, store, async (input, init) => {
      const message = JSON.parse(String(init.body ?? "{}")) as { id?: number; method?: string };
      if (message.method !== "tools/list") return server.fetch(input, init);
      // Status 200, so the fetch does not see an error body.
      const error = { code: -32001, message: "no key-12345" };
      return Response.json({ jsonrpc: "2.0", id: message.id, error });
    });
    // Two turns share the client; each one's connection redacts what it sent.
    for (let turn = 0; turn < 2; turn++) {
      const conn = only(await runtime.runtime({ orgId: ORG }));
      const client = await runtime.connect(conn);
      if (turn === 0) closers.unshift(() => client.close());
      const error = await listToolDefs(client).catch((e: unknown) => e);
      expect(String(error)).toContain("no key-12345");
      expect(toUpstreamError(error, conn.transport?.redact).details).toEqual({
        message: expect.stringContaining("no [redacted]"),
      });
    }
  });

  test("two connections never share a client", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ url: "https://mcp.example.com/mcp" });
    await connection(store, c, "u_alice", keyed("alice-key"));
    await connection(store, c, "u_bob", keyed("bob-key"));
    const server = sessionServer({ unknownSession: 404 });
    const keys: (string | null)[] = [];
    const runtime = runtimeOver(caps, store, (input, init) => {
      if (init.method === "POST") keys.push(new Headers(init.headers).get("x-api-key"));
      return server.fetch(input, init);
    });
    for (const [userId, key] of [
      ["u_alice", "alice-key"],
      ["u_bob", "bob-key"],
    ] as const) {
      keys.length = 0;
      const client = await runtime.connect(only(await runtime.runtime({ orgId: ORG, userId })));
      closers.unshift(() => client.close());
      await listToolDefs(client);
      expect(new Set(keys)).toEqual(new Set([key]));
    }
  });

  test("connects again after the server ended the session", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ url: "https://mcp.example.com/mcp" });
    await connection(store, c, null, active);
    const server = sessionServer({ unknownSession: 404 });
    const runtime = runtimeOver(caps, store, server.fetch);
    const conn = only(await runtime.runtime({ orgId: ORG }));
    const first = await runtime.connect(conn);
    closers.unshift(() => first.close());
    server.restart();
    await expect(listToolDefs(first)).rejects.toThrow();
    const second = await runtime.connect(conn);
    closers.unshift(() => second.close());
    expect(await listToolDefs(second)).toHaveLength(1);
  });

  test("a client that probes the protocol version still finds auth_required", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ url: "https://mcp.example.com/mcp" });
    await connection(store, c, null, keyed("dead-key"));
    const runtime = runtimeOver(caps, store, async () => new Response("no", { status: 401 }));
    const { transport } = only(await runtime.runtime({ orgId: ORG }));
    // As ai-mcp builds its client (runtime.md §2); the SDK wraps what the probe throws.
    const probing = new Client(
      { name: "adapter", version: "1" },
      { versionNegotiation: { mode: "auto" } },
    );
    const error = await probing
      .connect(
        new StreamableHTTPClientTransport(new URL(c.url), {
          fetch: transport?.fetch as NonNullable<typeof transport>["fetch"],
        }),
      )
      .catch((e: unknown) => e);
    expect(toUpstreamError(new Error("Failed to connect", { cause: error })).details).toMatchObject(
      { connectorSlug: "notion", reason: "needs_reauth" },
    );
  });

  test("a connection that was never made cannot be connected", async () => {
    const { store, caps, connector } = setup();
    await connector();
    const get = vi.spyOn(store.connections, "get");
    const conn = only(await caps.runtime({ orgId: ORG, userId: "u_alice" }));
    const error = await failure(caps.connect(conn));
    expect(error.details).toEqual(conn.authRequired);
    expect(get).not.toHaveBeenCalled();
  });

  test("a store failure inside an OAuth request is a server fault, not an upstream error", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ url: "https://mcp.example.com/mcp" });
    await connection(store, c, null, {
      status: "active",
      authType: "oauth",
      secrets: { tokens: { access_token: "t", token_type: "Bearer" } },
    });
    const conn = only(await caps.runtime({ orgId: ORG }));
    const down = new Error("connect ECONNREFUSED db");
    const get = store.connections.get;
    vi.spyOn(store.connections, "get").mockImplementationOnce(get).mockRejectedValue(down);
    expect(await caps.connect(conn).catch((e: unknown) => e)).toBe(down);
  });

  test("the transport's fetch sends headers only to the connector's origin", async () => {
    const { store, caps, connector } = setup();
    const c = await connector({ url: "https://mcp.example.com/mcp" });
    await connection(store, c, null, keyed("secret"));
    const seen: [string, string | null][] = [];
    const fetch: CheckedFetch = async (input, init) => {
      seen.push([String(input), new Headers(init.headers).get("x-api-key")]);
      return new Response("{}");
    };
    const runtime = runtimeOver(caps, store, fetch);
    const { transport } = only(await runtime.runtime({ orgId: ORG }));
    expect(transport?.authProvider).toBeUndefined();
    await transport?.fetch("https://mcp.example.com/mcp", { method: "POST" });
    expect(transport?.redact("no secret here")).toBe("no [redacted] here");
    // Also a token that a later request has replaced.
    for (const authorization of ["Bearer first-token", "Bearer second-token"]) {
      await transport?.fetch(c.url, { method: "POST", headers: { authorization } });
    }
    seen.length = 1;
    expect(transport?.redact("first-token, second-token")).toBe("[redacted], [redacted]");
    await transport?.fetch("https://evil.example.com/mcp", { method: "POST" });
    await transport?.fetch("https://mcp.example.com.evil.com/mcp");
    await transport?.fetch("http://mcp.example.com/mcp");
    expect(seen).toEqual([
      ["https://mcp.example.com/mcp", "secret"],
      ["https://evil.example.com/mcp", null],
      ["https://mcp.example.com.evil.com/mcp", null],
      ["http://mcp.example.com/mcp", null],
    ]);
  });

  test("a disconnect after caps.runtime is not_connected, even with a cached client", async () => {
    const { store, caps, connector } = setup();
    const mcp = await start({ auth: "none" });
    const c = await connector({ url: mcp.mcpUrl });
    const row = await connection(store, c, "u_alice", active);
    const conn = only(await caps.runtime({ orgId: ORG, userId: "u_alice" }));
    await connect(caps, conn);
    await store.connections.delete(ORG, row.id);
    const error = await failure(caps.connect(conn));
    expect(error.details).toMatchObject({
      reason: "not_connected",
      scope: "personal",
      connectionId: row.id,
    });
  });

  test("undecryptable secrets fail only their own connection, and not as an upstream error", async () => {
    const { store, caps, connector } = setup();
    const bad = await connector({ slug: "bad" });
    const row = await connection(store, bad, null, keyed("k"));
    await store.connections.update(ORG, row.id, {
      secrets: encryptJson<ConnectionSecrets>(crypto, {}, "connection-secrets:other"),
    });
    await connection(store, await connector({ slug: "good" }), null, active);
    const runtime = await caps.runtime({ orgId: ORG });
    expect(runtime.connections).toHaveLength(2);
    const conn = runtime.connections[0] as RuntimeConnection;
    const error = await caps.connect(conn).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PlugboardError);
    // An adapter's own client: the SDK carries the fault to `toUpstreamError`, which throws it.
    const wrapped = await conn.transport?.fetch(bad.url).catch((e: unknown) => e);
    expect(() => toUpstreamError(new Error("sdk", { cause: wrapped }))).toThrow(/decryption/);
  });

  test("an unreachable server is upstream_error, and the failed client is not kept", async () => {
    const { store, caps, connector } = setup();
    const mcp = await start({ auth: "none" });
    const c = await connector({ url: `${mcp.url}/missing` });
    await connection(store, c, null, active);
    const conn = only(await caps.runtime({ orgId: ORG }));
    expect((await failure(caps.connect(conn))).code).toBe("upstream_error");
    expect((await failure(caps.connect(conn))).code).toBe("upstream_error");
  });

  test("OAuth: a refresh keeps the cached client, a new connect replaces it", async () => {
    const { store, caps, connector } = setup();
    const authServer = await startAuthServer({ rotateRefreshTokens: true });
    closers.push(() => authServer.close());
    const mcp = await start({ auth: "oauth", authServer });
    const c = await connector({ url: mcp.mcpUrl });
    const oauthConnect = async () => {
      const started = await caps.api.connections.connect(alice, { id: c.id, scope: "shared" });
      if (started.status !== "redirect") throw new Error("no redirect");
      const target = await followAuthorization(started.url);
      const cookie = started.setCookie.split(";")[0] as string;
      const res = await caps.handler(new Request(target, { headers: { cookie } }));
      expect(res.headers.get("location")).toContain("plugboard=connected");
    };
    await oauthConnect();
    const conn = only(await caps.runtime({ orgId: ORG }));
    const client = await connect(caps, conn);
    expect(await listToolDefs(client)).toHaveLength(defaultTools.length);

    authServer.expireAccessTokens();
    await client.callTool({ name: "list_items" });
    expect(authServer.tokenRequests.filter((r) => r.grantType === "refresh_token")).toHaveLength(1);
    const next = only(await caps.runtime({ orgId: ORG }));
    expect(next.credentialsVersion).toBe(conn.credentialsVersion);
    expect(await caps.connect(next)).toBe(client);

    await oauthConnect();
    const after = only(await caps.runtime({ orgId: ORG }));
    expect(after.credentialsVersion).toBe((conn.credentialsVersion ?? 0) + 1);
    const replaced = await connect(caps, after);
    expect(replaced).not.toBe(client);
    await replaced.callTool({ name: "list_items" });

    // A store that cannot save the refreshed tokens is a server fault, wherever it surfaces.
    authServer.expireAccessTokens();
    const down = new Error("connect ECONNREFUSED db");
    const save = vi.spyOn(store.connections, "update").mockRejectedValue(down);
    const unsaved = await replaced.callTool({ name: "list_items" }).catch((e: unknown) => e);
    expect(() => toUpstreamError(unsaved)).toThrow(down);
    save.mockRestore();
    await oauthConnect();

    // The transport works for an adapter that builds its own client, as runtime.md §2 does.
    const { transport } = after;
    expect(transport?.authProvider).toBeDefined();
    const sdk = new StreamableHTTPClientTransport(new URL(transport?.url as string), {
      ...(transport?.authProvider && {
        fetch: transport.authProvider.wrapFetch(transport.fetch),
        authProvider: transport.authProvider,
      }),
    });
    const own = new Client({ name: "adapter", version: "1" });
    await own.connect(sdk);
    closers.unshift(() => own.close());
    authServer.expireAccessTokens();
    expect(await listToolDefs(own)).toHaveLength(defaultTools.length);

    // A dead grant: the call says so, and the next connect does not try.
    authServer.revokeTokens();
    expect((await failure(replaced.callTool({ name: "list_items" }))).code).toBe("auth_required");
    const dead = await failure(caps.connect(after));
    expect(dead.details).toMatchObject({ reason: "needs_reauth", scope: "shared" });
  });

  test("takes only connections of this instance's caps.runtime", async () => {
    const { store, caps, connector } = setup();
    await connection(store, await connector(), null, active);
    const conn = only(await caps.runtime({ orgId: ORG }));
    await expect(caps.connect({ ...conn })).rejects.toThrow(TypeError);
  });
});
