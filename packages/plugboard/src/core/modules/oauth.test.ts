// Integration tests for the OAuth connect flow (#6) against the fixture MCP and OAuth servers.

import { createServer } from "node:http";
import { Readable } from "node:stream";
import {
  type AuthServer,
  type AuthServerOptions,
  followAuthorization,
  type McpFixture,
  startAuthServer,
  startMcpServer,
} from "@ai-vita/plugboard-fixtures";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Caps, PlugboardConfig } from "../config.ts";
import { createCrypto } from "../crypto.ts";
import { aad, decryptJson, encryptJson } from "../encrypted.ts";
import { createMemoryStore } from "../memory-store.ts";
import { openFlowCookie } from "../oauth/flow-cookie.ts";
import { toolRefresh } from "../oauth/limits.ts";
import { plugboard } from "../plugboard.ts";
import type { Store } from "../store.ts";
import { connectorRow } from "../testing/store-contract.ts";
import type {
  Connection,
  ConnectionSecrets,
  Connector,
  ConnectorClient,
  Context,
  HeaderDecl,
  NewConnector,
} from "../types.ts";

const SECRET = "s".repeat(32);
const crypto = createCrypto([SECRET]);
const HTTPS_ORIGIN = "https://app.example.com";
const HTTP_ORIGIN = "http://localhost:3000";

const users: Record<string, Context> = {
  admin: { userId: "u_admin", orgId: "org_a", role: "admin" },
  member: { userId: "u_member", orgId: "org_a", role: "member" },
  other: { userId: "u_admin", orgId: "org_b", role: "admin" },
};

async function getContext(req: Request): Promise<Context | null> {
  return users[req.headers.get("x-test-user") ?? ""] ?? null;
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (closers.length > 0) await closers.pop()?.();
});

interface Setup {
  caps: Caps;
  store: Store;
  origin: string;
  mcp: McpFixture;
  authServer: AuthServer | undefined;
  connector: Connector;
}

async function setup(options: {
  auth: "none" | "oauth" | "headers";
  authServer?: AuthServerOptions;
  origin?: string;
  config?:
    | Partial<PlugboardConfig>
    | ((authServer: AuthServer | undefined) => Partial<PlugboardConfig>);
  connector?: Partial<NewConnector>;
}): Promise<Setup> {
  const origin = options.origin ?? HTTP_ORIGIN;
  const store = createMemoryStore();
  let caps: Caps | undefined;
  let authServer: AuthServer | undefined;
  if (options.auth === "oauth") {
    authServer = await startAuthServer({
      // CIMD with an https baseURL: the fixture fetches the document from Plugboard's handler.
      fetchClientDocument: async (url) => (await (caps as Caps).handler(new Request(url))).json(),
      ...options.authServer,
    });
    closers.push(() => (authServer as AuthServer).close());
  }
  const mcp = await startMcpServer({
    auth: options.auth,
    ...(authServer && { authServer }),
  });
  closers.push(() => mcp.close());
  caps = plugboard({
    baseURL: origin,
    secret: SECRET,
    store,
    getContext,
    dangerouslyAllowPrivateNetwork: true,
    ...(typeof options.config === "function" ? options.config(authServer) : options.config),
  });
  const connector = await store.connectors.create(
    connectorRow({ url: mcp.mcpUrl, slug: "fixture", ...options.connector }),
  );
  return { caps, store, origin, mcp, authServer, connector };
}

function connectRequest(s: Setup, body: Record<string, unknown>, user = "admin"): Request {
  return new Request(`${s.origin}/api/plugboard/connectors/${s.connector.id}/connect`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: s.origin, "x-test-user": user },
    body: JSON.stringify(body),
  });
}

/** Starts a connect; returns the authorization URL and the cookie pair for the callback. */
async function startConnect(
  s: Setup,
  body: Record<string, unknown> = { scope: "shared" },
  user = "admin",
) {
  const res = await s.caps.handler(connectRequest(s, body, user));
  const json = (await res.json()) as { status: string; url: string };
  expect(res.status, JSON.stringify(json)).toBe(200);
  expect(json.status).toBe("redirect");
  expect(json).not.toHaveProperty("setCookie");
  const setCookie = res.headers.get("set-cookie") ?? "";
  const state = new URL(json.url).searchParams.get("state") ?? "";
  expect(setCookie.startsWith(`pb_oauth_${state}=`)).toBe(true);
  return { url: json.url, cookie: setCookie.split(";")[0] ?? "", state, setCookie };
}

