import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type RegistryFixture,
  type RegistryServer,
  startRegistryFixture,
} from "@ai-vita/plugboard-fixtures";
import { afterEach, describe, expect, test } from "vitest";
import type { PlugboardConfig } from "../config.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import type { Context } from "../types.ts";
import type { RegistryResult } from "../views.ts";

const ORIGIN = "https://app.example.com";
/** Results per page that the module asks of the registry (catalog.md §1.2). */
const PAGE = 30;
const member: Context = { userId: "u_member", orgId: "org_a", role: "member" };
const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function registry(servers: RegistryServer[]): Promise<RegistryFixture> {
  const fixture = await startRegistryFixture({ servers });
  closers.push(() => fixture.close());
  return fixture;
}

/** A registry that answers every request with `respond`, for failure cases. */
async function rawRegistry(respond: (res: ServerResponse, req: IncomingMessage) => void) {
  const server: Server = createServer((req, res) => respond(res, req));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function caps(registryUrl: string, overrides: Partial<PlugboardConfig> = {}) {
  return plugboard({
    baseURL: ORIGIN,
    secret: "s".repeat(32),
    store: createMemoryStore(),
    getContext: async (req) => {
      const who = req.headers.get("x-test-user");
      return who === "admin" ? admin : who === "member" ? member : null;
    },
    registry: { url: registryUrl },
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
}

const get = (path: string, user?: string) =>
  new Request(`${ORIGIN}/api/plugboard${path}`, {
    headers: user ? { "x-test-user": user } : {},
  });

const notion: RegistryServer = {
  name: "com.notion/mcp",
  version: "1.0.0",
  title: "Notion",
  description: "Notion workspace",
  remotes: [{ type: "streamable-http", url: "https://mcp.notion.com/mcp" }],
  repository: { url: "https://github.com/makenotion/notion-mcp-server", source: "github" },
};
const notionResult: RegistryResult = {
  name: "com.notion/mcp",
  title: "Notion",
  description: "Notion workspace",
  url: "https://mcp.notion.com/mcp",
  headers: null,
  repositoryUrl: "https://github.com/makenotion/notion-mcp-server",
  verified: false,
};
const keyed: RegistryServer = {
  name: "ai.smithery/notion",
  version: "2.0.0",
  description: "Notion through a proxy",
  remotes: [
    { type: "sse", url: "https://server.smithery.ai/notion/sse" },
    {
      type: "streamable-http",
      url: "https://server.smithery.ai/notion/mcp",
      headers: [
        {
          name: "Authorization",
          description: "Your Smithery key",
          value: "Bearer {smithery_api_key}",
          isRequired: true,
          isSecret: true,
          format: "string",
          choices: ["a", "b"],
          default: "Bearer x",
          variables: {
            smithery_api_key: {
              description: "API key",
              isRequired: true,
              isSecret: true,
              default: "",
              format: "string",
            },
          },
        },
        { name: "X-Region", isRequired: false, isSecret: false },
      ],
    },
  ],
};
const stdioOnly: RegistryServer = {
  name: "io.github.someone/notion-stdio",
  version: "0.1.0",
  packages: [{ registryType: "npm", identifier: "notion-stdio", transport: { type: "stdio" } }],
};
const noRemotes: RegistryServer = { name: "io.github.someone/notion-empty", version: "1.0.0" };
const sseOnly: RegistryServer = {
  name: "io.github.someone/notion-sse",
  version: "1.0.0",
  remotes: [{ type: "sse", url: "https://sse.example/sse" }],
};

describe("caps.api.registry.search", () => {
  test("keeps servers with a Streamable HTTP remote and maps them", async () => {
    const fixture = await registry([notion, keyed, stdioOnly, noRemotes, sseOnly]);
    const result = await caps(fixture.url).api.registry.search(member, { q: "notion" });
    expect(result).toEqual({
      items: [
        {
          name: "ai.smithery/notion",
          title: null,
          description: "Notion through a proxy",
          url: "https://server.smithery.ai/notion/mcp",
          headers: [
            {
              name: "Authorization",
              description: "Your Smithery key",
              value: "Bearer {smithery_api_key}",
              isRequired: true,
              isSecret: true,
              variables: {
                smithery_api_key: {
                  description: "API key",
                  isRequired: true,
                  isSecret: true,
                  default: "",
                },
              },
            },
            { name: "X-Region", isRequired: false, isSecret: false },
          ],
          repositoryUrl: null,
          verified: false,
        },
        notionResult,
      ],
      nextCursor: null,
    });
  });

  test("asks the registry for latest versions, 30 at a time", async () => {
    const fixture = await registry([notion]);
    await caps(fixture.url).api.registry.search(member, { q: "  notion  " });
    await caps(fixture.url).api.registry.search(member);
    expect(fixture.requests).toEqual([
      {
        path: "/v0.1/servers",
        query: { search: "notion", version: "latest", limit: "30" },
      },
      { path: "/v0.1/servers", query: { version: "latest", limit: "30" } },
    ]);
  });

  test("pages with the registry's cursor", async () => {
    const servers = Array.from({ length: PAGE + 5 }, (_, i) => ({
      name: `io.example/server-${String(i).padStart(2, "0")}`,
      version: "1.0.0",
      remotes: [{ type: "streamable-http", url: `https://s${i}.example/mcp` }],
    }));
    const fixture = await registry(servers);
    const c = caps(fixture.url);
    const first = await c.api.registry.search(member, { q: "example" });
    expect(first.items).toHaveLength(PAGE);
    expect(first.nextCursor).toBe("io.example/server-29:1.0.0");

    const second = await c.api.registry.search(member, {
      q: "example",
      cursor: first.nextCursor ?? "",
    });
    expect(second.items.map((r) => r.name)).toEqual(servers.slice(PAGE).map((s) => s.name));
    expect(second.nextCursor).toBeNull();
    expect(fixture.requests[1]?.query.cursor).toBe("io.example/server-29:1.0.0");
  });

  test("a page can be empty after filtering and still have a next cursor", async () => {
    const stdio = Array.from({ length: PAGE + 1 }, (_, i) => ({
      ...stdioOnly,
      name: `io.example/stdio-${String(i).padStart(2, "0")}`,
    }));
    const fixture = await registry(stdio);
    const page = await caps(fixture.url).api.registry.search(member, { q: "stdio" });
    expect(page).toEqual({ items: [], nextCursor: "io.example/stdio-29:0.1.0" });
  });

  test("checks catalog.read", async () => {
    const fixture = await registry([notion]);
    const c = caps(fixture.url, { authorize: (_ctx, action) => action !== "catalog.read" });
    await expect(c.api.registry.search(member, { q: "notion" })).rejects.toMatchObject({
      code: "forbidden",
      details: { action: "catalog.read" },
    });
    expect(fixture.requests).toEqual([]);
  });

  test("is not_found when registry search is turned off, without calling the registry", async () => {
    const fixture = await registry([notion]);
    const c = caps(fixture.url, { registry: { url: fixture.url, enabled: false } });
    await expect(c.api.registry.search(admin, { q: "notion" })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(fixture.requests).toEqual([]);
  });

  test("goes through the checked fetch", async () => {
    // The fixture listens on 127.0.0.1, which the SSRF policy refuses without the test flag.
    const fixture = await registry([notion]);
    const c = caps(fixture.url, { dangerouslyAllowPrivateNetwork: false });
    await expect(c.api.registry.search(member, { q: "notion" })).rejects.toMatchObject({
      code: "blocked_url",
    });
  });

  test("a registry URL with a path prefix and a query keeps both", async () => {
    const seen: string[] = [];
    const url = await rawRegistry((res, req) => {
      seen.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"servers":[]}');
    });
    await caps(`${url}/mirror/?key=1#frag`).api.registry.search(member, { q: "x" });
    expect(seen).toEqual(["/mirror/v0.1/servers?key=1&search=x&version=latest&limit=30"]);
  });

  test("a registry URL with a trailing slash still works", async () => {
    const fixture = await registry([notion]);
    const result = await caps(`${fixture.url}/`).api.registry.search(member, { q: "notion" });
    expect(result.items).toEqual([notionResult]);
  });
});

describe("registry failures", () => {
  test("an error status is upstream_error with the status", async () => {
    const url = await rawRegistry((res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"title":"Service Unavailable"}');
    });
    await expect(caps(url).api.registry.search(member, { q: "x" })).rejects.toMatchObject({
      code: "upstream_error",
      status: 502,
      details: { status: 503, message: '{"title":"Service Unavailable"}' },
    });
  });

  test("a body that is not JSON, or has no server list, is upstream_error", async () => {
    const html = await rawRegistry((res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html></html>");
    });
    await expect(caps(html).api.registry.search(member)).rejects.toMatchObject({
      code: "upstream_error",
    });
    const wrong = await rawRegistry((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"servers":{"a":1}}');
    });
    await expect(caps(wrong).api.registry.search(member)).rejects.toMatchObject({
      code: "upstream_error",
      details: { message: "the registry answered without a server list" },
    });
  });

  test("a body over the metadata limit is upstream_error", async () => {
    const url = await rawRegistry((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(`{"servers":[],"pad":"${"x".repeat(1_100_000)}"}`);
    });
    await expect(caps(url).api.registry.search(member)).rejects.toMatchObject({
      code: "upstream_error",
    });
  });

  test("deprecated and deleted servers are not offered", async () => {
    const meta = (status: string) => ({
      "io.modelcontextprotocol.registry/official": { status, isLatest: true },
    });
    const url = await rawRegistry((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          servers: [
            { server: { ...notion, name: "a/deprecated" }, _meta: meta("deprecated") },
            { server: { ...notion, name: "b/deleted" }, _meta: meta("deleted") },
            { server: notion, _meta: meta("active") },
            { server: { ...notion, name: "c/no-meta" } },
          ],
        }),
      );
    });
    const { items } = await caps(url).api.registry.search(member);
    expect(items.map((r) => r.name)).toEqual(["com.notion/mcp", "c/no-meta"]);
  });

  test("a long error body is clipped without splitting characters", async () => {
    const url = await rawRegistry((res) => {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("😀".repeat(400));
    });
    await expect(caps(url).api.registry.search(member)).rejects.toMatchObject({
      details: { message: `${"😀".repeat(300)}…` },
    });
  });

  test("malformed entries are skipped, not fatal", async () => {
    const url = await rawRegistry((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          servers: [
            null,
            "text",
            { server: null },
            { server: { name: 42, remotes: [] } },
            { server: notion },
          ],
          metadata: { nextCursor: 7 },
        }),
      );
    });
    expect(await caps(url).api.registry.search(member)).toEqual({
      items: [notionResult],
      nextCursor: null,
    });
  });
});

