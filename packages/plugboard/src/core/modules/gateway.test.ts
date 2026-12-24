import { type FixtureTool, type McpFixture, startMcpServer } from "@ai-vita/plugboard-fixtures";
import {
  Client,
  type ClientOptions,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  accessTokenDisplayPrefix,
  generateAccessToken,
  hashAccessToken,
} from "../access-tokens.ts";
import type { PlugboardConfig } from "../config.ts";
import { createCrypto } from "../crypto.ts";
import { aad, encryptJson } from "../encrypted.ts";
import { gatewayListing } from "../gateway-tools.ts";
import { createMemoryStore } from "../memory-store.ts";
import type { ModuleDeps, Route } from "../module.ts";
import { plugboard } from "../plugboard.ts";
import { createRuntime } from "../runtime.ts";
import { sessionServer } from "../testing/session-server.ts";
import { connectionRow, connectorRow } from "../testing/store-contract.ts";
import { exposedName } from "../tool-names.ts";
import type {
  CheckedFetch,
  Connection,
  ConnectionSecrets,
  Connector,
  NewConnector,
  ToolCallEvent,
  ToolDef,
} from "../types.ts";
import { gatewayModule } from "./gateway.ts";

const ORIGIN = "http://localhost:3000";
const ENDPOINT = `${ORIGIN}/api/plugboard/mcp`;
const ORG = "org_a";
const SECRET = "s".repeat(32);
const crypto = createCrypto([SECRET]);

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (closers.length > 0) await closers.pop()?.();
});

const readOnly = { readOnlyHint: true };
const def = (name: string, annotations?: ToolDef["annotations"]): ToolDef => ({
  name,
  inputSchema: { type: "object" },
  ...(annotations && { annotations }),
});
const cached = (...tools: ToolDef[]) => ({ tools, fetchedAt: "2026-12-24T00:00:00.000Z" });
const text = (value: string) => [{ type: "text", text: value }];

/** A gateway over fixture servers, or over `fetch` as the only upstream. */
function setup({ fetch, ...overrides }: Partial<PlugboardConfig> & { fetch?: CheckedFetch } = {}) {
  const store = createMemoryStore();
  const events: ToolCallEvent[] = [];
  const caps = plugboard({
    baseURL: ORIGIN,
    secret: SECRET,
    store,
    getContext: async () => null,
    connectUrl: (c) => `/connect/${c.slug}`,
    onToolCall: (event) => {
      events.push(event);
    },
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
  let { handler } = caps;
  if (fetch) {
    const base = { config: caps.config, store, crypto, catalog: [], authorize: async () => {} };
    const deps: ModuleDeps = { ...base, fetch, runtime: createRuntime({ ...base, fetch }) };
    const [route] = gatewayModule.routes as [Route];
    handler = (req) => route.handle({ req, params: {}, ctx: null, deps, input: {} });
  }

  const connector = (row: Partial<NewConnector> = {}) =>
    store.connectors.create(connectorRow({ orgId: ORG, url: "https://mcp.example.com/", ...row }));

  /** An active connection: with an API key, or without credentials. */
  async function connect(to: Connector, ownerUserId: string | null, key?: string) {
    const row = await store.connections.upsertPending(
      connectionRow(to.id, { orgId: to.orgId, ownerUserId }),
    );
    const secrets: ConnectionSecrets = { headers: { "X-API-Key": key ?? "" } };
    return (await store.connections.update(to.orgId, row.id, {
      status: "active",
      authType: key === undefined ? "none" : "headers",
      ...(key !== undefined && {
        secrets: encryptJson(crypto, secrets, aad.connectionSecrets(row.id)),
      }),
    })) as Connection;
  }

  async function token(userId = "u_alice", orgId = ORG, expiresAt: Date | null = null) {
    const value = generateAccessToken();
    const row = await store.tokens.create({
      orgId,
      userId,
      name: "test",
      tokenHash: hashAccessToken(value),
      tokenPrefix: accessTokenDisplayPrefix(value),
      expiresAt,
      lastUsedAt: null,
    });
    return { value, id: row.id };
  }

  /** An MCP SDK client that uses the gateway as this user. */
  async function open(userId = "u_alice", orgId = ORG, options?: ClientOptions) {
    const { value } = await token(userId, orgId);
    const client = new Client({ name: "test", version: "1" }, options);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(ENDPOINT), {
        fetch: (input, init) => handler(new Request(input, init)),
        requestInit: { headers: { authorization: `Bearer ${value}` } },
      }),
    );
    closers.push(() => client.close());
    const names = async () => (await client.listTools()).tools.map((t) => t.name);
    const call = (name: string, args?: Record<string, unknown>) =>
      client.callTool({ name, ...(args && { arguments: args }) });
    return { client, names, call };
  }

  const post = (body: BodyInit, bearer?: string, headers: Record<string, string> = {}) =>
    handler(
      new Request(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(bearer !== undefined && { authorization: `Bearer ${bearer}` }),
          ...headers,
        },
        body,
      }),
    );

  return { store, handler, events, connector, connect, token, open, post };
}