/** Plays the browser at the authorization server, then arrives at the callback. */
async function callback(
  s: Setup,
  flow: { url: string; cookie: string },
  user = "admin",
  edit?: (u: URL) => void,
) {
  const target = await followAuthorization(flow.url);
  edit?.(target);
  const res = await s.caps.handler(
    new Request(target, { headers: { cookie: flow.cookie, "x-test-user": user } }),
  );
  expect(res.status).toBe(303);
  return { res, location: new URL(res.headers.get("location") ?? "") };
}

async function shared(s: Setup): Promise<Connection> {
  const row = await s.store.connections.find("org_a", s.connector.id, null);
  if (!row) throw new Error("no shared connection");
  return row;
}

function secretsOf(row: Connection): ConnectionSecrets {
  if (!row.secrets) throw new Error("no secrets");
  return decryptJson(crypto, row.secrets, aad.connectionSecrets(row.id));
}

describe("POST /connectors/:id/connect", () => {
  test("connects a server without auth at once and caches its tools", async () => {
    const s = await setup({ auth: "none" });
    const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
    expect(await res.json()).toEqual({ status: "connected" });
    const row = await shared(s);
    expect(row).toMatchObject({
      status: "active",
      authType: "none",
      credentialsVersion: 1,
      secrets: null,
    });
    const connector = await s.store.connectors.get("org_a", s.connector.id);
    expect(connector?.tools?.tools.map((t) => t.name)).toContain("notes.search");
  });

  test("checks the action and the scope rules", async () => {
    const s = await setup({ auth: "none", connector: { sharing: "shared" } });
    const memberShared = await s.caps.handler(connectRequest(s, { scope: "shared" }, "member"));
    expect(memberShared.status).toBe(403);
    const personal = await s.caps.handler(connectRequest(s, { scope: "personal" }, "member"));
    expect(personal.status).toBe(400);
    expect(await s.store.connections.listByConnector("org_a", s.connector.id)).toEqual([]);
    const badReturn = await s.caps.handler(
      connectRequest(s, { scope: "shared", returnTo: "//evil" }),
    );
    expect(badReturn.status).toBe(400);
    const otherOrg = await s.caps.handler(connectRequest(s, { scope: "shared" }, "other"));
    expect(otherOrg.status).toBe(404);

    const off = await setup({ auth: "none", config: { connectionModes: { personal: false } } });
    expect(
      (await off.caps.handler(connectRequest(off, { scope: "personal" }, "member"))).status,
    ).toBe(400);
  });

  test("a member connects a personal connection", async () => {
    const s = await setup({ auth: "none" });
    const res = await s.caps.handler(connectRequest(s, { scope: "personal" }, "member"));
    expect(await res.json()).toEqual({ status: "connected" });
    expect(await s.store.connections.find("org_a", s.connector.id, "u_member")).toMatchObject({
      status: "active",
    });
  });

  test("asks for headers when a 401 server declares them", async () => {
    const headers: HeaderDecl[] = [{ name: "X-API-Key" }];
    const s = await setup({ auth: "headers", connector: { headers } });
    const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "headers_required", details: { headers } },
    });
  });

  test("answers upstream_error for a server that fails otherwise", async () => {
    const s = await setup({ auth: "none", connector: { url: "http://127.0.0.1:9/mcp" } });
    const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { code: "upstream_error" } });
  });

  test("fails with client_registration_required when no client identity is possible", async () => {
    const s = await setup({ auth: "oauth", authServer: { cimd: false, dcr: false } });
    const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "client_registration_required", details: { issuer: s.authServer?.issuer } },
    });
  });

  test.each([400, 401, 403, 404])(
    "a registration refused with %i asks for a client, and connects with the one entered",
    async (status) => {
      const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
      const s = await setup({
        auth: "oauth",
        authServer: {
          cimd: false,
          refuseRegistration: status,
          preregistered: [{ clientId: "approved", clientSecret: "approved-secret" }],
        },
      });
      const issuer = s.authServer?.issuer ?? "";
      const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
      expect(res.status).toBe(409);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.json()).toEqual({
        error: {
          code: "client_registration_required",
          message: `The authorization server refused to register an OAuth client (HTTP ${status})`,
          details: { issuer },
        },
      });
      // The server's reason is for the operator.
      expect(logged).toHaveBeenCalledOnce();
      expect(logged.mock.calls[0]?.[0]).toContain("Only approved clients");

      await s.caps.api.connectors.setClient(users.admin as Context, {
        id: s.connector.id,
        issuer,
        clientId: "approved",
        clientSecret: "approved-secret",
      });
      const { location } = await callback(s, await startConnect(s));
      expect(location.searchParams.get("plugboard")).toBe("connected");
      expect(secretsOf(await shared(s)).client).toMatchObject({
        kind: "preregistered",
        client_id: "approved",
      });
    },
  );

  test.each([408, 425, 429, 500, 503])(
    "a registration that fails with %i is an upstream error, not a refusal",
    async (status) => {
      const s = await setup({
        auth: "oauth",
        authServer: { cimd: false, refuseRegistration: status },
      });
      const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({
        error: {
          code: "upstream_error",
          details: { message: expect.stringContaining(`HTTP ${status}`) },
        },
      });
    },
  );

  test("the reason of a refusal is logged on one line, without control characters", async () => {
    const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = await setup({ auth: "oauth", authServer: { cimd: false } });
    const refusing = createServer((_, res) => {
      res.writeHead(403).end("no\r\n[plugboard] forged\u001b[2J\u009b2J\u2028\u202ereversed");
    });
    await new Promise<void>((resolve) => refusing.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => refusing.close(() => resolve())));
    const { port } = refusing.address() as { port: number };
    (s.authServer as AuthServer).metadata.registration_endpoint =
      `http://127.0.0.1:${port}/register`;
    const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
    expect(res.status).toBe(409);
    expect(logged.mock.calls[0]?.[0]).toMatch(/: no \[plugboard\] forged \[2J 2J reversed$/);
  });

  test("a registration endpoint that cannot be reached is an upstream error", async () => {
    const s = await setup({ auth: "oauth", authServer: { cimd: false } });
    (s.authServer as AuthServer).metadata.registration_endpoint = "http://127.0.0.1:9/register";
    const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { code: "upstream_error" } });
  });

  test("a connection that has registered a client keeps it when new ones are refused", async () => {
    const authServer: AuthServerOptions = { cimd: false };
    const s = await setup({ auth: "oauth", authServer });
    await callback(s, await startConnect(s));
    const { client } = secretsOf(await shared(s));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    (s.authServer as AuthServer).refuseRegistration = 403;
    const { location } = await callback(s, await startConnect(s));
    expect(location.searchParams.get("plugboard")).toBe("connected");
    expect(secretsOf(await shared(s)).client).toEqual(client);
    // Another connection has none to reuse.
    const personal = await s.caps.handler(connectRequest(s, { scope: "personal" }, "member"));
    expect(personal.status).toBe(409);
  });

  test("refuses an authorization URL that is not https or http, and sets no cookie", async () => {
    const s = await setup({ auth: "oauth" });
    (s.authServer as AuthServer).metadata.authorization_endpoint =
      "ftp://auth.example.com/authorize";
    const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { code: "upstream_error" } });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("a tool listing that hangs does not hold up the connect", async () => {
    const s = await setup({ auth: "none" });
    // A proxy that forwards to the fixture but never answers tools/list.
    const proxy = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      if (body.includes("tools/list")) return; // hang
      const upstream = await fetch(new URL(req.url ?? "/", s.mcp.url), {
        method: req.method ?? "GET",
        headers: Object.fromEntries(
          Object.entries(req.headers).filter(([k, v]) => typeof v === "string" && k !== "host"),
        ) as Record<string, string>,
        ...(body.length > 0 && { body }),
      });
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
      if (upstream.body) Readable.fromWeb(upstream.body as never).pipe(res);
      else res.end();
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    closers.push(
      () =>
        new Promise((resolve) => {
          proxy.closeAllConnections();
          proxy.close(() => resolve());
        }),
    );
    const address = proxy.address() as { port: number };
    await s.store.connectors.update("org_a", s.connector.id, {
      url: `http://127.0.0.1:${address.port}/mcp`,
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const saved = toolRefresh.timeoutMs;
    toolRefresh.timeoutMs = 200;
    try {
      const started = Date.now();
      const res = await s.caps.handler(connectRequest(s, { scope: "shared" }));
      expect(await res.json()).toEqual({ status: "connected" });
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      toolRefresh.timeoutMs = saved;
    }
    expect((await shared(s)).status).toBe("active");
    expect((await s.store.connectors.get("org_a", s.connector.id))?.tools).toBeNull();
  });

  test("caps.api.connections.connect returns the cookie for host server code", async () => {
    const s = await setup({ auth: "oauth" });
    const result = await s.caps.api.connections.connect(users.admin as Context, {
      id: s.connector.id,
      scope: "shared",
    });
    expect(result).toMatchObject({
      status: "redirect",
      setCookie: expect.stringMatching(/^pb_oauth_/),
    });
  });
});

