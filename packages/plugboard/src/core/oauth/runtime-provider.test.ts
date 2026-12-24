// Integration tests for the runtime-mode OAuth provider (#7, auth.md §1.4 and §3.3) against the
// fixture MCP server and an authorization server with single-use rotating refresh tokens.

import {
  type AuthServer,
  type AuthServerOptions,
  followAuthorization,
  type McpFixture,
  startAuthServer,
  startMcpServer,
} from "@ai-vita/plugboard-fixtures";
import type { StoredOAuthTokens } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createCheckedFetch } from "../checked-fetch.ts";
import type { Caps, PlugboardConfig } from "../config.ts";
import { createCrypto } from "../crypto.ts";
import { aad, decryptJson, encryptJson } from "../encrypted.ts";
import { isAuthRequired, PlugboardError } from "../errors.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import { resolveConfig } from "../resolve-config.ts";
import type { Store } from "../store.ts";
import { connectorRow } from "../testing/store-contract.ts";
import type {
  CheckedFetch,
  Connection,
  ConnectionSecrets,
  Connector,
  ConnectorClient,
  Context,
  McpClient,
} from "../types.ts";
import { connectUpstream, toUpstreamError } from "../upstream.ts";
import { createRuntimeOAuth, type RuntimeOAuth, refreshGate } from "./runtime-provider.ts";

const SECRET = "s".repeat(32);
const crypto = createCrypto([SECRET]);
const ORIGIN = "http://localhost:3000";
const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  refreshGate.maxHoldMs = 20_000;
  while (closers.length > 0) await closers.pop()?.();
});

interface Setup {
  config: PlugboardConfig;
  caps: Caps;
  store: Store;
  authServer: AuthServer;
  mcp: McpFixture;
  connector: Connector;
}

async function setup(authOptions: AuthServerOptions = {}): Promise<Setup> {
  const store = createMemoryStore();
  const authServer = await startAuthServer({ rotateRefreshTokens: true, ...authOptions });
  closers.push(() => authServer.close());
  const mcp = await startMcpServer({ auth: "oauth", authServer });
  closers.push(() => mcp.close());
  const config: PlugboardConfig = {
    baseURL: ORIGIN,
    secret: SECRET,
    store,
    getContext: async (req) => (req.headers.get("x-test-user") === "admin" ? admin : null),
    connectUrl: (c) => `/connect/${c.slug}`,
    dangerouslyAllowPrivateNetwork: true,
  };
  const caps = plugboard(config);
  const connector = await store.connectors.create(
    connectorRow({ url: mcp.mcpUrl, slug: "fixture" }),
  );
  return { config, caps, store, authServer, mcp, connector };
}

/** Connects the shared connection through the real connect route and callback. */
async function connect(s: Setup): Promise<Connection> {
  const res = await s.caps.handler(
    new Request(`${ORIGIN}/api/plugboard/connectors/${s.connector.id}/connect`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-test-user": "admin" },
      body: JSON.stringify({ scope: "shared" }),
    }),
  );
  const { url } = (await res.json()) as { url: string };
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const target = await followAuthorization(url);
  const done = await s.caps.handler(
    new Request(target, { headers: { cookie, "x-test-user": "admin" } }),
  );
  expect(done.headers.get("location")).toContain("plugboard=connected");
  return row(s);
}

async function row(s: Setup): Promise<Connection> {
  const found = await s.store.connections.find("org_a", s.connector.id, null);
  if (!found) throw new Error("no shared connection");
  return found;
}

function secretsOf(connection: Connection): ConnectionSecrets {
  if (!connection.secrets) throw new Error("no secrets");
  return decryptJson(crypto, connection.secrets, aad.connectionSecrets(connection.id));
}

interface Instance {
  oauth: RuntimeOAuth;
  fetch: CheckedFetch;
  /** Answered GET requests to the MCP endpoint (the client's event stream). */
  streams: number;
  /** 401 answers from the MCP endpoint. */
  unauthorized: number;
}

/** What one `plugboard()` instance holds: its own runtime OAuth state over the shared store. */
function instance(s: Setup, wrapFetch?: (base: CheckedFetch) => CheckedFetch): Instance {
  const base = createCheckedFetch({ allowPrivateNetwork: true });
  const wrapped = wrapFetch ? wrapFetch(base) : base;
  const config = resolveConfig(s.config);
  const i: Instance = {
    oauth: createRuntimeOAuth({ config, store: s.store, crypto }),
    streams: 0,
    unauthorized: 0,
    fetch: async (input, init) => {
      const response = await wrapped(input, init);
      if (String(input) === s.mcp.mcpUrl) {
        if ((init?.method ?? "GET") === "GET") i.streams++;
        if (response.status === 401) i.unauthorized++;
      }
      return response;
    },
  };
  return i;
}