async function start(options: Parameters<typeof startMcpServer>[0]): Promise<McpFixture> {
  const mcp = await startMcpServer(options);
  closers.push(() => mcp.close());
  return mcp;
}

describe("an MCP client over two connectors", () => {
  test.each([
    ["legacy", undefined],
    ["modern", { versionNegotiation: { mode: "auto" } }],
  ] as const)("lists and calls their tools (%s protocol)", async (era, options) => {
    const { store, events, connector, connect, open } = setup();
    const notes = await start({ auth: "none" });
    const items = await start({ auth: "headers", expectedHeader: "team-key" });
    const alpha = await connector({ slug: "alpha", title: "Alpha", url: notes.mcpUrl });
    const beta = await connector({ slug: "beta", title: "Beta", url: items.mcpUrl });
    const shared = await connect(beta, null, "team-key");
    await connect(alpha, "u_alice");

    const { client, call } = await open("u_alice", ORG, options);
    expect(client.getProtocolEra()).toBe(era);
    expect(client.getServerVersion()?.name).toBe("Plugboard");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "alpha_create_item",
      "alpha_delete_item",
      "alpha_echo",
      "alpha_list_items",
      "alpha_notes_search",
      "beta_create_item",
      "beta_delete_item",
      "beta_echo",
      "beta_list_items",
      "beta_notes_search",
    ]);
    expect(tools.find((t) => t.name === "beta_echo")).toMatchObject({
      description: "[Beta] Answers its input back.",
      inputSchema: { type: "object", required: ["text"] },
      annotations: { readOnlyHint: true },
    });
    // The listing refreshed the caches.
    expect((await store.connectors.get(ORG, beta.id))?.tools?.tools).toHaveLength(5);

    const echoed = await call("beta_echo", { text: "hi" });
    expect(echoed).toMatchObject({ content: text("hi"), structuredContent: { text: "hi" } });
    expect(echoed.isError).toBeUndefined();
    await call("alpha_notes_search", { query: "roadmap" });
    await call("alpha_list_items");
    expect(items.toolCalls).toEqual([{ name: "echo", arguments: { text: "hi" } }]);
    expect(notes.toolCalls).toEqual([
      { name: "notes.search", arguments: { query: "roadmap" } },
      { name: "list_items", arguments: {} },
    ]);
    expect(events).toHaveLength(3);
    expect(events[0]).toEqual({
      orgId: ORG,
      userId: "u_alice",
      connectorId: beta.id,
      connectionId: shared.id,
      tool: "echo",
      exposedName: "beta_echo",
      via: "gateway",
      input: { text: "hi" },
      ok: true,
      durationMs: expect.any(Number),
    });
  });
});

describe("authentication", () => {
  const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

  test("401 without a valid token, before the body is read", async () => {
    const { store, connector, connect, token, post } = setup();
    await connect(await connector(), null);
    const expired = await token("u_alice", ORG, new Date(Date.now() - 1));
    const deleted = await token();
    await store.tokens.delete(ORG, "u_alice", deleted.id);
    const list = vi.spyOn(store.connectors, "list");
    const huge = "x".repeat(2 * 1024 * 1024);
    for (const bearer of [undefined, "", "nope", generateAccessToken(), expired.value]) {
      const res = await post(huge, bearer);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
      expect(await res.json()).toMatchObject({ error: { code: "unauthorized" } });
    }
    expect((await post(ping, deleted.value)).status).toBe(401);
    expect(list).not.toHaveBeenCalled();
  });

  test("a token stops working for a client that is connected already", async () => {
    const { store, open } = setup();
    const { names } = await open();
    expect(await names()).toEqual([]);
    const [row] = await store.tokens.list(ORG, "u_alice");
    await store.tokens.delete(ORG, "u_alice", row?.id as string);
    await expect(names()).rejects.toThrow();
  });

  test("GET and DELETE are 405, and a body over 1 MB is 413", async () => {
    const { handler, token, post } = setup();
    const { value } = await token();
    for (const method of ["GET", "DELETE"]) {
      const headers = { authorization: `Bearer ${value}` };
      const res = await handler(new Request(ENDPOINT, { method, headers }));
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    const res = await post(`"${"x".repeat(1024 * 1024)}"`, value);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: "too_large" } });
    expect((await post("{", value)).status).toBe(400);
  });

  test("a batch is refused before any of it runs", async () => {
    const { store, connector, connect, token, post } = setup();
    await connect(await connector(), null);
    const list = vi.spyOn(store.connectors, "list");
    const res = await post(` \n[${ping},${ping}]`, (await token()).value);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ id: null, error: { code: -32600 } });
    expect(list).not.toHaveBeenCalled();
  });
});

