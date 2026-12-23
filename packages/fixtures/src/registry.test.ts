import { afterEach, describe, expect, it } from "vitest";
import { type RegistryFixture, startRegistryFixture } from "./registry.ts";

let fixture: RegistryFixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});

const notion = {
  name: "com.notion/mcp",
  version: "1.0.0",
  title: "Notion",
  description: "Notion workspace",
  remotes: [{ type: "streamable-http", url: "https://mcp.notion.com/mcp" }],
  repository: { url: "https://github.com/makenotion/notion-mcp-server", source: "github" },
};
const keyed = {
  name: "ai.smithery/notion",
  version: "2.0.0",
  description: "Notion through a proxy",
  remotes: [
    {
      type: "streamable-http",
      url: "https://server.smithery.ai/notion/mcp",
      headers: [
        {
          name: "Authorization",
          value: "Bearer {smithery_api_key}",
          isRequired: true,
          isSecret: true,
        },
      ],
    },
  ],
};
const stdioOnly = {
  name: "io.github.someone/notion-stdio",
  version: "0.1.0",
  packages: [{ registryType: "npm", identifier: "notion-stdio", transport: { type: "stdio" } }],
};

async function search(url: string, params: Record<string, string>) {
  const response = await fetch(`${url}/v0.1/servers?${new URLSearchParams(params)}`);
  return { status: response.status, body: await response.json() };
}

describe("startRegistryFixture", () => {
  it("answers /v0.1/servers in the registry's shape", async () => {
    fixture = await startRegistryFixture({ servers: [notion] });
    const { status, body } = await search(fixture.url, {
      search: "notion",
      version: "latest",
      limit: "30",
    });
    expect(status).toBe(200);
    expect(body).toEqual({
      servers: [
        {
          server: notion,
          _meta: {
            "io.modelcontextprotocol.registry/official": expect.objectContaining({
              status: "active",
              isLatest: true,
            }),
          },
        },
      ],
      metadata: { count: 1 },
    });
    expect(fixture.requests).toEqual([
      { path: "/v0.1/servers", query: { search: "notion", version: "latest", limit: "30" } },
    ]);
  });

  it("searches names case-insensitively and keeps latest versions", async () => {
    fixture = await startRegistryFixture({
      servers: [
        notion,
        keyed,
        stdioOnly,
        { server: { ...notion, version: "0.9.0" }, isLatest: false },
        { name: "com.example/other", version: "1.0.0" },
        { server: { name: "com.notion/deleted", version: "1.0.0" }, status: "deleted" },
      ],
    });
    const { body } = await search(fixture.url, { search: "NOTION", version: "latest" });
    expect(body.servers.map((s: { server: { name: string } }) => s.server.name)).toEqual([
      "ai.smithery/notion",
      "com.notion/mcp",
      "io.github.someone/notion-stdio",
    ]);
    const all = await search(fixture.url, { search: "com.notion/mcp" });
    expect(all.body.servers.map((s: { server: { version: string } }) => s.server.version)).toEqual([
      "0.9.0",
      "1.0.0",
    ]);
  });

  it("pages with a name:version cursor", async () => {
    const servers = Array.from({ length: 5 }, (_, i) => ({
      name: `com.example/s${i}`,
      version: "1.0.0",
    }));
    fixture = await startRegistryFixture({ servers });
    const names: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page++) {
      const { body } = await search(fixture.url, { limit: "2", ...(cursor ? { cursor } : {}) });
      names.push(...body.servers.map((s: { server: { name: string } }) => s.server.name));
      cursor = body.metadata.nextCursor;
      if (page < 2) expect(cursor).toBe(`com.example/s${page * 2 + 1}:1.0.0`);
    }
    expect(cursor).toBeUndefined();
    expect(names).toEqual(servers.map((s) => s.name));
  });

  it("answers 422 for a bad limit and 404 elsewhere", async () => {
    fixture = await startRegistryFixture({ servers: [] });
    expect((await search(fixture.url, { limit: "0" })).status).toBe(422);
    expect((await fetch(`${fixture.url}/v0/servers`)).status).toBe(404);
    expect((await search(fixture.url, {})).body).toEqual({ servers: [], metadata: { count: 0 } });
  });
});