describe("GET /registry/search", () => {
  test("answers { items, nextCursor } for members", async () => {
    const fixture = await registry([notion, keyed]);
    const res = await caps(fixture.url).handler(get("/registry/search?q=com.notion", "member"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [notionResult], nextCursor: null });
  });

  test("needs a context", async () => {
    const fixture = await registry([notion]);
    expect((await caps(fixture.url).handler(get("/registry/search?q=notion"))).status).toBe(401);
  });

  test("answers 404 when registry search is turned off", async () => {
    const fixture = await registry([notion]);
    const c = caps(fixture.url, { registry: { url: fixture.url, enabled: false } });
    const res = await c.handler(get("/registry/search?q=notion", "admin"));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
  });

  test("answers 502 when the registry fails", async () => {
    const url = await rawRegistry((res) => {
      res.writeHead(500);
      res.end();
    });
    const res = await caps(url).handler(get("/registry/search?q=x", "member"));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatchObject({
      code: "upstream_error",
      details: { status: 500 },
    });
  });

  test("a result installs as a registry connector", async () => {
    // Smithery's live shape: a template whose variable is not declared.
    const fixture = await registry([
      {
        name: "ai.smithery/smithery-notion",
        version: "1.0.0",
        remotes: [
          {
            type: "streamable-http",
            url: "https://server.smithery.ai/notion/mcp",
            headers: [
              { name: "Authorization", value: "Bearer {smithery_api_key}", isSecret: true },
            ],
          },
        ],
      },
    ]);
    const c = caps(fixture.url);
    const [result] = (await c.api.registry.search(admin, { q: "smithery" })).items;
    if (!result) throw new Error("no result");
    const connector = await c.api.connectors.create(admin, { registry: result });
    expect(connector).toMatchObject({
      source: "registry",
      url: "https://server.smithery.ai/notion/mcp",
      headers: result.headers,
    });
  });
});