describe("whose connection is used", () => {
  /** An upstream that answers every call with the API key it got. */
  const whoami = () => {
    const server = sessionServer({ unknownSession: 404, tools: [def("whoami", readOnly)] });
    const fetch: CheckedFetch = async (input, init) => {
      const message = JSON.parse(String(init.body ?? "{}")) as { id?: number; method?: string };
      if (message.method !== "tools/call") return server.fetch(input, init);
      const key = new Headers(init.headers).get("x-api-key");
      return Response.json({ jsonrpc: "2.0", id: message.id, result: { content: text(`${key}`) } });
    };
    return fetch;
  };

  test("a member never reaches another member's or another organization's connection", async () => {
    const { connector, connect, open, events } = setup({ fetch: whoami() });
    const tools = cached(def("whoami", readOnly));
    const mine = await connector({ slug: "mine", tools });
    await connect(mine, "u_alice", "alice-key");
    await connect(mine, "u_bob", "bob-key");
    // The same user id in another organization, whose connector has the same slug.
    const theirs = await connector({ orgId: "org_b", slug: "mine", tools });
    await connect(theirs, "u_alice", "b-key");
    const only = await connector({ orgId: "org_b", slug: "only-b", tools });
    await connect(only, null, "only-b-key");

    for (const [user, org, key] of [
      ["u_alice", ORG, "alice-key"],
      ["u_bob", ORG, "bob-key"],
      ["u_alice", "org_b", "b-key"],
    ] as const) {
      const { names, call } = await open(user, org);
      expect(await names()).toEqual(
        org === ORG ? ["mine_whoami"] : ["mine_whoami", "only-b_whoami"],
      );
      expect((await call("mine_whoami")).content).toEqual(text(key));
    }
    const alice = await open("u_alice");
    expect((await alice.call("only-b_whoami")).content).toEqual(
      text('Unknown tool "only-b_whoami". Did you mean mine_whoami?'),
    );
    expect(events.map((e) => e.orgId)).toEqual([ORG, ORG, "org_b"]);

    // Carol has no connection: she is asked to connect, not served by someone else's.
    const carol = await open("u_carol");
    expect(await carol.names()).toEqual(["mine_whoami"]);
    expect(await carol.call("mine_whoami")).toMatchObject({ isError: true });
  });
});

