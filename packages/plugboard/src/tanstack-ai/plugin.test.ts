import {
  followAuthorization,
  type McpFixture,
  startAuthServer,
  startMcpServer,
} from "@ai-vita/plugboard-fixtures";
import {
  acceptedContent,
  createMcpHandler,
  inputRequired,
  McpServer,
} from "@modelcontextprotocol/server";
import { type AnyTool, type ModelMessage, type TextOptions, toolDefinition } from "@tanstack/ai";
import { FakeTextAdapter } from "@tanstack/ai/testing";
import {
  type AuthRequest,
  createHarnessHost,
  defineHarness,
  type HarnessUser,
} from "@tanstack/ai-harness";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { Caps, PlugboardConfig } from "../core/config.ts";
import { createCrypto } from "../core/crypto.ts";
import { aad, encryptJson } from "../core/encrypted.ts";
import { PlugboardError } from "../core/errors.ts";
import { createMemoryStore } from "../core/memory-store.ts";
import { plugboard } from "../core/plugboard.ts";
import { createRuntime } from "../core/runtime.ts";
import { sessionServer } from "../core/testing/session-server.ts";
import { connectionRow, connectorRow } from "../core/testing/store-contract.ts";
import type {
  CheckedFetch,
  Connection,
  ConnectionSecrets,
  Connector,
  NewConnector,
  ToolCallEvent,
} from "../core/types.ts";
import { listing } from "./clients.ts";
import { type PlugboardPluginOptions, plugboardPlugin } from "./index.ts";

const ORG = "org_a";
const SECRET = "s".repeat(32);
const URL_ = "https://mcp.example.com/mcp";
const crypto = createCrypto([SECRET]);
const alice: HarnessUser = { id: "u_alice", tenantId: ORG };
const bob: HarnessUser = { id: "u_bob", tenantId: ORG };

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (closers.length > 0) await closers.pop()?.();
});

const cache = (...names: string[]) => ({
  tools: names.map((name) => ({ name, inputSchema: { type: "object" } })),
  fetchedAt: "2026-12-24T00:00:00.000Z",
});
const allowAll = { policy: { default: "allow" } } as const;

const textOf = (content: ModelMessage["content"]): string =>
  typeof content === "string"
    ? content
    : (content ?? []).map((part) => (part.type === "text" ? part.content : "")).join("");

/**
 * A model that makes the tool calls the user message lists as JSON, one per model call, and then
 * answers with their results, one per line.
 */
class ScriptedModel extends FakeTextAdapter<"scripted"> {
  /** The tools that the last model call was offered. */
  tools: NonNullable<TextOptions["tools"]> = [];
  /** The system prompts of the last model call. */
  system = "";

  constructor() {
    super("scripted", {});
  }

  override chatStream(options: TextOptions) {
    this.appendResponses([
      ({ request }) => {
        this.tools = request.tools ?? [];
        this.system = JSON.stringify(request.systemPrompts ?? []);
        const from = request.messages.findLastIndex((m) => m.role === "user");
        const results = request.messages.slice(from + 1).filter((m) => m.role === "tool");
        const calls = JSON.parse(textOf(request.messages[from]?.content ?? "[]"));
        const next = calls[results.length];
        if (next) return { toolCalls: [{ name: next[0], input: next[1] ?? {} }] };
        return { text: results.map((m) => m.error ?? textOf(m.content)).join("\n") };
      },
    ]);
    return super.chatStream(options);
  }

  names(): string[] {
    return this.tools.map((tool) => tool.name);
  }
}

const calls = (...list: [name: string, input?: unknown][]) => JSON.stringify(list);

