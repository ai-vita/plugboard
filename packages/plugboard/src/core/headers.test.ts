// Tests for API-key header authentication at connect (#15, auth.md §2).

import { startMcpServer } from "@ai-vita/plugboard-fixtures";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Caps } from "./config.ts";
import { createCrypto } from "./crypto.ts";
import { aad, decryptJson, encryptJson } from "./encrypted.ts";
import { PlugboardError } from "./errors.ts";
import { renderHeaders, templateVariables } from "./headers.ts";
import { createMemoryStore } from "./memory-store.ts";
import { plugboard } from "./plugboard.ts";
import type { Store } from "./store.ts";
import { connectorRow } from "./testing/store-contract.ts";
import type { ConnectionSecrets, Connector, Context, HeaderDecl } from "./types.ts";

const SECRET = "s".repeat(32);
const crypto = createCrypto([SECRET]);
const ORIGIN = "http://localhost:3000";

const users: Record<string, Context> = {
  admin: { userId: "u_admin", orgId: "org_a", role: "admin" },
  member: { userId: "u_member", orgId: "org_a", role: "member" },
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (closers.length > 0) await closers.pop()?.();
});

function caught(fn: () => unknown): PlugboardError {
  try {
    fn();
  } catch (error) {
    if (error instanceof PlugboardError) return error;
    throw error;
  }
  throw new Error("expected a PlugboardError");
}

describe("renderHeaders", () => {
  test("no headerValues at all is headers_required, with the declarations", () => {
    const decls: HeaderDecl[] = [{ name: "X-API-Key", description: "Your key" }];
    const error = caught(() => renderHeaders(decls, undefined));
    expect(error.code).toBe("headers_required");
    expect(error.details).toEqual({ headers: decls });
  });

  test("a header without a template takes the whole value under its name, trimmed", () => {
    expect(renderHeaders([{ name: "X-API-Key" }], { "X-API-Key": "  k1  " })).toEqual({
      "X-API-Key": "k1",
    });
  });

  test("a template substitutes variables by name", () => {
    const decls: HeaderDecl[] = [
      { name: "Authorization", value: "Bearer {api_key}", variables: { api_key: {} } },
    ];
    expect(renderHeaders(decls, { api_key: "abc" })).toEqual({ Authorization: "Bearer abc" });
  });

  test("substitution is one pass: a value that looks like a variable stays as it is", () => {
    const decls: HeaderDecl[] = [{ name: "X-Pair", value: "{a}:{b}" }];
    expect(renderHeaders(decls, { a: "{b}", b: "two" })).toEqual({ "X-Pair": "{b}:two" });
  });

  test("a missing or blank required header or variable is headers_required", () => {
    expect(caught(() => renderHeaders([{ name: "X-API-Key" }], {})).code).toBe("headers_required");
    expect(caught(() => renderHeaders([{ name: "X-API-Key" }], { "X-API-Key": "  " })).code).toBe(
      "headers_required",
    );
    const templated: HeaderDecl[] = [{ name: "Authorization", value: "Bearer {api_key}" }];
    expect(caught(() => renderHeaders(templated, { other: "x" })).code).toBe("headers_required");
  });

  test("defaults and optional variables fill a template", () => {
    const decls: HeaderDecl[] = [
      {
        name: "X-Site",
        value: "{region}.{site}{suffix}",
        variables: { region: { default: "us" }, site: {}, suffix: { isRequired: false } },
      },
    ];
    expect(renderHeaders(decls, { site: "acme" })).toEqual({ "X-Site": "us.acme" });
    expect(renderHeaders(decls, { site: "acme", region: "eu" })).toEqual({ "X-Site": "eu.acme" });
  });

  test("an optional header is left out when none of its values is given", () => {
    const decls: HeaderDecl[] = [
      { name: "X-API-Key" },
      { name: "X-Org", isRequired: false },
      { name: "X-Team", isRequired: false, value: "team {team}" },
    ];
    expect(renderHeaders(decls, { "X-API-Key": "k" })).toEqual({ "X-API-Key": "k" });
    expect(renderHeaders(decls, { "X-API-Key": "k", "X-Org": "o", team: "t" })).toEqual({
      "X-API-Key": "k",
      "X-Org": "o",
      "X-Team": "team t",
    });
  });

  test("a value with CR, LF or NUL fails validation without echoing it", () => {
    for (const bad of ["a\r\nX-Evil: 1", "a\nb", "a\0b"]) {
      const error = caught(() => renderHeaders([{ name: "X-API-Key" }], { "X-API-Key": bad }));
      expect(error.code).toBe("validation");
      expect(error.details).toEqual({
        issues: [{ path: ["body", "headerValues", "X-API-Key"], message: expect.any(String) }],
      });
      expect(JSON.stringify(error.toJSON())).not.toContain(bad);
    }
  });

  test("a value the HTTP stack cannot send fails validation", () => {
    for (const bad of ["key\u200b", "a\x01b", "kéy"]) {
      const error = caught(() => renderHeaders([{ name: "X-API-Key" }], { "X-API-Key": bad }));
      expect(error.code).toBe("validation");
      expect(error.details).toEqual({
        issues: [{ path: ["body", "headerValues", "X-API-Key"], message: expect.any(String) }],
      });
    }
    expect(renderHeaders([{ name: "X-API-Key" }], { "X-API-Key": "a\tb c~" })).toEqual({
      "X-API-Key": "a\tb c~",
    });
  });

  test("a header named __proto__ is kept like any other", () => {
    const values = JSON.parse('{"__proto__": "v"}') as Record<string, string>;
    expect(Object.entries(renderHeaders([{ name: "__proto__" }], values))).toEqual([
      ["__proto__", "v"],
    ]);
  });

  test("a template or default with a line break fails validation", () => {
    const decls: HeaderDecl[] = [
      { name: "X-A", value: "{v}", variables: { v: { default: "a\nb" } } },
    ];
    const error = caught(() => renderHeaders(decls, {}));
    expect(error.code).toBe("validation");
    expect(error.details).toEqual({
      issues: [{ path: ["connector", "headers", 0, "value"], message: expect.any(String) }],
    });
  });

  test("an invalid, reserved or repeated header name fails validation", () => {
    for (const decls of [
      [{ name: "Bad Name" }],
      [{ name: "Host" }],
      [{ name: "mcp-session-id" }],
      [{ name: "Proxy-Authorization" }],
      // Kept by the checked fetch on a cross-origin redirect, so a key there would leave the origin.
      [{ name: "User-Agent" }],
      [{ name: "Accept-Language" }],
      [{ name: "Content-Language" }],
      [{ name: "X-Key" }, { name: "x-key" }],
    ]) {
      expect(caught(() => renderHeaders(decls, { "X-Key": "k" })).code).toBe("validation");
    }
  });

  test("templateVariables lists each variable once", () => {
    expect(templateVariables("{a} {b} {a} {not a var} {}")).toEqual(["a", "b"]);
  });
});

