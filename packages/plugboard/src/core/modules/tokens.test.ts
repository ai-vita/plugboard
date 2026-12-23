import { afterEach, describe, expect, test, vi } from "vitest";
import { hashAccessToken } from "../access-tokens.ts";
import type { PlugboardConfig } from "../config.ts";
import { resolveGatewayContext } from "../gateway-context.ts";
import { createMemoryStore } from "../memory-store.ts";
import type { ModuleDeps } from "../module.ts";
import { plugboard } from "../plugboard.ts";
import type { Store } from "../store.ts";
import type { Context } from "../types.ts";

const ORIGIN = "https://app.example.com";
const BASE = `${ORIGIN}/api/plugboard`;
const users: Record<string, Context> = {
  admin: { userId: "u_admin", orgId: "org_a", role: "admin" },
  member: { userId: "u_member", orgId: "org_a", role: "member" },
  // The same user id in another organization.
  memberB: { userId: "u_member", orgId: "org_b", role: "member" },
};

function setup(overrides: Partial<PlugboardConfig> = {}) {
  const store = createMemoryStore();
  const caps = plugboard({
    baseURL: ORIGIN,
    secret: "s".repeat(32),
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
  const call = (path: string, init: { method?: string; user?: string; body?: unknown } = {}) =>
    caps.handler(
      new Request(`${BASE}${path}`, {
        method: init.method ?? "GET",
        headers: {
          origin: ORIGIN,
          ...(init.user ? { "x-test-user": init.user } : {}),
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
    );
  const resolve = (token: string) =>
    resolveGatewayContext(
      new Request(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}` } }),
      { store } as ModuleDeps,
    );
  return { store, caps, call, resolve };
}

async function allTokens(store: Store) {
  return [
    ...(await store.tokens.list("org_a", "u_admin")),
    ...(await store.tokens.list("org_a", "u_member")),
    ...(await store.tokens.list("org_b", "u_member")),
  ];
}

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /tokens", () => {
  test("shows the token once and stores only its hash", async () => {
    const { store, call } = setup();
    const res = await call("/tokens", {
      method: "POST",
      user: "member",
      body: { name: "Claude Code" },
    });
    expect(res.status).toBe(200);
    const created = await res.json();
    expect(created).toEqual({
      id: expect.stringMatching(/^pat_/),
      name: "Claude Code",
      tokenPrefix: created.token.slice(0, 12),
      expiresAt: null,
      lastUsedAt: null,
      createdAt: expect.any(String),
      token: expect.stringMatching(/^pbat_[A-Za-z0-9_-]{43}$/),
    });

    const [row, ...rest] = await allTokens(store);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      orgId: "org_a",
      userId: "u_member",
      tokenHash: hashAccessToken(created.token),
    });
    expect(JSON.stringify(row)).not.toContain(created.token);

    const list = await (await call("/tokens", { user: "member" })).json();
    expect(JSON.stringify(list)).not.toContain(created.token);
    expect(JSON.stringify(list)).not.toContain(row?.tokenHash);
    expect(list.items[0]).not.toHaveProperty("token");
  });

  test("sets the expiry from expiresInDays", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T00:00:00.000Z"));
    const { call } = setup();
    const created = await (
      await call("/tokens", {
        method: "POST",
        user: "member",
        body: { name: "ci", expiresInDays: 30 },
      })
    ).json();
    expect(created.expiresAt).toBe("2027-01-22T00:00:00.000Z");
  });

  test("validates the body", async () => {
    const { call } = setup();
    for (const body of [
      {},
      { name: "" },
      { name: "x", expiresInDays: 0 },
      { name: "x", userId: "u_admin" },
    ]) {
      const res = await call("/tokens", { method: "POST", user: "member", body });
      expect(res.status).toBe(400);
    }
  });

  test("needs a signed-in caller", async () => {
    const { call } = setup();
    expect((await call("/tokens", { method: "POST", body: { name: "x" } })).status).toBe(401);
    expect((await call("/tokens")).status).toBe(401);
  });
});

describe("own tokens only", () => {
  test("members list only their own tokens in their own organization", async () => {
    const { caps } = setup();
    await caps.api.tokens.create(users.admin as Context, { name: "admin's" });
    const mine = await caps.api.tokens.create(users.member as Context, { name: "mine" });
    await caps.api.tokens.create(users.memberB as Context, { name: "other org" });

    const { items } = await caps.api.tokens.list(users.member as Context);
    expect(items.map((t) => t.id)).toEqual([mine.id]);
  });

  test("lists the newest first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { caps } = setup();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    const older = await caps.api.tokens.create(users.member as Context, { name: "older" });
    vi.setSystemTime(new Date("2026-12-02T00:00:00.000Z"));
    const newer = await caps.api.tokens.create(users.member as Context, { name: "newer" });
    const { items } = await caps.api.tokens.list(users.member as Context);
    expect(items.map((t) => t.id)).toEqual([newer.id, older.id]);
  });

  test("members cannot delete another user's token, even an admin cannot", async () => {
    const { caps, call, resolve } = setup();
    const admins = await caps.api.tokens.create(users.admin as Context, { name: "admin's" });
    const members = await caps.api.tokens.create(users.member as Context, { name: "member's" });
    const otherOrg = await caps.api.tokens.create(users.memberB as Context, { name: "other org" });

    expect((await call(`/tokens/${admins.id}`, { method: "DELETE", user: "member" })).status).toBe(
      404,
    );
    expect((await call(`/tokens/${members.id}`, { method: "DELETE", user: "admin" })).status).toBe(
      404,
    );
    // Same user id, other organization.
    expect(
      (await call(`/tokens/${otherOrg.id}`, { method: "DELETE", user: "member" })).status,
    ).toBe(404);
    for (const t of [admins, members, otherOrg]) expect(await resolve(t.token)).not.toBeNull();

    expect((await call(`/tokens/${members.id}`, { method: "DELETE", user: "member" })).status).toBe(
      204,
    );
    expect(await resolve(members.token)).toBeNull();
    expect((await caps.api.tokens.list(users.member as Context)).items).toEqual([]);
  });

  test("a host authorize override that allows everything still keeps tokens to their owner", async () => {
    const { caps, call, resolve } = setup({ authorize: async () => true });
    const admins = await caps.api.tokens.create(users.admin as Context, { name: "admin's" });
    const otherOrg = await caps.api.tokens.create(users.memberB as Context, { name: "other org" });

    expect((await caps.api.tokens.list(users.member as Context)).items).toEqual([]);
    for (const t of [admins, otherOrg]) {
      expect((await call(`/tokens/${t.id}`, { method: "DELETE", user: "member" })).status).toBe(
        404,
      );
      expect(await resolve(t.token)).not.toBeNull();
    }
  });

  test("a host authorize override can deny token.manage", async () => {
    const { caps } = setup({ authorize: async (_ctx, action) => action !== "token.manage" });
    await expect(caps.api.tokens.list(users.member as Context)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      caps.api.tokens.create(users.member as Context, { name: "x" }),
    ).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});