describe("policy (gateway.md §4)", () => {
  const tools: FixtureTool[] = [
    { name: "read", annotations: { readOnlyHint: true } },
    { name: "write", annotations: { title: "Write", idempotentHint: true } },
    { name: "drop" },
  ];
  async function over(policy: NewConnector["policy"]) {
    const s = setup();
    const mcp = await start({ auth: "none", tools });
    const c = await s.connector({ url: mcp.mcpUrl, policy });
    await s.connect(c, null);
    return { ...s, mcp, c };
  }

  test("Block tools are not listed, and fail like a name that does not exist", async () => {
    const { mcp, c, store, events, open } = await over({ tools: { drop: "block" } });
    const { names, call } = await open();
    expect(await names()).toEqual(["notion_read", "notion_write"]);
    const refused = await call("notion_drop");
    expect(refused).toMatchObject({
      isError: true,
      content: text('Unknown tool "notion_drop". Did you mean notion_read, notion_write?'),
    });

    // The server is not asked about a tool that the cache knows.
    const refresh = vi.spyOn(store.connectors, "get");
    await call("notion_drop");
    expect(refresh).not.toHaveBeenCalled();

    // The policy of now counts, not the one that the client listed under.
    await store.connectors.update(ORG, c.id, { policy: { default: "block" } });
    expect((await call("notion_read")).content).toEqual(text('Unknown tool "notion_read".'));
    expect(mcp.toolCalls).toEqual([]);
    expect(events).toEqual([]);
  });

  test("a Block tool that the cache lacks is refused too", async () => {
    const { mcp, open } = await over({ tools: { drop: "block" } });
    const { call } = await open();
    expect((await call("notion_drop")).content).toEqual(
      text('Unknown tool "notion_drop". Did you mean notion_read, notion_write?'),
    );
    expect(mcp.toolCalls).toEqual([]);
  });

  test("Ask tools are marked so that the client asks, whatever their server says", async () => {
    const { mcp, open } = await over({ tools: { read: "ask" } });
    const { client, call } = await open();
    const listed = (await client.listTools()).tools;
    expect(Object.fromEntries(listed.map((t) => [t.name, t.annotations]))).toEqual({
      notion_read: { readOnlyHint: false, destructiveHint: true },
      notion_write: {
        title: "Write",
        idempotentHint: true,
        readOnlyHint: false,
        destructiveHint: true,
      },
      notion_drop: { readOnlyHint: false, destructiveHint: true },
    });
    expect((await call("notion_write")).isError).toBeUndefined();
    expect(mcp.toolCalls.map((x) => x.name)).toEqual(["write"]);
  });

  test('gatewayAsk "hide" hides and refuses Ask tools', async () => {
    const { mcp, open } = await over({ gatewayAsk: "hide" });
    const { names, call } = await open();
    expect(await names()).toEqual(["notion_read"]);
    for (const name of ["notion_write", "notion_drop"]) {
      expect((await call(name)).content).toEqual(
        text(`Unknown tool "${name}". Did you mean notion_read?`),
      );
    }
    expect(mcp.toolCalls).toEqual([]);
    expect((await call("notion_read")).isError).toBeUndefined();
  });
});