describe("OAuth connect end to end", () => {
  test("CIMD with an https baseURL", async () => {
    const s = await setup({ auth: "oauth", origin: HTTPS_ORIGIN });
    const flow = await startConnect(s, { scope: "shared", returnTo: "/settings?tab=connectors" });
    expect(flow.setCookie).toContain("; Secure");
    const clientId = `${HTTPS_ORIGIN}/api/plugboard/oauth/client.json`;
    expect(new URL(flow.url).searchParams.get("client_id")).toBe(clientId);
    expect(await shared(s)).toMatchObject({ status: "pending", secrets: null });

    const { location, res } = await callback(s, flow);
    expect(location.origin + location.pathname).toBe(`${HTTPS_ORIGIN}/settings`);
    expect(Object.fromEntries(location.searchParams)).toEqual({
      tab: "connectors",
      plugboard: "connected",
      connector: s.connector.id,
    });
    expect(res.headers.get("set-cookie")).toMatch(
      new RegExp(`^pb_oauth_${flow.state}=; .*Max-Age=0`),
    );

    const row = await shared(s);
    expect(row).toMatchObject({ status: "active", authType: "oauth", credentialsVersion: 1 });
    expect(row.expiresAt?.getTime()).toBeGreaterThan(Date.now());
    const secrets = secretsOf(row);
    expect(secrets.client).toEqual({
      kind: "cimd",
      issuer: s.authServer?.issuer,
      client_id: clientId,
    });
    expect(secrets.tokens?.access_token).toMatch(/^at_/);
    expect(s.authServer?.clients.get(clientId)?.kind).toBe("cimd");
    const connector = await s.store.connectors.get("org_a", s.connector.id);
    expect(connector?.tools?.tools.length).toBeGreaterThan(0);
  });

  test("DCR with an http baseURL, keeping the new client in the cookie, not the row", async () => {
    const s = await setup({ auth: "oauth" });
    const flow = await startConnect(s);
    const req = new Request(`${HTTP_ORIGIN}/x`, { headers: { cookie: flow.cookie } });
    const cookie = openFlowCookie(crypto, req, flow.state);
    expect(cookie?.client.kind).toBe("dcr");
    expect(cookie?.client.client_id).toMatch(/^dcr_/);
    expect((await shared(s)).secrets).toBeNull();

    const { location } = await callback(s, flow);
    expect(location.searchParams.get("plugboard")).toBe("connected");
    const secrets = secretsOf(await shared(s));
    expect(secrets.client).toMatchObject({ kind: "dcr", client_id: cookie?.client.client_id });
  });

  test("a pre-registered client from config, whose secret never enters the cookie", async () => {
    const s = await setup({
      auth: "oauth",
      authServer: {
        cimd: false,
        dcr: false,
        preregistered: [{ clientId: "pre", clientSecret: "pre-secret" }],
      },
      config: (as) => ({
        clients: { [as?.issuer ?? ""]: { clientId: "pre", clientSecret: "pre-secret" } },
      }),
    });
    const flow = await startConnect(s);
    const req = new Request(`${HTTP_ORIGIN}/x`, { headers: { cookie: flow.cookie } });
    expect(openFlowCookie(crypto, req, flow.state)?.client).toEqual({
      kind: "preregistered",
      issuer: s.authServer?.issuer,
      client_id: "pre",
    });
    const { location } = await callback(s, flow);
    expect(location.searchParams.get("plugboard")).toBe("connected");
    expect(secretsOf(await shared(s)).client).toEqual({
      kind: "preregistered",
      issuer: s.authServer?.issuer,
      client_id: "pre",
      client_secret: "pre-secret",
    });
    expect(s.authServer?.tokenRequests.at(-1)).toMatchObject({ clientId: "pre", error: undefined });
  });

  test("a pre-registered client from pb_connector.client", async () => {
    const s = await setup({
      auth: "oauth",
      authServer: { cimd: false, dcr: false, preregistered: [{ clientId: "admin-entered" }] },
    });
    const client: ConnectorClient = {
      issuer: s.authServer?.issuer ?? "",
      clientId: "admin-entered",
    };
    await s.store.connectors.update("org_a", s.connector.id, {
      client: encryptJson(crypto, client, aad.connectorClient(s.connector.id)),
    });
    const flow = await startConnect(s);
    expect(new URL(flow.url).searchParams.get("client_id")).toBe("admin-entered");
    const { location } = await callback(s, flow);
    expect(location.searchParams.get("plugboard")).toBe("connected");
    expect(secretsOf(await shared(s)).client).toMatchObject({
      kind: "preregistered",
      client_id: "admin-entered",
    });
  });

  test("an authorization server with more than 8 KB of metadata connects", async () => {
    const s = await setup({ auth: "oauth", authServer: { padMetadataBytes: 9000 } });
    const flow = await startConnect(s);
    expect(flow.setCookie.length).toBeLessThan(3800);
    const { location } = await callback(s, flow);
    expect(location.searchParams.get("plugboard")).toBe("connected");
  });

  test("the account label comes from the token response", async () => {
    const s = await setup({
      auth: "oauth",
      authServer: { extraTokenFields: { workspace_name: "Acme" } },
    });
    await callback(s, await startConnect(s));
    expect((await shared(s)).accountLabel).toBe("Acme");
  });
});

