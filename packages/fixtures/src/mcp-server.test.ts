import { auth, Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { followAuthorization } from "./auth-server.ts";
import { type McpFixture, startMcpServer } from "./mcp-server.ts";
import { MemoryProvider } from "./test-helpers.ts";

let fixture: McpFixture | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close();
  await fixture?.close();
  client = undefined;
  fixture = undefined;
});

async function connect(
  url: string,
  transportOptions: ConstructorParameters<typeof StreamableHTTPClientTransport>[1] = {},
): Promise<Client> {
  const c = new Client({ name: "fixture-test", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), transportOptions));
  client = c;
  return c;
}

describe("startMcpServer", () => {
  it("lists the default tools and calls them without auth", async () => {
    fixture = await startMcpServer({ auth: "none" });
    expect(fixture.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(fixture.mcpUrl).toBe(`${fixture.url}/mcp`);
    const c = await connect(fixture.mcpUrl);

    const { tools } = await c.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect([...byName.keys()].sort()).toEqual(
      ["create_item", "delete_item", "echo", "list_items", "notes.search"].sort(),
    );
    expect(byName.get("echo")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_item")?.annotations?.readOnlyHint).toBeUndefined();
    expect(tools.some((t) => /[^A-Za-z0-9_-]/.test(t.name))).toBe(true);

    const echoed = await c.callTool({ name: "echo", arguments: { text: "hello" } });
    expect(echoed.content).toEqual([{ type: "text", text: "hello" }]);
    expect(echoed.structuredContent).toEqual({ text: "hello" });

    await c.callTool({ name: "notes.search", arguments: { query: "q" } });
    await c.callTool({ name: "list_items", arguments: {} });
    expect(fixture.toolCalls).toEqual([
      { name: "echo", arguments: { text: "hello" } },
      { name: "notes.search", arguments: { query: "q" } },
      { name: "list_items", arguments: {} },
    ]);
  });

  it("serves custom tools instead of the defaults", async () => {
    fixture = await startMcpServer({
      auth: "none",
      tools: [
        {
          name: "add",
          inputSchema: z.object({ a: z.number(), b: z.number() }),
          handler: ({ a, b }) => ({
            content: [{ type: "text", text: String(Number(a) + Number(b)) }],
          }),
        },
      ],
    });
    const c = await connect(fixture.mcpUrl);
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(["add"]);
    const sum = await c.callTool({ name: "add", arguments: { a: 2, b: 3 } });
    expect(sum.content).toEqual([{ type: "text", text: "5" }]);
  });

  it("requires the expected header in headers mode", async () => {
    fixture = await startMcpServer({
      auth: "headers",
      headerName: "Authorization",
      expectedHeader: "Bearer sk-test",
    });

    const unauthenticated = await fetch(fixture.mcpUrl, { method: "POST", body: "{}" });
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("www-authenticate")).toBeNull();
    // Without an auth provider the SDK v2 client raises SdkHttpError with the status, not
    // UnauthorizedError.
    const status401 = expect.objectContaining({ data: expect.objectContaining({ status: 401 }) });
    await expect(connect(fixture.mcpUrl)).rejects.toEqual(status401);
    await expect(
      connect(fixture.mcpUrl, { requestInit: { headers: { Authorization: "Bearer wrong" } } }),
    ).rejects.toEqual(status401);

    const c = await connect(fixture.mcpUrl, {
      requestInit: { headers: { Authorization: "Bearer sk-test" } },
    });
    expect((await c.listTools()).tools.length).toBeGreaterThan(0);
    const echoed = await c.callTool({ name: "echo", arguments: { text: "with key" } });
    expect(echoed.content).toEqual([{ type: "text", text: "with key" }]);
  });

  it("defaults to X-API-Key: test-api-key in headers mode", async () => {
    fixture = await startMcpServer({ auth: "headers" });
    const c = await connect(fixture.mcpUrl, {
      requestInit: { headers: { "X-API-Key": "test-api-key" } },
    });
    expect((await c.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("challenges with RFC 9728 metadata and accepts tokens from its authorization server", async () => {
    fixture = await startMcpServer({ auth: "oauth", authServer: { preregistered: [] } });
    const authServer = fixture.authServer;
    expect(authServer).toBeDefined();

    const unauthenticated = await fetch(fixture.mcpUrl, { method: "POST", body: "{}" });
    expect(unauthenticated.status).toBe(401);
    const challenge = unauthenticated.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    expect(metadataUrl).toBe(`${fixture.url}/.well-known/oauth-protected-resource/mcp`);
    const resourceMetadata = await (await fetch(metadataUrl as string)).json();
    expect(resourceMetadata).toMatchObject({
      resource: fixture.mcpUrl,
      authorization_servers: [authServer?.issuer],
    });

    const provider = new MemoryProvider();
    expect(await auth(provider, { serverUrl: fixture.mcpUrl })).toBe("REDIRECT");
    const callback = await followAuthorization(provider.authorizationUrl as URL);
    expect(
      await auth(provider, {
        serverUrl: fixture.mcpUrl,
        authorizationCode: callback.searchParams.get("code") as string,
        iss: callback.searchParams.get("iss") as string,
      }),
    ).toBe("AUTHORIZED");

    const c = await connect(fixture.mcpUrl, { authProvider: provider });
    expect((await c.listTools()).tools.length).toBeGreaterThan(0);
    const echoed = await c.callTool({ name: "echo", arguments: { text: "with oauth" } });
    expect(echoed.content).toEqual([{ type: "text", text: "with oauth" }]);
  });

  it("refuses an access token issued for another resource", async () => {
    fixture = await startMcpServer({ auth: "oauth" });
    const authServer = fixture.authServer;
    if (!authServer) throw new Error("no auth server");
    const provider = new MemoryProvider();
    // Ask for the token directly with a resource that is not this server.
    const other = "http://127.0.0.1:1/mcp";
    await auth(provider, { serverUrl: fixture.mcpUrl });
    const authorizationUrl = provider.authorizationUrl as URL;
    authorizationUrl.searchParams.set("resource", other);
    const callback = await followAuthorization(authorizationUrl);
    const info = provider.clientInformation();
    const tokenResponse = await fetch(`${authServer.url}/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(`${info?.client_id}:${info?.client_secret}`).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: callback.searchParams.get("code") as string,
        redirect_uri: provider.redirectUrl,
        code_verifier: provider.codeVerifier(),
      }),
    });
    expect(tokenResponse.status).toBe(200);
    const { access_token } = (await tokenResponse.json()) as { access_token: string };
    expect(access_token).toMatch(/^at_/);
    const refused = await fetch(fixture.mcpUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${access_token}` },
      body: "{}",
    });
    expect(refused.status).toBe(401);
  });

  it("closes an authorization server it started, but not one it was given", async () => {
    const owned = await startMcpServer({ auth: "oauth" });
    const ownedAuth = owned.authServer;
    await owned.close();
    await expect(
      fetch(`${ownedAuth?.url}/.well-known/oauth-authorization-server`),
    ).rejects.toThrow();

    const shared = await startMcpServer({ auth: "oauth" });
    fixture = await startMcpServer({ auth: "oauth", authServer: shared.authServer });
    await fixture.close();
    fixture = undefined;
    const response = await fetch(
      `${shared.authServer?.url}/.well-known/oauth-authorization-server`,
    );
    expect(response.status).toBe(200);
    await shared.close();
  });
});