/**
 * A connected client. Waits for the event stream request the client sends after connecting, so
 * that request cannot race a test's own requests after it expires the tokens.
 */
async function client(s: Setup, i: Instance, connection: Connection): Promise<McpClient> {
  const before = i.streams;
  const c = await connectUpstream(
    { config: resolveConfig(s.config), fetch: i.fetch },
    s.connector,
    { authProvider: i.oauth.provider(s.connector, connection) },
  );
  closers.push(() => c.close().catch(() => {}));
  await vi.waitFor(() => expect(i.streams).toBeGreaterThan(before));
  return c;
}

const refreshes = (s: Setup) =>
  s.authServer.tokenRequests.filter((r) => r.grantType === "refresh_token");

const toolNames = async (c: McpClient) => (await c.listTools()).tools.map((t) => t.name);

/** The PlugboardError behind a failed MCP call. */
async function failure(promise: Promise<unknown>): Promise<PlugboardError> {
  const error = await promise.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (e: unknown) => e,
  );
  return toUpstreamError(error);
}

/** A latch a test opens to let held work continue. */
function latch() {
  let open!: () => void;
  const opened = new Promise<void>((r) => {
    open = r;
  });
  return { open, opened };
}

describe("runtime-mode provider", () => {
  test("refreshes an expired token, saves it with compare-and-swap and keeps the connection", async () => {
    const s = await setup();
    const connected = await connect(s);
    const before = secretsOf(connected);
    const c = await client(s, instance(s), connected);
    s.authServer.expireAccessTokens();

    expect(await toolNames(c)).toContain("notes.search");

    const after = await row(s);
    expect(after.status).toBe("active");
    expect(after.credentialsVersion).toBe(connected.credentialsVersion); // refresh keeps the key
    const secrets = secretsOf(after);
    expect(secrets.tokens?.refresh_token).not.toBe(before.tokens?.refresh_token);
    expect(secrets.client).toEqual(before.client);
    expect(refreshes(s).map((r) => r.error)).toEqual([undefined]);
  });

  test("two instances sharing one store refreshing at once leave the newest tokens", async () => {
    const s = await setup();
    const connected = await connect(s);
    const a = instance(s);
    const b = instance(s);
    const ca = await client(s, a, connected);
    const cb = await client(s, b, connected);
    s.authServer.expireAccessTokens();

    // Hold the first refresh at the authorization server, so the second one overtakes it with
    // the same refresh token and the first then gets invalid_grant.
    const held = latch();
    let first = true;
    s.authServer.onTokenRequest = async ({ grantType }) => {
      if (grantType !== "refresh_token" || !first) return;
      first = false;
      await held.opened;
    };
    const listA = toolNames(ca);
    await vi.waitFor(() => expect(refreshes(s).length).toBeGreaterThan(0));
    expect(await toolNames(cb)).toContain("notes.search");
    held.open();
    expect(await listA).toContain("notes.search");

    const after = await row(s);
    expect(after.status).toBe("active");
    // Records are in arrival order: A's held refresh lost to B's and got invalid_grant, then A
    // retried its request with the tokens B saved, without refreshing again.
    expect(refreshes(s).map((r) => r.error)).toEqual(["invalid_grant", undefined]);

    // The stored refresh token is the newest: one more refresh with it works.
    s.authServer.expireAccessTokens();
    const fresh = await client(s, instance(s), after);
    expect(await toolNames(fresh)).toContain("notes.search");
    expect(refreshes(s).at(-1)?.error).toBeUndefined();
  });

  test("an invalid_grant seen before the winner saved still leaves the connection active", async () => {
    const s = await setup();
    const connected = await connect(s);
    // A's refresh succeeds at the server, but its answer is held before A can save it.
    const held = latch();
    let holding = true;
    const a = instance(s, (base) => async (input, init) => {
      const response = await base(input, init);
      const body = init?.body;
      if (
        holding &&
        body instanceof URLSearchParams &&
        body.get("grant_type") === "refresh_token"
      ) {
        holding = false;
        await held.opened;
      }
      return response;
    });
    const b = instance(s);
    const ca = await client(s, a, connected);
    const cb = await client(s, b, connected);
    s.authServer.expireAccessTokens();

    const listA = toolNames(ca);
    await vi.waitFor(() => expect(refreshes(s).length).toBeGreaterThan(0));
    // B reuses the rotated refresh token while the store still holds it: B cannot tell this
    // from a revoked grant, so its caller gets auth_required.
    const error = await failure(cb.listTools());
    expect(isAuthRequired(error)).toBe(true);
    expect((await row(s)).status).toBe("needs_reauth");

    held.open();
    expect(await listA).toContain("notes.search");
    const after = await row(s);
    expect(after.status).toBe("active");
    expect(secretsOf(after).tokens?.refresh_token).not.toBe(
      secretsOf(connected).tokens?.refresh_token,
    );
  });

  test("requests in one process wait for its refresh instead of refreshing the same token", async () => {
    const s = await setup();
    const connected = await connect(s);
    const i = instance(s);
    const c1 = await client(s, i, connected);
    const c2 = await client(s, i, connected);
    s.authServer.expireAccessTokens();

    const held = latch();
    s.authServer.onTokenRequest = async ({ grantType }) => {
      if (grantType === "refresh_token") await held.opened;
    };
    const one = toolNames(c1);
    const two = toolNames(c2);
    // Both requests failed with the old token while one refresh is held.
    await vi.waitFor(() => expect(i.unauthorized).toBe(2));
    await vi.waitFor(() => expect(refreshes(s)).toHaveLength(1));
    held.open();
    expect(await one).toContain("notes.search");
    expect(await two).toContain("notes.search");
    // The second request waited, then retried with the stored token instead of refreshing.
    expect(refreshes(s).map((r) => r.error)).toEqual([undefined]);
    expect((await row(s)).status).toBe("active");
  });

  test("concurrent requests on one transport share one refresh", async () => {
    const s = await setup();
    const connected = await connect(s);
    const i = instance(s);
    const c = await client(s, i, connected);
    s.authServer.expireAccessTokens();

    const held = latch();
    s.authServer.onTokenRequest = async ({ grantType }) => {
      if (grantType === "refresh_token") await held.opened;
    };
    const lists = [toolNames(c), toolNames(c), c.callTool({ name: "echo", arguments: {} })];
    await vi.waitFor(() => expect(i.unauthorized).toBe(3));
    held.open();
    await Promise.all(lists);
    expect(refreshes(s).map((r) => r.error)).toEqual([undefined]);
  });

  test("a disconnect during a refresh answers auth_required not_connected", async () => {
    const s = await setup();
    const connected = await connect(s);
    const c = await client(s, instance(s), connected);
    s.authServer.expireAccessTokens();

    const held = latch();
    s.authServer.onTokenRequest = async ({ grantType }) => {
      if (grantType === "refresh_token") await held.opened;
    };
    const list = failure(c.listTools());
    await vi.waitFor(() => expect(refreshes(s)).toHaveLength(1));
    await s.store.connections.delete("org_a", connected.id);
    held.open();
    const error = await list;
    expect(error.code).toBe("auth_required");
    expect(error.details).toMatchObject({ reason: "not_connected" });
    expect(await s.store.connections.find("org_a", s.connector.id, null)).toBeNull();
  });

  test("a label rename during a refresh keeps the new tokens", async () => {
    const s = await setup();
    const connected = await connect(s);
    const c = await client(s, instance(s), connected);
    s.authServer.expireAccessTokens();

    const held = latch();
    s.authServer.onTokenRequest = async ({ grantType }) => {
      if (grantType === "refresh_token") await held.opened;
    };
    const list = toolNames(c);
    await vi.waitFor(() => expect(refreshes(s).length).toBeGreaterThan(0));
    const renamed = await s.store.connections.update("org_a", connected.id, {
      accountLabel: "Team workspace",
    });
    held.open();
    expect(await list).toContain("notes.search");

    const after = await row(s);
    expect(after.accountLabel).toBe("Team workspace");
    expect(after.version).toBeGreaterThan(renamed?.version ?? 0);
    expect(secretsOf(after).tokens?.refresh_token).not.toBe(
      secretsOf(connected).tokens?.refresh_token,
    );
  });

  test("a revoked refresh token sets needs_reauth and the caller gets auth_required", async () => {
    const s = await setup();
    const connected = await connect(s);
    const c = await client(s, instance(s), connected);
    s.authServer.revokeTokens();

    const error = await failure(c.listTools());
    expect(error).toBeInstanceOf(PlugboardError);
    expect(error.code).toBe("auth_required");
    expect(error.details).toEqual({
      connectorId: s.connector.id,
      connectorSlug: "fixture",
      connectionId: connected.id,
      scope: "shared",
      reason: "needs_reauth",
      connectUrl: "/connect/fixture",
    });
    const after = await row(s);
    expect(after.status).toBe("needs_reauth");
    expect(secretsOf(after)).toEqual(secretsOf(connected)); // never deleted
    expect(refreshes(s).map((r) => r.error)).toEqual(["invalid_grant"]);
  });

  test("adding a pre-registered client after connecting does not change the refresh client", async () => {
    const s = await setup({ preregistered: [{ clientId: "pre_1", clientSecret: "pre-secret" }] });
    const connected = await connect(s);
    const dcrClientId = secretsOf(connected).client?.client_id;
    expect(secretsOf(connected).client?.kind).toBe("dcr");
    await s.store.connectors.update("org_a", s.connector.id, {
      client: encryptJson<ConnectorClient>(
        crypto,
        { issuer: s.authServer.issuer, clientId: "pre_1", clientSecret: "pre-secret" },
        aad.connectorClient(s.connector.id),
      ),
    });

    const c = await client(s, instance(s), connected);
    s.authServer.expireAccessTokens();
    expect(await toolNames(c)).toContain("notes.search");
    expect(refreshes(s).map((r) => r.clientId)).toEqual([dcrClientId]);
  });

  test("a rotated pre-registered client secret is used at refresh", async () => {
    const s = await setup({ preregistered: [{ clientId: "pre_1", clientSecret: "old-secret" }] });
    const setClient = (clientSecret: string) =>
      s.store.connectors.update("org_a", s.connector.id, {
        client: encryptJson<ConnectorClient>(
          crypto,
          { issuer: s.authServer.issuer, clientId: "pre_1", clientSecret },
          aad.connectorClient(s.connector.id),
        ),
      });
    await setClient("old-secret");
    const connected = await connect(s);
    expect(secretsOf(connected).client).toMatchObject({
      kind: "preregistered",
      client_id: "pre_1",
    });

    const registered = s.authServer.clients.get("pre_1");
    if (!registered) throw new Error("no pre-registered client");
    registered.clientSecret = "new-secret";
    await setClient("new-secret");

    const c = await client(s, instance(s), connected);
    s.authServer.expireAccessTokens();
    expect(await toolNames(c)).toContain("notes.search");
    expect(refreshes(s).map((r) => [r.clientId, r.error])).toEqual([["pre_1", undefined]]);
  });

  test("without a refresh token an expired connection needs re-authorization", async () => {
    const s = await setup({ issueRefreshTokens: false });
    const connected = await connect(s);
    const c = await client(s, instance(s), connected);
    s.authServer.expireAccessTokens();

    const error = await failure(c.listTools());
    expect(isAuthRequired(error)).toBe(true);
    expect((await row(s)).status).toBe("needs_reauth");
    expect(refreshes(s)).toHaveLength(0);
  });

  test("a refresh that fails with a server error answers upstream_error and keeps the grant", async () => {
    const s = await setup();
    const connected = await connect(s);
    const c = await client(s, instance(s), connected);
    s.authServer.expireAccessTokens();
    s.authServer.onTokenRequest = () => {
      throw new Error("the authorization server is down");
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const error = await failure(c.listTools());
    expect(error.code).toBe("upstream_error");
    const after = await row(s);
    expect(after.status).toBe("active");
    expect(secretsOf(after)).toEqual(secretsOf(connected));
  });

  test("a failed refresh never shows the credentials it used", async () => {
    const s = await setup();
    const connected = await connect(s);
    const { tokens } = secretsOf(connected);
    const run = instance(s).oauth.refreshProvider(s.connector, connected);
    await run.clientInformation({ issuer: s.authServer.issuer });
    const echo = new Error(`invalid_request: ${tokens?.refresh_token} ${tokens?.access_token}`);
    const error = await failure(run.settle(echo));
    expect(error.details).toEqual({ message: "invalid_request: [redacted] [redacted]" });
  });

  test("a disconnected connection answers auth_required not_connected", async () => {
    const s = await setup();
    const connected = await connect(s);
    const c = await client(s, instance(s), connected);
    await s.store.connections.delete("org_a", connected.id);
    s.authServer.expireAccessTokens();

    const error = await failure(c.listTools());
    expect(error.code).toBe("auth_required");
    expect(error.details).toMatchObject({ reason: "not_connected" });
  });

  test("a new connect during a refresh wins over the refreshed tokens", async () => {
    const s = await setup();
    const connected = await connect(s);
    // Records the refresh token each refresh issued, in order.
    const issued: string[] = [];
    const i = instance(s, (base) => async (input, init) => {
      const response = await base(input, init);
      const body = init?.body;
      if (body instanceof URLSearchParams && body.get("grant_type") === "refresh_token") {
        const json = (await response.clone().json()) as { refresh_token?: string };
        if (json.refresh_token) issued.push(json.refresh_token);
      }
      return response;
    });
    const c = await client(s, i, connected);
    s.authServer.expireAccessTokens();

    const held = latch();
    let first = true;
    s.authServer.onTokenRequest = async ({ grantType }) => {
      if (grantType !== "refresh_token" || !first) return;
      first = false;
      await held.opened;
    };
    const list = toolNames(c);
    await vi.waitFor(() => expect(refreshes(s).length).toBeGreaterThan(0));
    s.authServer.onTokenRequest = undefined;
    const reconnected = await connect(s);
    held.open();
    expect(await list).toContain("notes.search");

    // The held refresh of the old grant was dropped; anything stored since grew from the new one.
    const after = await row(s);
    expect(after.status).toBe("active");
    expect(after.credentialsVersion).toBe(reconnected.credentialsVersion);
    expect(issued.length).toBeGreaterThan(0);
    expect(secretsOf(after).tokens?.refresh_token).not.toBe(issued[0]);
  });

  test("caches discovery per connection until invalidated", async () => {
    const s = await setup();
    const connected = await connect(s);
    const metadataRequests: string[] = [];
    const i = instance(s, (base) => async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith("/.well-known/")) metadataRequests.push(url.pathname);
      return base(input, init);
    });
    const c = await client(s, i, connected);
    s.authServer.expireAccessTokens();
    await toolNames(c);
    const afterFirst = metadataRequests.length;
    expect(afterFirst).toBeGreaterThan(0);

    s.authServer.expireAccessTokens();
    await toolNames(c);
    expect(metadataRequests).toHaveLength(afterFirst);

    const provider = i.oauth.refreshProvider(s.connector, connected);
    expect(provider.discoveryState()).toBeDefined();
    await provider.invalidateCredentials("discovery");
    expect(provider.discoveryState()).toBeUndefined();
    expect(i.oauth.refreshProvider(s.connector, connected).discoveryState()).toBeUndefined();
  });

  test("hands the SDK the recorded client, issuer-stamped, with its auth method", async () => {
    const s = await setup();
    const connected = await connect(s);
    const secrets = secretsOf(connected);
    const client = {
      kind: "dcr" as const,
      issuer: s.authServer.issuer,
      client_id: "dcr_x",
      client_secret: "x",
      token_endpoint_auth_method: "client_secret_post",
    };
    await s.store.connections.update("org_a", connected.id, {
      secrets: encryptJson<ConnectionSecrets>(
        crypto,
        { ...secrets, client },
        aad.connectionSecrets(connected.id),
      ),
    });
    const provider = instance(s).oauth.refreshProvider(s.connector, connected);
    expect(await provider.clientInformation({ issuer: s.authServer.issuer })).toEqual({
      client_id: "dcr_x",
      client_secret: "x",
      token_endpoint_auth_method: "client_secret_post",
      issuer: s.authServer.issuer,
    });
    expect(provider.clientMetadataUrl).toBeUndefined();
    // Another issuer: only a new connect helps.
    const error = await instance(s)
      .oauth.refreshProvider(s.connector, connected)
      .clientInformation({ issuer: "https://other.example.com" })
      .catch((e: unknown) => e);
    expect(isAuthRequired(error)).toBe(true);
    expect((await row(s)).status).toBe("needs_reauth");
  });

  test("invalid_client compares tokens too: a new connect is retried, a dead client is marked", async () => {
    const s = await setup();
    const connected = await connect(s);
    const i = instance(s);
    const issuer = { issuer: s.authServer.issuer };

    // The stored tokens changed during the run (a new connect): the refresh ends, and settling it
    // lets the transport retry with the stored tokens.
    const changed = i.oauth.refreshProvider(s.connector, connected);
    await changed.clientInformation(issuer);
    const secrets = secretsOf(connected);
    const newTokens = { ...(secrets.tokens as StoredOAuthTokens), access_token: "new" };
    await s.store.connections.update("org_a", connected.id, {
      secrets: encryptJson<ConnectionSecrets>(
        crypto,
        { ...secrets, tokens: newTokens },
        aad.connectionSecrets(connected.id),
      ),
    });
    const ended = await changed.invalidateCredentials("client").catch((e: unknown) => e);
    expect(ended).toBeInstanceOf(Error);
    await expect(changed.settle(ended)).resolves.toBeUndefined();
    expect((await row(s)).status).toBe("active");
    expect(await i.oauth.provider(s.connector, connected).token()).toBe("new");

    // Unchanged tokens: the client is dead, so the connection needs a new connect.
    const dead = i.oauth.refreshProvider(s.connector, connected);
    await dead.clientInformation(issuer);
    const error = await dead.invalidateCredentials("client").catch((e: unknown) => e);
    expect(isAuthRequired(error)).toBe(true);
    expect((await row(s)).status).toBe("needs_reauth");
    // The next refresh stops at the dead row without asking the authorization server.
    const next = await i.oauth
      .refreshProvider(s.connector, connected)
      .clientInformation(issuer)
      .catch((e: unknown) => e);
    expect(isAuthRequired(next)).toBe(true);
  });

  test("a pending connection answers not_connected and is left as it is", async () => {
    const s = await setup();
    const pending = await s.store.connections.upsertPending({
      orgId: "org_a",
      connectorId: s.connector.id,
      ownerUserId: null,
      status: "pending",
      authType: null,
      secrets: null,
      expiresAt: null,
      accountLabel: null,
      createdBy: "u_admin",
    });
    const error = await instance(s)
      .oauth.refreshProvider(s.connector, pending)
      .clientInformation({ issuer: s.authServer.issuer })
      .catch((e: unknown) => e);
    expect(isAuthRequired(error) && error.details?.reason).toBe("not_connected");
    expect(await row(s)).toEqual(pending);
  });

  test("another OAuth error from the token endpoint answers upstream_error and frees the gate", async () => {
    const s = await setup();
    const connected = await connect(s);
    const i = instance(s, (base) => async (input, init) => {
      const body = init?.body;
      if (body instanceof URLSearchParams && body.get("grant_type") === "refresh_token") {
        return Response.json({ error: "invalid_scope" }, { status: 400 });
      }
      return base(input, init);
    });
    const c = await client(s, i, connected);
    s.authServer.expireAccessTokens();

    const error = await failure(c.listTools());
    expect(error.code).toBe("upstream_error");
    expect((await row(s)).status).toBe("active");
    const started = Date.now();
    await i.oauth.provider(s.connector, connected).token();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("an invalid_grant after another process saved retries with the stored tokens", async () => {
    const s = await setup();
    const connected = await connect(s);
    // Plays another process: the refresh this instance sends is first beaten by a real refresh
    // whose tokens are saved to the store, then answered with invalid_grant.
    const other = instance(s);
    const i = instance(s, (base) => async (input, init) => {
      const body = init?.body;
      if (body instanceof URLSearchParams && body.get("grant_type") === "refresh_token") {
        const current = secretsOf(await row(s));
        const won = await base(input, init);
        const tokens = { ...(await won.json()), issuer: s.authServer.issuer } as StoredOAuthTokens;
        const latest = await row(s);
        await s.store.connections.update("org_a", latest.id, {
          secrets: encryptJson<ConnectionSecrets>(
            crypto,
            { ...current, tokens },
            aad.connectionSecrets(latest.id),
          ),
        });
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return base(input, init);
    });
    const c = await client(s, i, connected);
    s.authServer.expireAccessTokens();
    vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await toolNames(c)).toContain("notes.search");
    expect((await row(s)).status).toBe("active");
    // Only the other process's refresh: this one retried with its tokens, without refreshing.
    expect(refreshes(s).map((r) => r.error)).toEqual([undefined]);
    // The stored tokens are the newest: another instance refreshes with them.
    s.authServer.expireAccessTokens();
    expect(await toolNames(await client(s, other, await row(s)))).toContain("notes.search");
  });

  test("a refresh that hangs holds other requests only for a bounded time", async () => {
    const s = await setup();
    const connected = await connect(s);
    refreshGate.maxHoldMs = 50;
    const i = instance(s);
    const c = await client(s, i, connected);
    s.authServer.expireAccessTokens();
    s.authServer.onTokenRequest = () => new Promise(() => {}); // never answers
    void c.listTools().catch(() => {});
    await vi.waitFor(() => expect(refreshes(s)).toHaveLength(1));

    const token = await i.oauth.provider(s.connector, connected).token();
    expect(token).toBe(secretsOf(connected).tokens?.access_token);
  });
});