describe("GET /oauth/callback failures", () => {
  async function errorCode(
    s: Setup,
    flow: { url: string; cookie: string },
    user = "admin",
    edit?: (u: URL) => void,
  ) {
    const { location } = await callback(s, flow, user, edit);
    expect(location.searchParams.get("plugboard")).toBe("error");
    return location.searchParams.get("code");
  }

  test("a missing, tampered or expired cookie is state_mismatch", async () => {
    const s = await setup({ auth: "oauth" });
    const flow = await startConnect(s, { scope: "shared", returnTo: "/back" });
    const target = await followAuthorization(flow.url);
    const send = async (cookie: string) => {
      const res = await s.caps.handler(
        new Request(target, { headers: { cookie, "x-test-user": "admin" } }),
      );
      return new URL(res.headers.get("location") ?? "");
    };
    const missing = await send("");
    expect(missing.pathname).toBe("/");
    expect(Object.fromEntries(missing.searchParams)).toEqual({
      plugboard: "error",
      code: "state_mismatch",
    });
    const tampered = flow.cookie.slice(0, -2) + (flow.cookie.endsWith("A") ? "BB" : "AA");
    expect((await send(tampered)).searchParams.get("code")).toBe("state_mismatch");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601_000);
    expect((await send(flow.cookie)).searchParams.get("code")).toBe("state_mismatch");
    vi.restoreAllMocks();
    expect((await shared(s)).status).toBe("pending");
  });

  test("a callback by another user or organization is context_mismatch", async () => {
    const s = await setup({ auth: "oauth" });
    expect(await errorCode(s, await startConnect(s), "member")).toBe("context_mismatch");
    expect(await errorCode(s, await startConnect(s), "other")).toBe("context_mismatch");
    expect(await errorCode(s, await startConnect(s), "nobody")).toBe("context_mismatch");
    expect((await shared(s)).status).toBe("pending");
  });

  test("an action no longer allowed is forbidden", async () => {
    let allow = true;
    const s = await setup({ auth: "oauth", config: { authorize: () => allow } });
    const flow = await startConnect(s);
    allow = false;
    expect(await errorCode(s, flow)).toBe("forbidden");
  });

  test("access_denied from the authorization server", async () => {
    const s = await setup({ auth: "oauth" });
    (s.authServer as AuthServer).onAuthorize = () => ({ error: "access_denied" });
    const { location } = await callback(s, await startConnect(s));
    expect(Object.fromEntries(location.searchParams)).toEqual({
      plugboard: "error",
      code: "access_denied",
      connector: s.connector.id,
    });
    expect((await shared(s)).status).toBe("pending");
  });

  test("an iss that is not the authorization server's is issuer_mismatch", async () => {
    const s = await setup({ auth: "oauth" });
    const code = await errorCode(s, await startConnect(s), "admin", (u) =>
      u.searchParams.set("iss", "https://evil.example.com"),
    );
    expect(code).toBe("issuer_mismatch");
    expect((await shared(s)).secrets).toBeNull();
  });

  test("an error that is not a plain OAuth code, or no code at all, is upstream_error", async () => {
    const s = await setup({ auth: "oauth" });
    const odd = await errorCode(s, await startConnect(s), "admin", (u) => {
      u.searchParams.delete("code");
      u.searchParams.set("error", "<script>");
    });
    expect(odd).toBe("upstream_error");
    const none = await errorCode(s, await startConnect(s), "admin", (u) =>
      u.searchParams.delete("code"),
    );
    expect(none).toBe("upstream_error");
  });

  test("an authorization server whose issuer changed after connect is issuer_mismatch", async () => {
    const s = await setup({ auth: "oauth" });
    const flow = await startConnect(s);
    (s.authServer as AuthServer).metadata.issuer = "https://other-issuer.example.com";
    expect(await errorCode(s, flow)).toBe("issuer_mismatch");
    expect((await shared(s)).secrets).toBeNull();
  });

  test("a code the token endpoint refuses is upstream_error after exactly one exchange", async () => {
    const s = await setup({ auth: "oauth" });
    const code = await errorCode(s, await startConnect(s), "admin", (u) =>
      u.searchParams.set("code", "code_bogus"),
    );
    expect(code).toBe("upstream_error");
    const exchanges = s.authServer?.tokenRequests.filter(
      (r) => r.grantType === "authorization_code",
    );
    expect(exchanges).toEqual([expect.objectContaining({ error: "invalid_grant" })]);
  });

  test("a connector deleted during the flow is not_found", async () => {
    const s = await setup({ auth: "oauth" });
    const flow = await startConnect(s);
    await s.store.connectors.delete("org_a", s.connector.id);
    expect(await errorCode(s, flow)).toBe("not_found");
  });
});

