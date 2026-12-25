import { auth, Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { type AuthServer, followAuthorization, startAuthServer } from "./auth-server.ts";
import { type McpFixture, startMcpServer } from "./mcp-server.ts";
import { MemoryProvider, REDIRECT_URL } from "./test-helpers.ts";

const CIMD_URL = "https://client.example/oauth/client.json";
const cimdDocument = {
  client_id: CIMD_URL,
  client_name: "Fixture test client",
  redirect_uris: [REDIRECT_URL],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

const cleanup: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.close();
});

async function protectedServer(authServer: AuthServer): Promise<McpFixture> {
  const mcp = await startMcpServer({ auth: "oauth", authServer });
  cleanup.push(mcp);
  return mcp;
}

async function authServerWith(options: Parameters<typeof startAuthServer>[0]): Promise<AuthServer> {
  const server = await startAuthServer(options);
  cleanup.push(server);
  return server;
}

/** Runs the SDK's full auth() flow, then lists and calls tools with the resulting tokens. */
async function fullFlow(mcp: McpFixture, provider: MemoryProvider): Promise<void> {
  expect(await auth(provider, { serverUrl: mcp.mcpUrl })).toBe("REDIRECT");
  const callback = await followAuthorization(provider.authorizationUrl as URL);
  expect(callback.searchParams.get("state")).toBe("test-state");
  expect(callback.searchParams.get("iss")).toBe(mcp.authServer?.issuer);
  const result = await auth(provider, {
    serverUrl: mcp.mcpUrl,
    authorizationCode: callback.searchParams.get("code") as string,
    iss: callback.searchParams.get("iss") as string,
  });
  expect(result).toBe("AUTHORIZED");

  const client = new Client({ name: "fixture-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcp.mcpUrl), { authProvider: provider }),
  );
  cleanup.push(client);
  const echoed = await client.callTool({ name: "echo", arguments: { text: "authorized" } });
  expect(echoed.content).toEqual([{ type: "text", text: "authorized" }]);
}

async function tokenRequest(server: AuthServer, params: Record<string, string>) {
  const response = await fetch(`${server.url}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("startAuthServer", () => {
  it("serves RFC 8414 metadata advertising CIMD, DCR and the iss parameter", async () => {
    const server = await authServerWith({});
    const metadata = await (
      await fetch(`${server.url}/.well-known/oauth-authorization-server`)
    ).json();
    expect(metadata).toMatchObject({
      issuer: server.issuer,
      authorization_endpoint: `${server.url}/authorize`,
      token_endpoint: `${server.url}/token`,
      registration_endpoint: `${server.url}/register`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("leaves CIMD and DCR out of the metadata when turned off, and pads on request", async () => {
    const server = await authServerWith({ cimd: false, dcr: false, padMetadataBytes: 5000 });
    const response = await fetch(`${server.url}/.well-known/oauth-authorization-server`);
    const text = await response.text();
    expect(text.length).toBeGreaterThan(5000);
    const metadata = JSON.parse(text);
    expect(metadata.client_id_metadata_document_supported).toBe(false);
    expect(metadata.registration_endpoint).toBeUndefined();
    expect((await fetch(`${server.url}/register`, { method: "POST", body: "{}" })).status).toBe(
      404,
    );
  });

  it("refuses registrations with the given status, and still advertises the endpoint", async () => {
    const server = await authServerWith({ refuseRegistration: 403 });
    expect(server.metadata.registration_endpoint).toBe(`${server.url}/register`);
    const response = await fetch(`${server.url}/register`, {
      method: "POST",
      body: JSON.stringify({ redirect_uris: [REDIRECT_URL] }),
    });
    expect(response.status).toBe(403);
    expect(server.clients.size).toBe(0);
  });

  it("completes the SDK flow with a client ID metadata document", async () => {
    const fetched: string[] = [];
    const server = await authServerWith({
      dcr: false,
      fetchClientDocument: async (url) => {
        fetched.push(url);
        return cimdDocument;
      },
    });
    const mcp = await protectedServer(server);
    await fullFlow(mcp, new MemoryProvider({ clientMetadataUrl: CIMD_URL }));
    expect(fetched).toEqual([CIMD_URL]);
    expect(server.clients.get(CIMD_URL)?.kind).toBe("cimd");
  });

  it("completes the SDK flow with dynamic client registration", async () => {
    const server = await authServerWith({ cimd: false });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider();
    await fullFlow(mcp, provider);
    const info = provider.clientInformation();
    expect(info?.client_id).toMatch(/^dcr_/);
    // The SDK registers without naming a method, so the client is confidential.
    expect(info?.client_secret).toMatch(/^secret_/);
    expect(server.clients.get(info?.client_id as string)?.kind).toBe("dcr");
  });

  it("completes the SDK flow with a pre-registered confidential client", async () => {
    const server = await authServerWith({
      cimd: false,
      dcr: false,
      preregistered: [{ clientId: "pre-1", clientSecret: "pre-secret" }],
    });
    const mcp = await protectedServer(server);
    await fullFlow(
      mcp,
      new MemoryProvider({ client: { client_id: "pre-1", client_secret: "pre-secret" } }),
    );
  });

  it("refuses a pre-registered client with the wrong secret", async () => {
    const server = await authServerWith({
      preregistered: [{ clientId: "pre-1", clientSecret: "pre-secret" }],
    });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider({ client: { client_id: "pre-1", client_secret: "nope" } });
    await auth(provider, { serverUrl: mcp.mcpUrl });
    const callback = await followAuthorization(provider.authorizationUrl as URL);
    await expect(
      auth(provider, {
        serverUrl: mcp.mcpUrl,
        authorizationCode: callback.searchParams.get("code") as string,
        iss: callback.searchParams.get("iss") as string,
      }),
    ).rejects.toThrow(/invalid_client|authentication/i);
  });

  it("returns invalid_grant when a rotated refresh token is reused", async () => {
    const server = await authServerWith({});
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider({ tokenEndpointAuthMethod: "none" });
    await fullFlow(mcp, provider);
    const clientId = provider.clientInformation()?.client_id as string;
    const first = provider.tokens()?.refresh_token as string;

    const refreshed = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: first,
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refresh_token).toBeTypeOf("string");
    expect(refreshed.body.refresh_token).not.toBe(first);

    const reused = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: first,
      client_id: clientId,
    });
    expect(reused).toEqual({
      status: 400,
      body: expect.objectContaining({ error: "invalid_grant" }),
    });

    const next = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: refreshed.body.refresh_token as string,
      client_id: clientId,
    });
    expect(next.status).toBe(200);
    expect(server.tokenRequests.map((r) => [r.grantType, r.error])).toEqual([
      ["authorization_code", undefined],
      ["refresh_token", undefined],
      ["refresh_token", "invalid_grant"],
      ["refresh_token", undefined],
    ]);
  });

  it("keeps the refresh token when rotation is off", async () => {
    const server = await authServerWith({ rotateRefreshTokens: false });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider({ tokenEndpointAuthMethod: "none" });
    await fullFlow(mcp, provider);
    const clientId = provider.clientInformation()?.client_id as string;
    const token = provider.tokens()?.refresh_token as string;
    for (let i = 0; i < 2; i++) {
      const refreshed = await tokenRequest(server, {
        grant_type: "refresh_token",
        refresh_token: token,
        client_id: clientId,
      });
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.refresh_token).toBe(token);
    }
  });

  it("refreshes through the SDK after the access token expires", async () => {
    const server = await authServerWith({});
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider();
    await fullFlow(mcp, provider);
    const before = provider.tokens();

    server.expireAccessTokens();
    const client = new Client({ name: "fixture-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcp.mcpUrl), { authProvider: provider }),
    );
    cleanup.push(client);
    await client.callTool({ name: "echo", arguments: { text: "again" } });
    const after = provider.tokens();
    expect(after?.access_token).not.toBe(before?.access_token);
    expect(after?.refresh_token).not.toBe(before?.refresh_token);
  });

  it("issues short-lived access tokens with accessTokenTtl and adds extra token fields", async () => {
    const server = await authServerWith({
      accessTokenTtl: 5,
      extraTokenFields: { workspace_name: "Acme" },
    });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider({ tokenEndpointAuthMethod: "none" });
    await fullFlow(mcp, provider);
    expect(provider.tokens()?.expires_in).toBe(5);
    // The SDK keeps only standard fields, so read the raw response.
    const refreshed = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: provider.tokens()?.refresh_token as string,
      client_id: provider.clientInformation()?.client_id as string,
    });
    expect(refreshed.body).toMatchObject({ expires_in: 5, workspace_name: "Acme" });
  });

  it("redirects back with access_denied when the hook denies, with state and iss", async () => {
    const server = await authServerWith({
      onAuthorize: () => ({ error: "access_denied", errorDescription: "no" }),
    });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider();
    await auth(provider, { serverUrl: mcp.mcpUrl });
    const callback = await followAuthorization(provider.authorizationUrl as URL);
    expect(callback.origin + callback.pathname).toBe(REDIRECT_URL);
    expect(Object.fromEntries(callback.searchParams)).toEqual({
      error: "access_denied",
      error_description: "no",
      state: "test-state",
      iss: server.issuer,
    });

    // The hook can be replaced on the handle.
    server.onAuthorize = () => true;
    const approved = await followAuthorization(provider.authorizationUrl as URL);
    expect(approved.searchParams.get("code")).toMatch(/^code_/);
  });

  it("does not redirect for an unknown client or an unregistered redirect URI", async () => {
    const server = await authServerWith({
      preregistered: [{ clientId: "pre-1", redirectUris: [REDIRECT_URL] }],
    });
    const base = `${server.url}/authorize?response_type=code&code_challenge=x&code_challenge_method=S256`;
    const unknown = await fetch(
      `${base}&client_id=nobody&redirect_uri=${encodeURIComponent(REDIRECT_URL)}`,
      {
        redirect: "manual",
      },
    );
    expect(unknown.status).toBe(400);
    const wrongRedirect = await fetch(
      `${base}&client_id=pre-1&redirect_uri=${encodeURIComponent("http://evil.example/cb")}`,
      {
        redirect: "manual",
      },
    );
    expect(wrongRedirect.status).toBe(400);
  });

  it("requires PKCE with S256", async () => {
    const server = await authServerWith({ preregistered: [{ clientId: "pre-1" }] });
    const callback = await followAuthorization(
      `${server.url}/authorize?response_type=code&client_id=pre-1&redirect_uri=${encodeURIComponent(REDIRECT_URL)}&code_challenge=abc&code_challenge_method=plain`,
    );
    expect(callback.searchParams.get("error")).toBe("invalid_request");
  });

  it("refuses a code twice and a wrong code verifier", async () => {
    const server = await authServerWith({ preregistered: [{ clientId: "pre-1" }] });
    const verifier = "v".repeat(43);
    const challenge = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ).toString("base64url");
    const authorize = async () =>
      (
        await followAuthorization(
          `${server.url}/authorize?response_type=code&client_id=pre-1&redirect_uri=${encodeURIComponent(REDIRECT_URL)}&code_challenge=${challenge}&code_challenge_method=S256`,
        )
      ).searchParams.get("code") as string;
    const exchange = (code: string, codeVerifier: string) =>
      tokenRequest(server, {
        grant_type: "authorization_code",
        client_id: "pre-1",
        code,
        redirect_uri: REDIRECT_URL,
        code_verifier: codeVerifier,
      });

    const code = await authorize();
    expect((await exchange(code, verifier)).status).toBe(200);
    expect((await exchange(code, verifier)).body.error).toBe("invalid_grant");
    expect((await exchange(await authorize(), "w".repeat(43))).body.error).toBe("invalid_grant");
  });

  it("validates client ID metadata documents", async () => {
    let doc: Record<string, unknown> = {
      ...cimdDocument,
      client_id: "https://other.example/c.json",
    };
    const server = await authServerWith({ fetchClientDocument: async () => doc });
    const url = (clientId: string) =>
      `${server.url}/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(REDIRECT_URL)}&code_challenge=x&code_challenge_method=S256`;

    expect((await fetch(url(CIMD_URL), { redirect: "manual" })).status).toBe(400);
    doc = { ...cimdDocument, client_secret: "s" };
    expect((await fetch(url(CIMD_URL), { redirect: "manual" })).status).toBe(400);
    doc = { ...cimdDocument, redirect_uris: ["http://127.0.0.1:9/elsewhere"] };
    expect((await fetch(url(CIMD_URL), { redirect: "manual" })).status).toBe(400);
    doc = cimdDocument;
    expect((await fetch(url(CIMD_URL), { redirect: "manual" })).status).toBe(302);
    doc = { ...cimdDocument, token_endpoint_auth_method: "private_key_jwt" };
    expect((await fetch(url(CIMD_URL), { redirect: "manual" })).status).toBe(400);
    // Not CIMD URLs: http, a query, a fragment, credentials, dot segments.
    for (const clientId of [
      "http://client.example/c.json",
      "https://client.example/c.json?x=1",
      "https://client.example/c.json#x",
      "https://user@client.example/c.json",
      "https://client.example/a/../c.json",
    ]) {
      expect((await fetch(url(clientId), { redirect: "manual" })).status).toBe(400);
    }
  });

  it("refuses CIMD client IDs when CIMD is off", async () => {
    const server = await authServerWith({
      cimd: false,
      fetchClientDocument: async () => cimdDocument,
    });
    const response = await fetch(
      `${server.url}/authorize?response_type=code&client_id=${encodeURIComponent(CIMD_URL)}&redirect_uri=${encodeURIComponent(REDIRECT_URL)}&code_challenge=x&code_challenge_method=S256`,
      { redirect: "manual" },
    );
    expect(response.status).toBe(400);
  });

  it("revokes the whole token family on reuse when asked", async () => {
    const server = await authServerWith({ revokeFamilyOnReuse: true });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider({ tokenEndpointAuthMethod: "none" });
    await fullFlow(mcp, provider);
    const clientId = provider.clientInformation()?.client_id as string;
    const first = provider.tokens()?.refresh_token as string;
    const refreshed = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: first,
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);

    const reused = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: first,
      client_id: clientId,
    });
    expect(reused.body.error).toBe("invalid_grant");
    // The newer tokens from the same authorization are gone too.
    const newer = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: refreshed.body.refresh_token as string,
      client_id: clientId,
    });
    expect(newer.body.error).toBe("invalid_grant");
    const call = await fetch(mcp.mcpUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${refreshed.body.access_token}` },
      body: "{}",
    });
    expect(call.status).toBe(401);
  });

  it("issues no refresh token when asked", async () => {
    const server = await authServerWith({ issueRefreshTokens: false });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider();
    await fullFlow(mcp, provider);
    expect(provider.tokens()?.access_token).toBeTypeOf("string");
    expect(provider.tokens()?.refresh_token).toBeUndefined();
  });

  it("leaves iss out of redirects and metadata when issParameter is off", async () => {
    const server = await authServerWith({ issParameter: false });
    const mcp = await protectedServer(server);
    expect(server.metadata.authorization_response_iss_parameter_supported).toBe(false);
    const provider = new MemoryProvider();
    await auth(provider, { serverUrl: mcp.mcpUrl });
    const callback = await followAuthorization(provider.authorizationUrl as URL);
    expect(callback.searchParams.has("iss")).toBe(false);
    expect(
      await auth(provider, {
        serverUrl: mcp.mcpUrl,
        authorizationCode: callback.searchParams.get("code") as string,
      }),
    ).toBe("AUTHORIZED");
  });

  it("holds token requests in onTokenRequest, so a test can order concurrent refreshes", async () => {
    const server = await authServerWith({ rotateRefreshTokens: true });
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider({ tokenEndpointAuthMethod: "none" });
    await fullFlow(mcp, provider);
    const clientId = provider.clientInformation()?.client_id as string;
    const token = provider.tokens()?.refresh_token as string;

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    server.onTokenRequest = async () => {
      calls++;
      if (calls === 1) await held;
    };
    const refresh = () =>
      tokenRequest(server, {
        grant_type: "refresh_token",
        refresh_token: token,
        client_id: clientId,
      });
    const first = refresh();
    await new Promise((r) => setTimeout(r, 20));
    const second = await refresh(); // runs while the first is held
    expect(second.status).toBe(200);
    release();
    expect((await first).body.error).toBe("invalid_grant");
  });

  it("parses Basic client credentials strictly", async () => {
    const server = await authServerWith({
      preregistered: [{ clientId: "pre 1", clientSecret: "s+cret" }],
    });
    const basic = (value: string, extra: Record<string, string> = {}) =>
      fetch(`${server.url}/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${Buffer.from(value).toString("base64")}`,
        },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "x", ...extra }),
      });
    // Form-encoded: + is a space, %2B is a plus. Authenticated, then the grant is refused.
    const ok = await basic("pre+1:s%2Bcret");
    expect(((await ok.json()) as { error: string }).error).toBe("invalid_grant");
    for (const bad of ["pre+1", "pre+1:%E0%A4%A", "pre+1:wrong"]) {
      const response = await basic(bad);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toMatch(/^Basic/);
    }
    const both = await basic("pre+1:s%2Bcret", { client_secret: "s+cret" });
    expect(both.status).toBe(400);
  });

  it("refuses PKCE values outside RFC 7636", async () => {
    const server = await authServerWith({ preregistered: [{ clientId: "pre-1" }] });
    const callback = await followAuthorization(
      `${server.url}/authorize?response_type=code&client_id=pre-1&redirect_uri=${encodeURIComponent(REDIRECT_URL)}&code_challenge=short&code_challenge_method=S256`,
    );
    expect(callback.searchParams.get("error")).toBe("invalid_request");
  });

  it("revokes every token on request", async () => {
    const server = await authServerWith({});
    const mcp = await protectedServer(server);
    const provider = new MemoryProvider({ tokenEndpointAuthMethod: "none" });
    await fullFlow(mcp, provider);
    server.revokeTokens();
    const access = await fetch(mcp.mcpUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${provider.tokens()?.access_token}` },
      body: "{}",
    });
    expect(access.status).toBe(401);
    const refresh = await tokenRequest(server, {
      grant_type: "refresh_token",
      refresh_token: provider.tokens()?.refresh_token as string,
      client_id: provider.clientInformation()?.client_id as string,
    });
    expect(refresh.body.error).toBe("invalid_grant");
  });
});