async function setup(
  options: { decls?: HeaderDecl[]; headerName?: string; expectedHeader?: string } = {},
) {
  const store: Store = createMemoryStore();
  const mcp = await startMcpServer({
    auth: "headers",
    ...(options.headerName && { headerName: options.headerName }),
    ...(options.expectedHeader && { expectedHeader: options.expectedHeader }),
  });
  closers.push(() => mcp.close());
  const caps: Caps = plugboard({
    baseURL: ORIGIN,
    secret: SECRET,
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    dangerouslyAllowPrivateNetwork: true,
  });
  const connector = await store.connectors.create(
    connectorRow({
      url: mcp.mcpUrl,
      slug: "keyed",
      headers: options.decls ?? [{ name: "X-API-Key", description: "API key" }],
    }),
  );
  return { caps, store, mcp, connector };
}

function connect(
  s: { caps: Caps; connector: Connector },
  body: Record<string, unknown>,
  user = "admin",
): Promise<Response> {
  return s.caps.handler(
    new Request(`${ORIGIN}/api/plugboard/connectors/${s.connector.id}/connect`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-test-user": user },
      body: JSON.stringify(body),
    }),
  );
}

describe("connect with API-key headers", () => {
  test("missing headers answer headers_required and leave the connection pending", async () => {
    const s = await setup();
    const res = await connect(s, { scope: "shared" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        code: "headers_required",
        message: expect.any(String),
        details: { headers: [{ name: "X-API-Key", description: "API key" }] },
      },
    });
    const row = await s.store.connections.find("org_a", s.connector.id, null);
    expect(row).toMatchObject({ status: "pending", secrets: null, credentialsVersion: 0 });
  });

  test("a wrong key is invalid_credentials and saves nothing", async () => {
    const s = await setup();
    const res = await connect(s, { scope: "shared", headerValues: { "X-API-Key": "wrong" } });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ error: { code: "invalid_credentials" } });
    expect(JSON.stringify(body)).not.toContain("wrong");
    const row = await s.store.connections.find("org_a", s.connector.id, null);
    expect(row).toMatchObject({ status: "pending", secrets: null, authType: null });
    expect(row?.credentialsVersion).toBe(0);
  });

  test("the correct key connects, saves the rendered headers encrypted and lists tools", async () => {
    const s = await setup();
    const res = await connect(s, {
      scope: "shared",
      headerValues: { "X-API-Key": " test-api-key " },
    });
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toEqual({ status: "connected" });
    expect(JSON.stringify(body)).not.toContain("test-api-key");

    const row = await s.store.connections.find("org_a", s.connector.id, null);
    expect(row).toMatchObject({
      status: "active",
      authType: "headers",
      expiresAt: null,
      credentialsVersion: 1,
    });
    expect(row?.secrets).not.toContain("test-api-key");
    const secrets = decryptJson<ConnectionSecrets>(
      crypto,
      row?.secrets as NonNullable<typeof row>["secrets"] & string,
      aad.connectionSecrets(row?.id as string),
    );
    expect(secrets).toEqual({ headers: { "X-API-Key": "test-api-key" } });

    const connector = await s.store.connectors.get("org_a", s.connector.id);
    expect(connector?.tools?.tools.map((t) => t.name)).toContain("echo");
  });

  test("a template renders the header the server checks", async () => {
    const s = await setup({
      decls: [{ name: "Authorization", value: "Bearer {api_key}", variables: { api_key: {} } }],
      headerName: "Authorization",
      expectedHeader: "Bearer sk-123",
    });
    const res = await connect(s, { scope: "shared", headerValues: { api_key: "sk-123" } });
    expect(await res.json()).toEqual({ status: "connected" });
  });

  test("a member connects a personal connection with their own key", async () => {
    const s = await setup();
    const res = await connect(
      s,
      { scope: "personal", headerValues: { "X-API-Key": "test-api-key" } },
      "member",
    );
    expect(await res.json()).toEqual({ status: "connected" });
    expect(await s.store.connections.find("org_a", s.connector.id, "u_member")).toMatchObject({
      status: "active",
      authType: "headers",
    });
    expect(await s.store.connections.find("org_a", s.connector.id, null)).toBeNull();
  });

  test("new headers replace the old credentials and increment credentials_version again", async () => {
    const s = await setup();
    await connect(s, { scope: "shared", headerValues: { "X-API-Key": "test-api-key" } });
    const before = await s.store.connections.find("org_a", s.connector.id, null);
    await s.store.connections.update(
      "org_a",
      before?.id as string,
      { accountLabel: "Work key" },
      before?.version as number,
    );
    const res = await connect(s, {
      scope: "shared",
      headerValues: { "X-API-Key": "test-api-key" },
    });
    expect(await res.json()).toEqual({ status: "connected" });
    const after = await s.store.connections.find("org_a", s.connector.id, null);
    expect(after).toMatchObject({ credentialsVersion: 2, accountLabel: "Work key" });
  });

  test("a switch from OAuth drops the old tokens and account label", async () => {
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
    await s.store.connections.update(
      "org_a",
      pending.id,
      {
        status: "active",
        authType: "oauth",
        accountLabel: "me@example.com",
        expiresAt: new Date(Date.now() + 3600_000),
        secrets: encryptJson<ConnectionSecrets>(
          crypto,
          { tokens: { access_token: "old", token_type: "Bearer" } },
          aad.connectionSecrets(pending.id),
        ),
      },
      pending.version,
    );
    const res = await connect(s, {
      scope: "shared",
      headerValues: { "X-API-Key": "test-api-key" },
    });
    expect(await res.json()).toEqual({ status: "connected" });
    const row = await s.store.connections.find("org_a", s.connector.id, null);
    expect(row).toMatchObject({ authType: "headers", accountLabel: null, expiresAt: null });
    expect(
      decryptJson<ConnectionSecrets>(
        crypto,
        row?.secrets as NonNullable<typeof row>["secrets"] & string,
        aad.connectionSecrets(pending.id),
      ),
    ).toEqual({ headers: { "X-API-Key": "test-api-key" } });
  });

  test("CR or LF in a value fails validation", async () => {
    const s = await setup();
    const res = await connect(s, {
      scope: "shared",
      headerValues: { "X-API-Key": "test-api-key\r\nX-Injected: 1" },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: {
        code: "validation",
        details: { issues: [{ path: ["body", "headerValues", "X-API-Key"] }] },
      },
    });
  });

  test("caps.api connects with headers too", async () => {
    const s = await setup();
    await expect(
      s.caps.api.connections.connect(users.admin as Context, {
        id: s.connector.id,
        scope: "shared",
        headerValues: { "X-API-Key": "test-api-key" },
      }),
    ).resolves.toEqual({ status: "connected" });
  });

  test("a 403 with the headers is invalid_credentials too", async () => {
    const s = await setup();
    const stub = await startStubServer("X-API-Key", () => ({ status: 403, body: "forbidden" }));
    closers.push(stub.close);
    await s.store.connectors.update("org_a", s.connector.id, { url: stub.url });
    const res = await connect(s, { scope: "shared", headerValues: { "X-API-Key": "k" } });
    expect(await res.json()).toMatchObject({ error: { code: "invalid_credentials" } });
    expect(await s.store.connections.find("org_a", s.connector.id, null)).toMatchObject({
      status: "pending",
      secrets: null,
    });
  });

  test("an upstream error message never carries a header value", async () => {
    const s = await setup();
    const stub = await startStubServer("X-API-Key", (key) => ({
      status: 500,
      body: `bad key ${key}`,
    }));
    closers.push(stub.close);
    await s.store.connectors.update("org_a", s.connector.id, { url: stub.url });
    const res = await connect(s, {
      scope: "shared",
      headerValues: { "X-API-Key": "sekrit-value" },
    });
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(502);
    expect(body).toMatchObject({ error: { code: "upstream_error" } });
    expect(JSON.stringify(body)).not.toContain("sekrit-value");
    expect(JSON.stringify(body)).toContain("[redacted]");
  });

  test("a template's variable is redacted even when the server echoes only the variable", async () => {
    const s = await setup({
      decls: [{ name: "Authorization", value: "Bearer {api_key}", variables: { api_key: {} } }],
    });
    const stub = await startStubServer("Authorization", (value) => ({
      status: 500,
      body: `bad token ${value.replace(/^Bearer /, "")}`,
    }));
    closers.push(stub.close);
    await s.store.connectors.update("org_a", s.connector.id, { url: stub.url });
    const res = await connect(s, { scope: "shared", headerValues: { api_key: "sk-SECRETVALUE" } });
    const body = JSON.stringify(await res.json());
    expect(body).toContain("upstream_error");
    expect(body).not.toContain("SECRETVALUE");
  });

  test("a key across the length cut of an upstream message does not leak in part", async () => {
    const s = await setup();
    const key = "sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const stub = await startStubServer("X-API-Key", (value) => ({
      status: 500,
      body: `${"x".repeat(260)} ${value}`,
    }));
    closers.push(stub.close);
    await s.store.connectors.update("org_a", s.connector.id, { url: stub.url });
    const res = await connect(s, { scope: "shared", headerValues: { "X-API-Key": key } });
    const body = JSON.stringify(await res.json());
    expect(body).toContain("upstream_error");
    expect(body).not.toContain("sk-ABC");
  });
});

/**
 * A server that answers 401 to a request without `header`, and otherwise `respond(value)`, so a
 * test can choose the status and echo the key back.
 */
async function startStubServer(
  header: string,
  respond: (value: string) => { status: number; body: string },
): Promise<{ url: string; close: () => Promise<void> }> {
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    const value = req.headers[header.toLowerCase()];
    if (typeof value !== "string") {
      res.writeHead(401, { "content-type": "application/json" }).end("{}");
      return;
    }
    const { status, body } = respond(value);
    res.writeHead(status, { "content-type": "text/plain" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