describe("connections that need the user", () => {
  test("an unconnected connector's cached tools ask to connect", async () => {
    const { connector, open, events } = setup();
    const c = await connector({ tools: cached(def("search", readOnly)) });
    const { names, call } = await open();
    expect(await names()).toEqual(["notion_search"]);
    expect(await call("notion_search", { q: 1 })).toMatchObject({
      isError: true,
      content: text(`Connect your Notion account to use this tool: ${ORIGIN}/connect/notion`),
    });
    expect(events).toMatchObject([
      { connectorId: c.id, connectionId: null, ok: false, error: { code: "auth_required" } },
    ]);
  });

  test("a rejected key asks to connect too, and the URL is optional and may be absolute", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [connectUrl, tail] of [
      [undefined, ""],
      [() => "https://other.example/c", ": https://other.example/c"],
    ] as const) {
      const { connector, connect, open, events } = setup({
        connectUrl,
        fetch: async () => new Response("no", { status: 401 }),
      });
      await connect(await connector({ tools: cached(def("search", readOnly)) }), null, "dead");
      const { names, call } = await open();
      expect(await names()).toEqual(["notion_search"]);
      expect((await call("notion_search")).content).toEqual(
        text(`Connect your Notion account to use this tool${tail}`),
      );
      expect(events).toHaveLength(1);
      // Also when the name first has to be looked for in the live list. No tool, so no event.
      expect((await call("notion_other")).content).toEqual(
        text(`Connect your Notion account to use this tool${tail}`),
      );
      expect(events).toHaveLength(1);
    }
    // The tools themselves say it, so it is not a warning for the host's log.
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("tool names", () => {
  test("an unknown name gets the three closest ones", async () => {
    const { connector, open } = setup();
    const tools = ["search", "search_all", "fetch", "create_page"].map((n) => def(n, readOnly));
    await connector({ tools: cached(...tools) });
    const { call } = await open();
    expect((await call("notion_serach")).content).toEqual(
      text(
        'Unknown tool "notion_serach". ' +
          "Did you mean notion_search, notion_fetch, notion_search_all?",
      ),
    );
    // The client picks the name, so its length must not cost time or come back in full.
    const long = await call(`notion_${"x".repeat(500_000)}`);
    expect(JSON.stringify(long).length).toBeLessThan(300);
  });

  test("members whose own connections list different tools each keep theirs", async () => {
    const servers: Record<string, ReturnType<typeof sessionServer>> = {
      "alice-key": sessionServer({
        unknownSession: 404,
        tools: [def("search", readOnly), def("admin_tool"), def("a.b"), def("a_b")],
      }),
      "bob-key": sessionServer({ unknownSession: 404, tools: [def("search", readOnly)] }),
    };
    const { connector, connect, open } = setup({
      fetch: (input, init) => {
        const key = new Headers(init.headers).get("x-api-key") ?? "";
        return (servers[key] as ReturnType<typeof sessionServer>).fetch(input, init);
      },
    });
    const c = await connector();
    await connect(c, "u_alice", "alice-key");
    await connect(c, "u_bob", "bob-key");
    const alice = await open("u_alice");
    const bob = await open("u_bob");

    // Names that clash are hashed in the first listing already, as every later request sees them.
    const hashed = ["a.b", "a_b"].map((name) => exposedName("notion", name, true));
    const own = ["notion_admin_tool", ...hashed, "notion_search"].sort();
    expect((await alice.names()).sort()).toEqual(own);
    for (const name of own) {
      // Bob's listing replaces the cache that they share.
      expect(await bob.names()).toEqual(["notion_search"]);
      expect((await alice.call(name)).isError).toBeUndefined();
    }
    // The cache has Alice's tools now, which Bob's connection does not list.
    await alice.names();
    expect(await bob.names()).toEqual(["notion_search"]);
    expect((await bob.call("notion_admin_tool")).content).toEqual(
      text('Unknown tool "notion_admin_tool". Did you mean notion_search?'),
    );
  });
});

describe("failures", () => {
  const KEY = "team-key-1";
  const rpc = (init: RequestInit) =>
    JSON.parse(String(init.body ?? "{}")) as { id?: number; method?: string };

  /** One connector whose server fails `method` as `respond` says. */
  async function failing(
    method: string,
    respond: (id: number | undefined) => Response | Promise<Response>,
    listed: unknown[] = [def("echo", readOnly)],
  ) {
    const server = sessionServer({ unknownSession: 404, tools: listed });
    const s = setup({
      fetch: async (input, init) => {
        const message = rpc(init);
        return message.method === method ? respond(message.id) : server.fetch(input, init);
      },
    });
    const c = await s.connector({ tools: cached(def("cached_tool", readOnly)) });
    await s.connect(c, null, KEY);
    return { ...s, c, server };
  }

  test("a server that cannot be listed keeps its cached tools and does not stop others", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { connector, connect, open } = await failing(
      "tools/list",
      () => new Response(`no ${KEY}`, { status: 500 }),
    );
    const mcp = await connector({ slug: "other", tools: cached(def("x", readOnly)) });
    await connect(mcp, null, KEY);
    const { names } = await open();
    expect(await names()).toEqual(["notion_cached_tool", "other_x"]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]?.[0])).toContain("no [redacted]");
  });

  test.each(["initialize", "tools/list"])("gives up on a server that hangs at %s", async (at) => {
    const before = gatewayListing.timeoutMs;
    gatewayListing.timeoutMs = 50;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { open } = await failing(at, () => new Promise<never>(() => {}));
      const { names, call } = await open();
      expect(await names()).toEqual(["notion_cached_tool"]);
      expect((await call("notion_new_tool")).content).toEqual(
        text("The MCP server failed: The server did not list its tools within 0.05 s"),
      );
    } finally {
      gatewayListing.timeoutMs = before;
    }
  });

  test("an upstream error is a tool error without the credentials", async () => {
    const error = { code: -32602, message: `bad input for ${KEY}` };
    const { open, events } = await failing("tools/call", (id) =>
      Response.json({ jsonrpc: "2.0", id, error }),
    );
    const { call } = await open();
    const result = await call("notion_cached_tool");
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("bad input for [redacted]");
    expect(events).toMatchObject([{ ok: false, error: { code: "upstream_error" } }]);
    expect(JSON.stringify([result, events])).not.toContain(KEY);
  });

  test("a tool's own error reaches the client whole, without the key, and the host", async () => {
    const own = (key: string) => ({
      content: text(`No page for ${key}`),
      structuredContent: { key, found: 0 },
      isError: true,
      _meta: { "x.test/a": 1 },
    });
    const { open, events } = await failing("tools/call", (id) =>
      Response.json({ jsonrpc: "2.0", id, result: own(KEY) }),
    );
    const { call } = await open();
    expect(await call("notion_cached_tool")).toEqual(own("[redacted]"));
    expect(events).toMatchObject([
      { ok: false, error: { code: "upstream_error", message: "No page for [redacted]" } },
    ]);
  });

  test("an error result that cannot be redacted is still a reported tool error", async () => {
    const structuredContent = `{"a":${"[".repeat(5000)}${"]".repeat(5000)}}`;
    const { open, events } = await failing(
      "tools/call",
      (id) =>
        new Response(
          `{"jsonrpc":"2.0","id":${id},"result":{"content":[],"isError":true,` +
            `"structuredContent":${structuredContent}}}`,
          { headers: { "content-type": "application/json" } },
        ),
    );
    const { call } = await open();
    expect(await call("notion_cached_tool")).toMatchObject({ isError: true });
    expect(events).toMatchObject([{ ok: false, error: { code: "upstream_error" } }]);
  });

  test("a tool that is listed twice is offered once", async () => {
    const twice = [def("echo", readOnly), def("echo")];
    const { open } = await failing("nothing", () => new Response(), twice);
    expect(await (await open()).names()).toEqual(["notion_echo"]);
  });

  test("a result is not checked against the output schema of an earlier listing", async () => {
    const outputSchema = { type: "object", required: ["id"], properties: { id: {} } };
    const { open } = await failing("nothing", () => new Response(), [
      { ...def("echo", readOnly), outputSchema },
    ]);
    const { names, call } = await open();
    expect(await names()).toEqual(["notion_echo"]);
    expect((await call("notion_echo")).content).toEqual(text("called in s1"));
  });

  test("a listing counts for its request even when the cache cannot keep it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { store, open } = await failing("nothing", () => new Response());
    vi.spyOn(store.connectors, "update").mockRejectedValue(new Error("read-only replica"));
    const { names, call } = await open();
    expect(await names()).toEqual(["notion_echo"]);
    expect((await call("notion_echo")).content).toEqual(text("called in s1"));
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test("a store failure shows the client nothing of it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, open, events } = await failing("nothing", () => new Response());
    const { names, call } = await open();
    const down = new Error("connect ECONNREFUSED db.internal");

    // The connection's row cannot be read: that connector's call fails, and its cache is listed.
    vi.spyOn(store.connections, "get").mockRejectedValue(down);
    expect(await names()).toEqual(["notion_cached_tool"]);
    expect((await call("notion_cached_tool")).content).toEqual(
      text("Plugboard could not read or write its own data"),
    );
    expect(events).toMatchObject([{ ok: false, error: { code: "internal" } }]);

    // Nothing can be read.
    vi.spyOn(store.connectors, "list").mockRejectedValue(down);
    for (const work of [names(), call("notion_cached_tool")]) {
      const error = await work.catch((e: unknown) => e);
      expect(String(error)).toContain("Internal error");
      expect(String(error)).not.toContain("ECONNREFUSED");
    }
    expect(logged).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(events)).not.toContain("ECONNREFUSED");
  });

  test.each(["initialize", "tools/call"])("a client that goes away during %s", async (at) => {
    let started = () => {};
    let left = () => {};
    const gone = new Promise<void>((resolve) => {
      left = resolve;
    });
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const methods: (string | undefined)[] = [];
    const server = sessionServer({ unknownSession: 404 });
    const { connector, connect, token, handler, events } = setup({
      fetch: async (input, init) => {
        const { method } = rpc(init);
        methods.push(method);
        if (method !== at) return server.fetch(input, init);
        started();
        if (at === "tools/call") return new Promise(() => {});
        await gone;
        return server.fetch(input, init);
      },
    });
    await connect(await connector({ tools: cached(def("slow", readOnly)) }), null);
    const { value } = await token();
    const abort = new AbortController();
    const response = handler(
      new Request(ENDPOINT, {
        method: "POST",
        signal: abort.signal,
        headers: {
          authorization: `Bearer ${value}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "notion_slow" },
        }),
      }),
    );
    response.catch(() => {});
    await running;
    abort.abort();
    left();
    await vi.waitFor(() => expect(events).toMatchObject([{ ok: false, tool: "slow" }]));
    // Cancels the upstream call, or never makes it.
    if (at === "tools/call") {
      await vi.waitFor(() => expect(methods).toContain("notifications/cancelled"));
    } else {
      expect(methods).not.toContain("tools/call");
    }
  });
});