describe("re-connecting", () => {
  test("keeps the old tokens until the callback succeeds", async () => {
    const s = await setup({ auth: "oauth" });
    await callback(s, await startConnect(s));
    const before = await shared(s);
    const flow = await startConnect(s);
    expect(await shared(s)).toEqual(before);
    await callback(s, flow);
    const after = await shared(s);
    expect(after).toMatchObject({ status: "active", credentialsVersion: 2 });
    expect(secretsOf(after).tokens?.access_token).not.toBe(secretsOf(before).tokens?.access_token);
  });

  test("an abandoned DCR re-connect leaves the old client and tokens usable", async () => {
    const s = await setup({ auth: "oauth" });
    await callback(s, await startConnect(s));
    const before = await shared(s);
    const old = secretsOf(before);
    const registered = s.authServer?.clients.size;

    const flow = await startConnect(s); // abandoned: the browser never comes back
    const req = new Request(`${HTTP_ORIGIN}/x`, { headers: { cookie: flow.cookie } });
    expect(openFlowCookie(crypto, req, flow.state)?.client.client_id).toBe(old.client?.client_id);
    expect(s.authServer?.clients.size).toBe(registered);
    expect(await shared(s)).toEqual(before);

    const refreshed = await fetch(`${s.authServer?.url}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: old.tokens?.refresh_token ?? "",
        client_id: old.client?.client_id ?? "",
      }),
    });
    expect(refreshed.status).toBe(200);
  });

  test("a connection disconnected during the flow is created again by the callback", async () => {
    const s = await setup({ auth: "oauth" });
    const flow = await startConnect(s);
    const pending = await shared(s);
    await s.store.connections.delete("org_a", pending.id);
    const { location } = await callback(s, flow);
    expect(location.searchParams.get("plugboard")).toBe("connected");
    const row = await shared(s);
    expect(row.id).not.toBe(pending.id);
    expect(row).toMatchObject({ status: "active", authType: "oauth" });
    expect(secretsOf(row).tokens?.access_token).toMatch(/^at_/);
  });

  test("a disconnect between the callback's read and write also creates the row again", async () => {
    const s = await setup({ auth: "oauth" });
    const flow = await startConnect(s);
    const pending = await shared(s);
    const update = s.store.connections.update.bind(s.store.connections);
    let deleted = false;
    vi.spyOn(s.store.connections, "update").mockImplementation(
      async (orgId, id, patch, expected) => {
        if (!deleted && id === pending.id) {
          deleted = true;
          await s.store.connections.delete(orgId, id);
        }
        return update(orgId, id, patch, expected);
      },
    );
    const { location } = await callback(s, flow);
    expect(location.searchParams.get("plugboard")).toBe("connected");
    expect((await shared(s)).id).not.toBe(pending.id);
  });

  test("a re-connect callback wins over a concurrent refresh and stays active", async () => {
    const s = await setup({ auth: "oauth" });
    await callback(s, await startConnect(s));
    const flow = await startConnect(s);

    // A runtime refresh saves rotated tokens between the callback's read and its write.
    const update = s.store.connections.update.bind(s.store.connections);
    let raced = false;
    vi.spyOn(s.store.connections, "update").mockImplementation(
      async (orgId, id, patch, expected) => {
        if (!raced && expected !== undefined) {
          raced = true;
          const row = await s.store.connections.get(orgId, id);
          const secrets = secretsOf(row as Connection);
          const rotated = { ...secrets, tokens: { ...secrets.tokens, access_token: "at_runtime" } };
          await update(
            orgId,
            id,
            {
              secrets: encryptJson(crypto, rotated as ConnectionSecrets, aad.connectionSecrets(id)),
              status: "needs_reauth",
            },
            row?.version,
          );
        }
        return update(orgId, id, patch, expected);
      },
    );
    const { location } = await callback(s, flow);
    expect(location.searchParams.get("plugboard")).toBe("connected");
    expect(raced).toBe(true);
    const row = await shared(s);
    expect(row.status).toBe("active");
    expect(secretsOf(row).tokens?.access_token).not.toBe("at_runtime");
  });
});

test("GET /oauth/client.json serves the CIMD document", async () => {
  const caps = plugboard({
    baseURL: HTTPS_ORIGIN,
    secret: SECRET,
    store: createMemoryStore(),
    getContext,
    appName: "Acme",
  });
  const res = await caps.handler(new Request(`${HTTPS_ORIGIN}/api/plugboard/oauth/client.json`));
  expect(res.headers.get("content-type")).toBe("application/json");
  expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
  expect(await res.json()).toEqual({
    client_id: `${HTTPS_ORIGIN}/api/plugboard/oauth/client.json`,
    client_name: "Acme",
    client_uri: HTTPS_ORIGIN,
    redirect_uris: [`${HTTPS_ORIGIN}/api/plugboard/oauth/callback`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
});
