import { describe, expect, test, vi } from "vitest";
import type { PlugboardConfig } from "../config.ts";
import { createCrypto } from "../crypto.ts";
import { aad, encryptJson } from "../encrypted.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import type { Store } from "../store.ts";
import { connectionRow, connectorRow } from "../testing/store-contract.ts";
import type { Connection, ConnectionSecrets, Connector, Context, NewConnector } from "../types.ts";

const ORIGIN = "http://localhost:3000";
const ORG = "org_a";
const SECRET = "s".repeat(32);
const crypto = createCrypto([SECRET]);
const admin: Context = { userId: "u_admin", orgId: ORG, role: "admin" };
const alice: Context = { userId: "u_alice", orgId: ORG, role: "member" };
const users: Record<string, Context> = {
  admin,
  alice,
  bob: { userId: "u_bob", orgId: ORG, role: "member" },
  adminB: { userId: "u_admin_b", orgId: "org_b", role: "admin" },
};

function setup(overrides: Partial<PlugboardConfig> = {}) {
  const store = createMemoryStore();
  const caps = plugboard({
    baseURL: ORIGIN,
    secret: SECRET,
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    connectUrl: (c) => `/connect/${c.slug}`,
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
  const connector = (row: Partial<NewConnector> = {}) =>
    store.connectors.create(connectorRow({ orgId: ORG, ...row }));
  const call = (user: string, method: string, path: string, body?: unknown) =>
    caps.handler(
      new Request(`${ORIGIN}/api/plugboard${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          "x-test-user": user,
          ...(body !== undefined && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );
  return { store, caps, connector, call };
}

/** An active connection: with an API key, or without credentials. */
async function connection(
  store: Store,
  connector: Connector,
  ownerUserId: string | null,
  key?: string,
): Promise<Connection> {
  const row = await store.connections.upsertPending(
    connectionRow(connector.id, { orgId: ORG, ownerUserId }),
  );
  const secrets: ConnectionSecrets = { headers: { "X-API-Key": key ?? "" } };
  const updated = await store.connections.update(ORG, row.id, {
    status: "active",
    authType: key === undefined ? "none" : "headers",
    ...(key !== undefined && {
      secrets: encryptJson(crypto, secrets, aad.connectionSecrets(row.id)),
    }),
  });
  if (!updated) throw new Error("no row");
  return updated;
}

async function errorOf(res: Response) {
  const body = (await res.json()) as {
    error: { code: string; message: string; details?: Record<string, unknown> };
  };
  return { status: res.status, ...body.error };
}

describe("DELETE /connectors/:id/connection", () => {
  async function connected() {
    const s = setup();
    const c = await s.connector();
    const shared = await connection(s.store, c, null, "team-key");
    const ofAlice = await connection(s.store, c, "u_alice", "alice-key");
    const ofBob = await connection(s.store, c, "u_bob", "bob-key");
    const path = (scope: string) => `/connectors/${c.id}/connection?scope=${scope}`;
    const left = async () =>
      (await s.store.connections.listByConnector(ORG, c.id)).map((row) => row.id).sort();
    return { ...s, c, shared, ofAlice, ofBob, path, left };
  }

  test("a member cannot disconnect the shared connection", async () => {
    const { call, path, left, shared, ofAlice, ofBob } = await connected();
    expect(await errorOf(await call("alice", "DELETE", path("shared")))).toMatchObject({
      status: 403,
      code: "forbidden",
      details: { action: "connection.shared.manage" },
    });
    expect(await left()).toEqual([shared.id, ofAlice.id, ofBob.id].sort());
    // Forbidden for an unknown connector too, so ids are not probed.
    const unknown = await call("alice", "DELETE", "/connectors/con_x/connection?scope=shared");
    expect(unknown.status).toBe(403);
  });

  test("the personal scope is always the caller's own, for an admin too", async () => {
    const { call, path, left, shared, ofAlice, ofBob } = await connected();
    // The admin has no personal connection; nobody else's is touched or revealed.
    expect((await call("admin", "DELETE", path("personal"))).status).toBe(404);
    expect(await left()).toEqual([shared.id, ofAlice.id, ofBob.id].sort());

    const res = await call("alice", "DELETE", path("personal"));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(await left()).toEqual([shared.id, ofBob.id].sort());
    expect((await call("alice", "DELETE", path("personal"))).status).toBe(404);
  });

  test("an admin disconnects the shared connection, and runs stop using it", async () => {
    const { caps, call, path, left, ofAlice, ofBob } = await connected();
    expect((await caps.runtime({ orgId: ORG })).connections).toHaveLength(1);
    expect((await call("admin", "DELETE", path("shared"))).status).toBe(204);
    expect(await left()).toEqual([ofAlice.id, ofBob.id].sort());
    expect((await caps.runtime({ orgId: ORG })).connections).toEqual([]);
  });

  test("a connection of a scope that is no longer allowed can still be removed", async () => {
    const { store, c, call, path, left, shared, ofBob } = await connected();
    await store.connectors.update(ORG, c.id, { sharing: "shared" });
    expect((await call("alice", "DELETE", path("personal"))).status).toBe(204);
    expect(await left()).toEqual([shared.id, ofBob.id].sort());
  });

  test("another organization, an unknown connector and a missing scope", async () => {
    const { call, path, left } = await connected();
    expect((await call("adminB", "DELETE", path("shared"))).status).toBe(404);
    const unknown = await call("admin", "DELETE", "/connectors/con_x/connection?scope=shared");
    expect(unknown.status).toBe(404);
    const noScope = await call("admin", "DELETE", path("").split("?")[0] as string);
    expect(await errorOf(noScope)).toMatchObject({ status: 400, code: "validation" });
    expect((await call("nobody", "DELETE", path("shared"))).status).toBe(401);
    expect(await left()).toHaveLength(3);
  });

  test("a host's authorize decides, but never gives away another member's connection", async () => {
    const authorize = vi.fn(async () => true);
    const { store, caps, connector } = setup({ authorize });
    const c = await connector();
    const shared = await connection(store, c, null);
    const ofBob = await connection(store, c, "u_bob");
    await caps.api.connections.delete(alice, { id: c.id, scope: "shared" });
    expect(authorize).toHaveBeenLastCalledWith(alice, "connection.shared.manage", {
      type: "connection",
      connectorId: c.id,
      scope: "shared",
      ownerUserId: null,
    });
    expect(await store.connections.get(ORG, shared.id)).toBeNull();
    await expect(
      caps.api.connections.delete(alice, { id: c.id, scope: "personal" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await store.connections.get(ORG, ofBob.id)).not.toBeNull();
  });
});

describe("PATCH /connectors/:id/connection", () => {
  test("renames the connection and changes nothing else", async () => {
    const { store, connector, call } = setup();
    const c = await connector();
    const before = await connection(store, c, "u_alice", "alice-key");
    const path = `/connectors/${c.id}/connection`;
    const res = await call("alice", "PATCH", path, { scope: "personal", accountLabel: " Work " });
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view).toMatchObject({
      id: before.id,
      scope: "personal",
      status: "active",
      authType: "headers",
      accountLabel: "Work",
    });
    expect(JSON.stringify(view)).not.toContain("secrets");
    const after = await store.connections.get(ORG, before.id);
    expect(after).toEqual({
      ...before,
      accountLabel: "Work",
      version: before.version + 1,
      updatedAt: after?.updatedAt,
    });

    // Blank or null clears it.
    for (const accountLabel of ["  ", null]) {
      await store.connections.update(ORG, before.id, { accountLabel: "Work" });
      const cleared = await call("alice", "PATCH", path, { scope: "personal", accountLabel });
      expect(await cleared.json()).toMatchObject({ accountLabel: null });
    }
  });

  test("only an admin renames the shared connection, and nobody another member's", async () => {
    const { store, connector, call } = setup();
    const c = await connector();
    const shared = await connection(store, c, null);
    const ofBob = await connection(store, c, "u_bob");
    const path = `/connectors/${c.id}/connection`;
    const rename = (user: string, scope: string) =>
      call(user, "PATCH", path, { scope, accountLabel: "Mine" });
    expect((await rename("alice", "shared")).status).toBe(403);
    expect((await rename("alice", "personal")).status).toBe(404);
    expect((await rename("admin", "personal")).status).toBe(404);
    expect((await rename("adminB", "shared")).status).toBe(404);
    expect((await store.connections.get(ORG, shared.id))?.accountLabel).toBeNull();
    expect((await rename("admin", "shared")).status).toBe(200);
    expect((await store.connections.get(ORG, shared.id))?.accountLabel).toBe("Mine");
    expect((await store.connections.get(ORG, ofBob.id))?.accountLabel).toBeNull();
  });

  test.each([
    ["256 characters", "x".repeat(256)],
    ["NUL, which Postgres text cannot store", "a\u0000b"],
  ])("rejects a label with %s, also through caps.api", async (_name, accountLabel) => {
    const { store, caps, connector, call } = setup();
    const c = await connector();
    await connection(store, c, "u_alice");
    const input = { scope: "personal", accountLabel } as const;
    const res = await call("alice", "PATCH", `/connectors/${c.id}/connection`, input);
    expect(await errorOf(res)).toMatchObject({ status: 400, code: "validation" });
    await expect(caps.api.connections.update(alice, { id: c.id, ...input })).rejects.toMatchObject({
      code: "validation",
      details: { issues: [expect.objectContaining({ path: ["accountLabel"] })] },
    });
  });
});