function setup({ fetch, ...overrides }: Partial<PlugboardConfig> & { fetch?: CheckedFetch } = {}) {
  const store = createMemoryStore();
  const events: ToolCallEvent[] = [];
  let caps: Caps = plugboard({
    baseURL: "http://localhost:3000",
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
  if (fetch) {
    const { config } = caps;
    const authorize = async () => {};
    caps = { ...caps, ...createRuntime({ config, store, crypto, catalog: [], authorize, fetch }) };
  }

  const connector = (row: Partial<NewConnector> = {}) =>
    store.connectors.create(connectorRow({ orgId: ORG, url: URL_, ...row }));

  /** An active connection: with an API key, or without credentials. */
  async function connect(to: Connector, ownerUserId: string | null, key?: string) {
    const row = await store.connections.upsertPending(
      connectionRow(to.id, { orgId: ORG, ownerUserId }),
    );
    const secrets: ConnectionSecrets = { headers: { "X-API-Key": key ?? "" } };
    return (await store.connections.update(ORG, row.id, {
      status: "active",
      authType: key === undefined ? "none" : "headers",
      ...(key !== undefined && {
        secrets: encryptJson(crypto, secrets, aad.connectionSecrets(row.id)),
      }),
    })) as Connection;
  }

  /** A harness with the plugin, and one open session. */
  async function open(
    user: HarnessUser = alice,
    tools: AnyTool[] = [],
    options?: PlugboardPluginOptions,
  ) {
    const model = new ScriptedModel();
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const host = createHarnessHost({ logger });
    closers.push(() => host.close());
    const harness = defineHarness({
      name: "test/assistant",
      adapter: model,
      tools,
      plugins: () => [plugboardPlugin(caps, options)],
    });
    const session = await host.open(harness, { threadId: "thread", user });
    const authRequests: AuthRequest[] = [];
    session.onAuthRequired(({ operationId: _id, ...request }) => authRequests.push(request));
    return { model, logger, session, authRequests };
  }

  /** An organization skill, or a personal one of `owner`. */
  const skill = (name: string, body: string, owner?: HarnessUser, extra: SkillFile[] = []) =>
    caps.api.skills.create(
      { userId: owner?.id ?? "u_admin", orgId: ORG, role: owner ? "member" : "admin" },
      {
        scope: owner ? "personal" : "org",
        files: [
          {
            path: "SKILL.md",
            content: `---\nname: ${name}\ndescription: About ${name}. ${body}\n---\n\n${body}\n`,
          },
          ...extra,
        ],
      },
    );

  return { store, caps, events, connector, connect, open, skill };
}

interface SkillFile {
  path: string;
  content: string;
}

const startServer = async (
  options: Parameters<typeof startMcpServer>[0] = { auth: "none" },
): Promise<McpFixture> => {
  const mcp = await startMcpServer(options);
  closers.push(() => mcp.close());
  return mcp;
};

/** A server built per request, behind the checked fetch's signature. */
function serve(build: (server: McpServer, request: Request) => void) {
  const handler = createMcpHandler(({ requestInfo }) => {
    const server = new McpServer({ name: "test", version: "1" });
    build(server, requestInfo as Request);
    return server;
  });
  closers.push(() => handler.close());
  const methods: string[] = [];
  const fetch: CheckedFetch = async (input, { purpose: _purpose, ...init }) => {
    if (init.method === "POST") methods.push(JSON.parse(String(init.body)).method);
    return handler.fetch(new Request(input, init));
  };
  return { fetch, methods };
}

const readOnly = { annotations: { readOnlyHint: true } };
const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

/** Answers `whoami` with the API key of the request. */
const whoami = () =>
  serve((server, request) => {
    server.registerTool("whoami", readOnly, () => text(request.headers.get("x-api-key") ?? "none"));
  });

describe("per turn", () => {
  test("two users of one session each use their own personal connection", async () => {
    const { fetch } = whoami();
    const { events, connector, connect, open } = setup({ fetch });
    const c = await connector();
    const mine = await connect(c, alice.id, "alice-key");
    const theirs = await connect(c, bob.id, "bob-key");
    const { session, authRequests } = await open();
    const call = calls(["notion_whoami"]);
    expect((await session.send(call, { user: alice })).text).toBe("alice-key");
    expect((await session.send(call, { user: bob })).text).toBe("bob-key");
    expect((await session.send(call, { user: alice })).text).toBe("alice-key");

    const event = { orgId: ORG, connectorId: c.id, tool: "whoami", exposedName: "notion_whoami" };
    expect(events).toEqual(
      [mine, theirs, mine].map((row) => ({
        ...event,
        userId: row.ownerUserId,
        connectionId: row.id,
        via: "harness",
        input: {},
        ok: true,
        durationMs: expect.any(Number),
      })),
    );

    // A third member has no connection, and never gets someone else's.
    const carol = { id: "u_carol", tenantId: ORG };
    expect((await session.send(call, { user: carol })).text).toContain("Sign in to notion first");
    expect(authRequests).toEqual([{ connector: "notion", url: "/connect/notion" }]);
  });

  test("turns and sessions share one client per connection", async () => {
    const { fetch, methods } = whoami();
    const { connector, connect, open } = setup({ fetch });
    await connect(await connector(), null, "team-key");
    for (const user of [alice, bob]) {
      const { session } = await open(user);
      const turns = await Promise.all([
        session.send(calls(["notion_whoami"])),
        session.send(calls(["notion_whoami"])),
      ]);
      expect(turns.map((turn) => turn.text)).toEqual(["team-key", "team-key"]);
    }
    expect(methods.filter((method) => method === "server/discover")).toHaveLength(1);
  });

  test("turns that list at the same moment all get the tools", async () => {
    const server = whoami();
    let waiting = 0;
    const { connector, connect, open } = setup({
      fetch: async (input, init) => {
        const isList = init.method === "POST" && String(init.body).includes('"tools/list"');
        if (isList) {
          waiting++;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return server.fetch(input, init);
      },
    });
    await connect(await connector(), null, "team-key");
    const sessions = [(await open(alice)).session, (await open(bob)).session];
    const turns = await Promise.all(sessions.map((s) => s.send(calls(["notion_whoami"]))));
    expect(turns.map((turn) => turn.text)).toEqual(["team-key", "team-key"]);
    expect(waiting).toBe(1);
  });

  test("a turn without a tenant gets nothing", async () => {
    const { caps, connector, connect, open } = setup();
    await connect(await connector({ tools: cache("search") }), null);
    const runtime = vi.spyOn(caps, "runtime");
    const { session, model } = await open({ id: "u_alice" });
    await session.send(calls());
    expect(model.names()).toEqual([]);
    expect(runtime).not.toHaveBeenCalled();
  });
});

describe("credentials", () => {
  test("OAuth: a turn refreshes an expired token, and a new sign-in is used", async () => {
    const authServer = await startAuthServer({ rotateRefreshTokens: true });
    closers.push(() => authServer.close());
    const mcp = await startServer({ auth: "oauth", authServer });
    const admin = { userId: alice.id, orgId: ORG, role: "admin" } as const;
    const { caps, connector, open } = setup({ getContext: async () => admin });
    const c = await connector({ url: mcp.mcpUrl });
    const signIn = async () => {
      const started = await caps.api.connections.connect(admin, { id: c.id, scope: "personal" });
      if (started.status !== "redirect") throw new Error("no redirect");
      const target = await followAuthorization(started.url);
      const cookie = started.setCookie.split(";")[0] as string;
      const res = await caps.handler(new Request(target, { headers: { cookie } }));
      expect(res.headers.get("location")).toContain("plugboard=connected");
    };
    await signIn();
    const { session } = await open();
    const call = calls(["notion_echo", { text: "hi" }]);
    expect((await session.send(call)).text).toContain("hi");
    authServer.expireAccessTokens();
    expect((await session.send(call)).text).toContain("hi");
    expect(authServer.tokenRequests.filter((r) => r.grantType === "refresh_token")).toHaveLength(1);

    authServer.revokeTokens();
    expect((await session.send(call)).text).toContain("Sign in to notion first");
    await signIn();
    expect((await session.send(call)).text).toContain("hi");
  });

  test("a new API key is used from the next turn on", async () => {
    const { store, connector, connect, open } = setup({ fetch: whoami().fetch });
    const row = await connect(await connector(), null, "old-key");
    const { session } = await open();
    expect((await session.send(calls(["notion_whoami"]))).text).toBe("old-key");
    const secrets: ConnectionSecrets = { headers: { "X-API-Key": "new-key" } };
    await store.connections.update(ORG, row.id, {
      credentialsVersion: row.credentialsVersion + 1,
      secrets: encryptJson(crypto, secrets, aad.connectionSecrets(row.id)),
    });
    expect((await session.send(calls(["notion_whoami"]))).text).toBe("new-key");
  });

  test.each(["tools/list", "tools/call"])("a key echoed by %s is removed", async (method) => {
    const KEY = "key-12345";
    const server = whoami();
    const { events, connector, connect, open } = setup({
      fetch: async (input, init) => {
        const message = init.method === "POST" ? JSON.parse(String(init.body)) : {};
        if (message.method !== method) return server.fetch(input, init);
        const error = { code: -32001, message: `no ${KEY}` };
        return Response.json({ jsonrpc: "2.0", id: message.id, error });
      },
      onToolCall: (event) => {
        events.push(event);
      },
    });
    await connect(await connector({ tools: cache("whoami"), ...allowAll }), null, KEY);
    const { session, logger } = await open();
    const turn = await session.send(calls(["notion_whoami"]));
    expect(turn.text).toContain("no [redacted]");
    expect(events[0]?.error?.message).toContain("no [redacted]");
    expect(JSON.stringify([turn.text, events, logger.warn.mock.calls])).not.toContain(KEY);
  });
});

describe("policy", () => {
  test("Block tools are absent, Ask tools wait for approval, the rest run", async () => {
    const mcp = await startServer();
    const { store, events, connector, connect, open } = setup();
    const c = await connector({ url: mcp.mcpUrl, policy: { tools: { delete_item: "block" } } });
    await connect(c, null);
    const { session, model } = await open();

    const read = await session.send(calls(["notion_notes_search", { query: "x" }]));
    expect(read.text).toBe('{"query":"x"}');
    expect(model.names()).toEqual([
      "notion_create_item",
      "notion_echo",
      "notion_list_items",
      "notion_notes_search",
    ]);
    expect(model.tools.filter((t) => t.needsApproval).map((t) => t.name)).toEqual([
      "notion_create_item",
    ]);
    // What an approval UI shows is the server's own name.
    expect(model.tools[3]?.metadata?.mcp).toMatchObject({
      serverToolName: "notes.search",
      annotations: { readOnlyHint: true },
    });
    // The cache holds the definitions as the server listed them.
    const cached = (await store.connectors.get(ORG, c.id))?.tools?.tools ?? [];
    expect(cached.map((t) => t.name)).toContain("delete_item");
    expect(cached.every((t) => t.title === undefined)).toBe(true);

    mcp.toolCalls.length = 0;
    events.length = 0;
    const asked = await session.send(calls(["notion_create_item", { title: "New" }]));
    expect(asked.interrupts).toHaveLength(1);
    expect(mcp.toolCalls).toEqual([]);
    expect(events).toEqual([]);

    await session.resolve({
      resume: [
        {
          interruptId: asked.interrupts?.[0]?.id as string,
          status: "resolved",
          payload: { approved: true },
        },
      ],
    });
    await session.whenIdle();
    expect(mcp.toolCalls).toEqual([{ name: "create_item", arguments: { title: "New" } }]);
    expect(events).toMatchObject([{ tool: "create_item", input: { title: "New" }, ok: true }]);
  });

  test("a tool blocked while its approval waits does not run", async () => {
    const mcp = await startServer();
    const { store, connector, connect, open } = setup();
    const c = await connector({ url: mcp.mcpUrl });
    await connect(c, null);
    const { session } = await open();
    const asked = await session.send(calls(["notion_create_item", { title: "New" }]));
    await store.connectors.update(ORG, c.id, { policy: { tools: { create_item: "block" } } });
    await session.resolve({
      resume: [
        {
          interruptId: asked.interrupts?.[0]?.id as string,
          status: "resolved",
          payload: { approved: true },
        },
      ],
    });
    await session.whenIdle();
    expect(mcp.toolCalls).toEqual([]);
  });

  test("a live tool whose name is taken is left out; a blocked one takes no name", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mcp = await startServer({ auth: "none", tools: [{ name: "a.b" }, { name: "a_b" }] });
    const { store, connector, connect, open } = setup();
    const c = await connector({ url: mcp.mcpUrl, ...allowAll });
    await connect(c, null);
    const { session, model } = await open();
    const serverToolName = () => model.tools[0]?.metadata?.mcp.serverToolName;
    await session.send(calls());
    expect(model.names()).toEqual(["notion_a_b"]);
    expect(serverToolName()).toBe("a.b");
    expect(warn).toHaveBeenCalledTimes(1);

    await store.connectors.update(ORG, c.id, {
      tools: null,
      policy: { default: "allow", tools: { "a.b": "block" } },
    });
    await session.send(calls());
    expect(model.names()).toEqual(["notion_a_b"]);
    expect(serverToolName()).toBe("a_b");
  });

  test("cached tools follow the same rules", async () => {
    const { connector, open } = setup();
    await connector({
      tools: cache("notes.search", "drop"),
      policy: { default: "ask", tools: { drop: "block" } },
    });
    const { session, model } = await open();
    await session.send(calls());
    expect(model.tools).toMatchObject([
      {
        name: "notion_notes_search",
        needsApproval: true,
        metadata: { mcp: { serverToolName: "notes.search", title: "notes.search" } },
      },
    ]);
  });

  test("a tool of the host keeps its name, and the turn runs", async () => {
    const mcp = await startServer();
    const { connector, connect, open } = setup();
    await connect(await connector({ url: mcp.mcpUrl, ...allowAll }), null);
    const own = toolDefinition({
      name: "notion_echo",
      description: "The host's own",
      inputSchema: z.object({}),
    }).server(async () => "from the host");
    const { session, model } = await open(alice, [own]);
    expect((await session.send(calls(["notion_echo"]))).text).toBe("from the host");
    expect(model.names().filter((name) => name === "notion_echo")).toHaveLength(1);
    expect(model.names()).toContain("notion_list_items");
  });
});

describe("connections that need the user", () => {
  test("an unconnected personal connector publishes harness.auth_required", async () => {
    const { events, connector, open } = setup();
    const c = await connector({ tools: cache("search"), ...allowAll });
    const { session, authRequests, logger } = await open();
    const turn = await session.send(calls(["notion_search", { query: "x" }]));
    expect(turn.text).toContain("Sign in to notion first: /connect/notion");
    expect(authRequests).toEqual([{ connector: "notion", url: "/connect/notion" }]);
    expect(events).toMatchObject([
      {
        connectorId: c.id,
        connectionId: null,
        input: { query: "x" },
        ok: false,
        error: { code: "auth_required" },
      },
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("so does a key that the server rejects, when listing or in a call", async () => {
    let rejected = false;
    const server = whoami();
    const { connector, connect, open } = setup({
      fetch: async (input, init) =>
        rejected ? new Response("no", { status: 401 }) : server.fetch(input, init),
      onToolCall: () => {
        rejected = true;
      },
    });
    await connect(await connector(), null, "k1");
    const { session, authRequests } = await open();
    const first = await session.send(calls(["notion_whoami"], ["notion_whoami"]));
    expect(first.text).toMatch(/^k1\n.*Sign in to notion first/s);
    expect(authRequests).toHaveLength(1);
    // The next turn cannot list, and offers the cached tool.
    const second = await session.send(calls(["notion_whoami"]));
    expect(second.text).toContain("Sign in to notion first");
    expect(authRequests).toHaveLength(2);
  });
});

describe("skills", () => {
  const load = (name: string) => calls(["load_skill", { name }]);

  test("two users of one session each get their own", async () => {
    const { open, skill } = setup();
    await skill("report", "The organization's way");
    await skill("report", "Alice's way", alice);
    await skill("diary", "Bob's diary", bob);
    const { session, model } = await open();

    const first = await session.send(load("report"), { user: alice });
    expect(first.text).toContain("Alice's way");
    expect(model.names()).toEqual(["read_skill_resource", "load_skill"]);
    expect(model.system).toContain("Alice's way");
    expect(model.system).not.toMatch(/organization's way|diary/);

    const second = await session.send(load("report"), { user: bob });
    expect(second.text).toContain("The organization's way");
    expect(model.system).toContain("diary");
    expect(model.system).not.toContain("Alice's way");

    expect((await session.send(load("diary"), { user: alice })).text).not.toContain("Bob's diary");
    expect((await session.send(load("report"), { user: alice })).text).toContain("Alice's way");
  });

  test("files are read only when the model loads a skill or a resource", async () => {
    const { caps, open, skill } = setup();
    await skill("report", "Read references/style.md", undefined, [
      { path: "references/style.md", content: "Use short sentences" },
    ]);
    const list = vi.spyOn(caps.config.skillFiles, "list");
    const read = vi.spyOn(caps.config.skillFiles, "read");
    const { session, model } = await open();
    await session.send(calls());
    expect(model.system).toContain("About report");
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();

    expect((await session.send(load("report"))).text).toContain("references/style.md");
    expect(read.mock.calls.map(([, path]) => path)).toEqual(["SKILL.md"]);
    const resource = { skill: "report", path: "references/style.md" };
    const turn = await session.send(calls(["read_skill_resource", resource]));
    expect(turn.text).toContain("Use short sentences");
  });

  test("a disabled skill is gone from the next turn on, and no skills means no tools", async () => {
    const { store, open, skill } = setup();
    const { id } = await skill("report", "Body");
    const { session, model } = await open();
    await session.send(calls());
    expect(model.names()).toContain("load_skill");
    await store.skills.update(ORG, id, { enabled: false });
    await session.send(calls());
    expect(model.names()).toEqual([]);
    expect(model.system).toBe("[]");
  });

  test("skills: false turns them off", async () => {
    const { store, open, skill } = setup();
    await skill("report", "Body");
    const list = vi.spyOn(store.skills, "list");
    const { session, model } = await open(alice, [], { skills: false });
    await session.send(calls());
    expect(model.names()).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  test("a connector tool cannot take the name of a skill tool", async () => {
    const { connector, open, skill } = setup();
    await skill("report", "The body");
    await connector({ slug: "load", tools: cache("skill", "other"), ...allowAll });
    await connector({ slug: "read", tools: cache("skill_resource"), ...allowAll });
    const { session, model, logger } = await open();
    expect((await session.send(load("report"))).text).toContain("The body");
    expect(model.names()).toEqual(["read_skill_resource", "load_other", "load_skill"]);
    expect(logger.warn.mock.calls.map(([message]) => message)).toEqual([
      expect.stringContaining("connector tool load_skill"),
      expect.stringContaining("connector tool read_skill_resource"),
    ]);
  });

  test("the session does not tell other members which skills a user has", async () => {
    const { open, skill } = setup();
    await skill("diary", "Alice's diary", alice);
    const { session, model } = await open();
    const seen: unknown[] = [];
    // Also not in the error for a name that does not exist.
    const turn = session.send(load("nope"), { user: alice });
    for await (const event of turn.events()) seen.push(event);
    expect((await turn).text).toContain('"nope"');
    expect(model.system).toContain("Alice's diary");
    expect(seen.length).toBeGreaterThan(0);
    expect(JSON.stringify(seen)).not.toContain("diary");
  });

  test("a catalog over the limit gets shorter descriptions", async () => {
    const { open, skill } = setup();
    // 25 descriptions of over 900 characters are more than 4,000 tokens.
    for (let i = 10; i < 35; i++) await skill(`org-${i}`, `${"技能。".repeat(300)}the end`);
    const { session, model, logger } = await open();
    await session.send(calls());
    expect(model.system).toContain("About org-10. 技能。");
    expect(model.system).toContain("About org-34. 技能。");
    expect(model.system).not.toContain("the end");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("and then leaves out organization skills, last names first", async () => {
    const { open, skill } = setup();
    // About 230 characters each in the catalog, so some 70 of the 91 fit.
    for (let i = 10; i < 100; i++) await skill(`org-${i}`, "x".repeat(900));
    await skill("zebra", "Alice's", alice);
    const { session, model, logger } = await open();
    expect((await session.send(load("zebra"))).text).toContain("Alice's");
    expect(model.system).toContain("org-10");
    expect(model.system).not.toContain("org-99");
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("left out"), {
      first: expect.arrayContaining([expect.stringMatching(/^org-/)]),
    });
    // It still loads when the user names it.
    expect((await session.send(load("org-99"))).text).toContain("xxx");
  });

  test("a store failure fails the turn, and only the log says why", async () => {
    const { store, open } = setup();
    const down = new Error("Failed query: select * from pb_skill");
    vi.spyOn(store.skills, "list").mockRejectedValue(down);
    const { session, logger, model } = await open();
    const error = await Promise.resolve(session.send(calls())).catch((e: unknown) => e);
    expect(String(error)).toContain("Plugboard could not read or write its own data");
    expect(model.state.callCount).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), { error: down });
  });
});

describe("failures", () => {
  test("a failing upstream leaves the other connectors working", async () => {
    const mcp = await startServer();
    const { events, connector, connect, open } = setup();
    const down = { slug: "down", url: `${mcp.url}/missing`, tools: cache("search") };
    await connect(await connector({ ...down, ...allowAll }), null);
    await connect(await connector({ slug: "up", url: mcp.mcpUrl }), null);
    const { session, logger } = await open();
    const turn = await session.send(calls(["down_search"], ["up_echo", { text: "hi" }]));
    const [failed, worked] = turn.text.split("\n");
    // The reason, not only ai-mcp's "Failed to connect to MCP server".
    expect(failed).toMatch(/^.*The MCP server failed: .*not_found/);
    expect(worked).toContain("hi");
    expect(events).toMatchObject([
      { exposedName: "down_search", ok: false, error: { code: "upstream_error" } },
      { exposedName: "up_echo", ok: true },
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toContain("could not list the tools");
  });

  test("a server that does not answer delays a turn only so long", async () => {
    const before = listing.timeoutMs;
    listing.timeoutMs = 50;
    try {
      const { connector, connect, open } = setup({ fetch: () => new Promise(() => {}) });
      await connect(await connector({ tools: cache("search"), ...allowAll }), null);
      const { session } = await open();
      expect((await session.send(calls(["notion_search"]))).text).toContain("timeout");
    } finally {
      listing.timeoutMs = before;
    }
  });

  test("a listing that hangs is not handed to every later turn", async () => {
    const before = listing.timeoutMs;
    listing.timeoutMs = 50;
    try {
      const server = whoami();
      let lists = 0;
      const { connector, connect, open } = setup({
        fetch: (input, init) => {
          const isList = init.method === "POST" && String(init.body).includes('"tools/list"');
          if (isList && ++lists === 1) return new Promise(() => {});
          return server.fetch(input, init);
        },
      });
      await connect(await connector(), null, "k1");
      const { session, model } = await open();
      await session.send(calls());
      expect(model.names()).toEqual([]);
      // The listing started a moment after the turn, so it ends a moment later too.
      await vi.waitFor(async () => {
        expect((await session.send(calls(["notion_whoami"]))).text).toBe("k1");
      });
    } finally {
      listing.timeoutMs = before;
    }
  });

  test("a turn cancelled while it lists stops at once, without a warning", async () => {
    const fetch = vi.fn<CheckedFetch>(() => new Promise(() => {}));
    const { connector, connect, open } = setup({ fetch });
    await connect(await connector({ tools: cache("search") }), null);
    const { session, logger, model } = await open();
    const turn = session.send(calls(["notion_search"]));
    const settled = Promise.allSettled([turn]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await session.cancel();
    await settled;
    expect(model.state.callCount).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("a server's error page reaches the model in short form", async () => {
    let status = 200;
    const server = whoami();
    const { connector, connect, open } = setup({
      fetch: async (input, init) =>
        status === 200 ? server.fetch(input, init) : new Response("x".repeat(5000), { status }),
      onToolCall: () => {
        status = 500;
      },
    });
    await connect(await connector(), null, "k1");
    const { session } = await open();
    const turn = await session.send(calls(["notion_whoami"], ["notion_whoami"]));
    expect(turn.text).toContain("The MCP server failed: ");
    expect(turn.text.length).toBeLessThan(600);
  });

  test("a store failure fails the turn, and only the log says why", async () => {
    const { store, connector, connect, open } = setup();
    await connect(await connector(), null);
    const down = new Error("Failed query: select * from pb_connector");
    vi.spyOn(store.connectors, "list").mockRejectedValue(down);
    const { session, logger, model } = await open();
    const error = await Promise.resolve(session.send(calls())).catch((e: unknown) => e);
    expect(String(error)).toContain("Plugboard could not read or write its own data");
    expect(model.state.callCount).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), { error: down });
  });

  test("a server that lists a tool twice, or one ai-mcp cannot call", async () => {
    const listed = [
      { name: "one", inputSchema: { type: "object" } },
      { name: "one", inputSchema: { type: "object" } },
      { name: "task", inputSchema: { type: "object" }, execution: { taskSupport: "required" } },
    ];
    const server = sessionServer({ unknownSession: 404, tools: listed });
    const { store, connector, connect, open } = setup({ fetch: server.fetch });
    const c = await connector({ ...allowAll });
    await connect(c, null);
    const { session, model } = await open();
    expect((await session.send(calls(["notion_one"]))).text).toBe("called in s1");
    expect(model.names()).toEqual(["notion_one"]);
    // The cache keeps what the server listed, as after connecting.
    const cached = (await store.connectors.get(ORG, c.id))?.tools?.tools;
    expect(cached?.map((t) => t.name)).toEqual(["one", "task"]);
  });

  test("the model reads the error that a tool reports", async () => {
    const mcp = await startServer({
      auth: "none",
      tools: [{ name: "fail", handler: () => ({ ...text("quota exceeded"), isError: true }) }],
    });
    const { events, connector, connect, open } = setup();
    await connect(await connector({ url: mcp.mcpUrl, ...allowAll }), null);
    const { session, logger } = await open();
    const turn = await session.send(calls(["notion_fail"]));
    expect(turn.text).toContain("quota exceeded");
    expect(events).toMatchObject([
      { ok: false, error: { code: "upstream_error", message: expect.stringContaining("quota") } },
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("Plugboard's own failure is logged, and the model does not read it", async () => {
    const { store, events, connector, connect, open } = setup();
    const row = await connect(
      await connector({ tools: cache("search"), ...allowAll }),
      null,
      "key",
    );
    await store.connections.update(ORG, row.id, {
      secrets: encryptJson<ConnectionSecrets>(crypto, {}, "connection-secrets:other"),
    });
    const { session, logger } = await open();
    const turn = await session.send(calls(["notion_search"]));
    expect(turn.text).toContain("Plugboard could not read or write its own data");
    expect(turn.text).not.toMatch(/decrypt/i);
    expect(events).toMatchObject([{ ok: false, error: { code: "internal" } }]);
    const cause = logger.error.mock.calls[0]?.[1]?.error;
    expect(String(cause)).toMatch(/decrypt/i);
  });

  test("a failing onToolCall does not fail the call", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { connector, connect, open } = setup({
      fetch: whoami().fetch,
      onToolCall: () => {
        throw new Error("audit log is down");
      },
    });
    await connect(await connector(), null, "k1");
    const { session } = await open();
    expect((await session.send(calls(["notion_whoami"]))).text).toBe("k1");
  });
});

describe("a server that ends its session", () => {
  test("between two turns: the next turn lists with a new one", async () => {
    const server = sessionServer({ unknownSession: 404 });
    const { connector, connect, open } = setup({ fetch: server.fetch });
    await connect(await connector({ ...allowAll }), null);
    const { session, logger } = await open();
    expect((await session.send(calls(["notion_echo"]))).text).toBe("called in s1");
    server.restart();
    expect((await session.send(calls(["notion_echo"]))).text).toBe("called in s2");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("during a turn: that call fails, and the next one works", async () => {
    const server = sessionServer({ unknownSession: 400 });
    let count = 0;
    const { connector, connect, open } = setup({
      fetch: server.fetch,
      onToolCall: () => {
        if (++count === 1) server.restart();
      },
    });
    await connect(await connector({ ...allowAll }), null);
    const { session } = await open();
    const call: [string] = ["notion_echo"];
    const [first, second, third] = (await session.send(calls(call, call, call))).text.split("\n");
    expect(first).toBe("called in s1");
    expect(second).toContain("session not found");
    expect(third).toBe("called in s2");
  });

  test("a call that reconnects to a server that hangs stops with the turn", async () => {
    const server = sessionServer({ unknownSession: 404 });
    let count = 0;
    let hanging = 0;
    const { connector, connect, open } = setup({
      fetch: (input, init) => {
        if (count < 2) return server.fetch(input, init);
        hanging++;
        return new Promise(() => {});
      },
      onToolCall: () => {
        if (++count === 1) server.restart();
      },
    });
    await connect(await connector({ ...allowAll }), null);
    const { session } = await open();
    const call: [string] = ["notion_echo"];
    const settled = Promise.allSettled([session.send(calls(call, call, call))]);
    await vi.waitFor(() => expect(hanging).toBeGreaterThan(0));
    await session.cancel();
    await settled;
    await vi.waitFor(() => expect(count).toBe(3));
  });
});

describe("the protocol probe", () => {
  /** A 2025-era server that answers the probe with what `probe` returns. */
  function withProbe(probe: () => Response | Promise<Response>) {
    const server = sessionServer({ unknownSession: 404 });
    const methods: string[] = [];
    const fetch: CheckedFetch = async (input, init) => {
      if (init.method !== "POST") return server.fetch(input, init);
      const { method } = JSON.parse(String(init.body));
      methods.push(method);
      return method === "server/discover" ? probe() : server.fetch(input, init);
    };
    return { fetch, methods, restart: server.restart };
  }

  test.each<[string, () => Response]>([
    ["403", () => new Response("forbidden", { status: 403 })],
    [
      "403 for a missing scope",
      () => {
        const headers = { "www-authenticate": 'Bearer error="insufficient_scope", scope="x"' };
        return new Response("forbidden", { status: 403, headers });
      },
    ],
    ["500", () => new Response("error", { status: 500 })],
    ["503", () => new Response("unavailable", { status: 503 })],
    ["a web page", () => new Response("<p>", { headers: { "content-type": "text/html" } })],
    ["JSON that is not JSON-RPC", () => Response.json({ error: "unknown method" })],
  ])("a server that answers it with %s gives its live tools", async (_, probe) => {
    const { fetch, methods } = withProbe(probe);
    const { connector, connect, open } = setup({ fetch });
    await connect(await connector(allowAll), null, "k1");
    const { session, logger } = await open();
    expect((await session.send(calls(["notion_echo"]))).text).toBe("called in s1");
    expect(methods.slice(0, 3)).toEqual([
      "server/discover",
      "initialize",
      "notifications/initialized",
    ]);
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining("[plugboard]"));
  });

  test("so does one that never answers it, in the same turn", async () => {
    const before = listing.probeTimeoutMs;
    listing.probeTimeoutMs = 50;
    try {
      const { fetch } = withProbe(() => new Promise(() => {}));
      const { connector, connect, open } = setup({ fetch });
      await connect(await connector(allowAll), null);
      const { session } = await open();
      expect((await session.send(calls(["notion_echo"]))).text).toBe("called in s1");
    } finally {
      listing.probeTimeoutMs = before;
    }
  });

  test("the next client probes again, so an upgraded server is noticed", async () => {
    const { fetch, methods, restart } = withProbe(() => new Response(null, { status: 500 }));
    const { connector, connect, open } = setup({ fetch });
    await connect(await connector(allowAll), null);
    const { session } = await open();
    await session.send(calls(["notion_echo"]));
    restart();
    expect((await session.send(calls(["notion_echo"]))).text).toBe("called in s2");
    expect(methods.filter((method) => method === "server/discover")).toHaveLength(2);
  });

  test.each<[string, () => Response, string]>([
    ["a rejected key", () => new Response("no", { status: 401 }), "Sign in to notion first"],
    [
      "a blocked address",
      () => {
        throw new PlugboardError("blocked_url", "this URL is not allowed", { url: URL_ });
      },
      "this URL is not allowed",
    ],
    [
      "a server that cannot be reached",
      () => {
        throw new TypeError("fetch failed");
      },
      "fetch failed",
    ],
  ])("%s gets no second try", async (_, probe, message) => {
    const { fetch, methods } = withProbe(probe);
    const { connector, connect, open } = setup({ fetch });
    await connect(await connector({ tools: cache("echo"), ...allowAll }), null, "k1");
    const { session } = await open();
    expect((await session.send(calls(["notion_echo"]))).text).toContain(message);
    expect(methods).toEqual(["server/discover"]);
  });

  test("nor does an OAuth sign-in that the server rejects", async () => {
    const { fetch, methods } = withProbe(() => new Response("no", { status: 401 }));
    const { store, connector, connect, open } = setup({ fetch });
    const row = await connect(await connector({ tools: cache("echo"), ...allowAll }), null);
    const secrets = { tokens: { access_token: "t", token_type: "Bearer" } };
    await store.connections.update(ORG, row.id, {
      authType: "oauth",
      secrets: encryptJson(crypto, secrets, aad.connectionSecrets(row.id)),
    });
    const { session, authRequests } = await open();
    expect((await session.send(calls(["notion_echo"]))).text).toContain("Sign in to notion first");
    expect(authRequests).toHaveLength(1);
    expect(methods).toEqual(["server/discover"]);
  });

  test("a server that is down reports what the handshake says", async () => {
    const down = async () => new Response("down for maintenance", { status: 503 });
    const { connector, connect, open } = setup({ fetch: down });
    await connect(await connector({ tools: cache("echo"), ...allowAll }), null);
    const { session, logger } = await open();
    expect((await session.send(calls(["notion_echo"]))).text).toContain("down for maintenance");
    const warnings = logger.warn.mock.calls.filter(([text]) => text.includes("[plugboard]"));
    expect(warnings).toHaveLength(1);
  });
});

test("a tool that asks the user for input pauses the run, and is one call", async () => {
  const { fetch } = serve((server) => {
    server.registerTool("weather", readOnly, (ctx) => {
      const answer = acceptedContent<{ city: string }>(ctx.mcpReq.inputResponses, "city");
      if (answer) return text(`Sunny in ${answer.city}`);
      return inputRequired({
        inputRequests: {
          city: inputRequired.elicit({
            message: "Which city?",
            requestedSchema: z.object({ city: z.string() }),
          }),
        },
      });
    });
  });
  const { events, connector, connect, open } = setup({ fetch });
  await connect(await connector(), null);
  const { session } = await open();
  const paused = await session.send(calls(["notion_weather"]));
  expect(paused.interrupts).toHaveLength(1);
  expect(events).toEqual([]);

  await session.resolve({
    resume: [
      {
        interruptId: paused.interrupts?.[0]?.id as string,
        status: "resolved",
        payload: { city: "Sydney" },
      },
    ],
  });
  await session.whenIdle();
  const transcript = await session.transcript();
  expect(textOf(transcript.at(-1)?.content ?? "")).toBe("Sunny in Sydney");
  expect(events).toMatchObject([{ tool: "weather", ok: true }]);
});
