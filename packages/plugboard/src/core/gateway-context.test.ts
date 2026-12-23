import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateAccessToken, hashAccessToken } from "./access-tokens.ts";
import {
  gatewayUnauthorized,
  resolveGatewayContext,
  TOUCH_INTERVAL_MS,
} from "./gateway-context.ts";
import { createMemoryStore } from "./memory-store.ts";
import type { ModuleDeps } from "./module.ts";
import type { Store } from "./store.ts";
import { tokenRow } from "./testing/store-contract.ts";

const T0 = new Date("2026-12-23T12:00:00.000Z");

function request(authorization?: string) {
  return new Request("https://app.example.com/api/plugboard/mcp", {
    method: "POST",
    headers: authorization === undefined ? {} : { authorization },
  });
}

async function withToken(overrides: Parameters<typeof tokenRow>[0] = {}) {
  const store = createMemoryStore();
  const token = generateAccessToken();
  const row = await store.tokens.create(
    tokenRow({
      orgId: "org_a",
      userId: "u_1",
      tokenHash: hashAccessToken(token),
      lastUsedAt: null,
      expiresAt: null,
      ...overrides,
    }),
  );
  const deps = { store } as ModuleDeps;
  const resolve = (auth = `Bearer ${token}`) => resolveGatewayContext(request(auth), deps);
  return { store, token, row, deps, resolve };
}

const lastUsed = async (store: Store, id: string) =>
  (await store.tokens.list("org_a", "u_1")).find((t) => t.id === id)?.lastUsedAt ?? null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("resolveGatewayContext", () => {
  test("returns the token's organization, user and id", async () => {
    const { row, resolve } = await withToken();
    expect(await resolve()).toEqual({ orgId: "org_a", userId: "u_1", tokenId: row.id });
  });

  test("rejects a missing, malformed or unknown token without a match", async () => {
    const { token, store, resolve } = await withToken();
    const findByHash = vi.spyOn(store.tokens, "findByHash");
    expect(await resolveGatewayContext(request(), { store } as ModuleDeps)).toBeNull();
    for (const auth of [
      "Basic abc",
      `Token ${token}`,
      "Bearer not-a-token",
      `Bearer ${token.slice(0, -1)}`,
    ]) {
      expect(await resolve(auth)).toBeNull();
    }
    expect(findByHash).not.toHaveBeenCalled();
    expect(await resolve(`Bearer ${generateAccessToken()}`)).toBeNull();
    expect(findByHash).toHaveBeenCalledTimes(1);
  });

  test("looks the token up by its SHA-256 hash", async () => {
    const { token, store, resolve } = await withToken();
    const findByHash = vi.spyOn(store.tokens, "findByHash");
    await resolve();
    expect(findByHash).toHaveBeenCalledWith(hashAccessToken(token));
  });

  test("rejects an expired token, at the instant it expires", async () => {
    const expiresAt = new Date(T0.getTime() + 1000);
    const { resolve } = await withToken({ expiresAt });
    expect(await resolve()).not.toBeNull();
    vi.setSystemTime(expiresAt);
    expect(await resolve()).toBeNull();
  });

  test("rejects a deleted token", async () => {
    const { store, row, resolve } = await withToken();
    await store.tokens.delete("org_a", "u_1", row.id);
    expect(await resolve()).toBeNull();
  });

  test("updates last_used_at at most once a minute", async () => {
    const { store, row, resolve } = await withToken();
    const touch = vi.spyOn(store.tokens, "touch");

    await resolve();
    expect(await lastUsed(store, row.id)).toEqual(T0);

    vi.setSystemTime(T0.getTime() + TOUCH_INTERVAL_MS - 1);
    await resolve();
    expect(touch).toHaveBeenCalledTimes(1);
    expect(await lastUsed(store, row.id)).toEqual(T0);

    vi.setSystemTime(T0.getTime() + TOUCH_INTERVAL_MS);
    await resolve();
    expect(touch).toHaveBeenCalledTimes(2);
    expect(await lastUsed(store, row.id)).toEqual(new Date(T0.getTime() + TOUCH_INTERVAL_MS));
  });

  test("goes by the stored last_used_at, written by another process", async () => {
    const { store, resolve } = await withToken({ lastUsedAt: new Date(T0.getTime() - 30_000) });
    const touch = vi.spyOn(store.tokens, "touch");
    await resolve();
    expect(touch).not.toHaveBeenCalled();
    vi.setSystemTime(T0.getTime() + 30_000);
    await resolve();
    expect(touch).toHaveBeenCalledTimes(1);
  });

  test("concurrent requests write last_used_at once", async () => {
    const { store, resolve } = await withToken();
    const touch = vi.spyOn(store.tokens, "touch");
    const results = await Promise.all(Array.from({ length: 5 }, () => resolve()));
    expect(results.every((r) => r !== null)).toBe(true);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  test("a failed last_used_at write does not fail the request and is retried", async () => {
    const { store, row, resolve } = await withToken();
    const touch = vi.spyOn(store.tokens, "touch").mockRejectedValueOnce(new Error("db down"));
    expect(await resolve()).toEqual({ orgId: "org_a", userId: "u_1", tokenId: row.id });
    expect(await lastUsed(store, row.id)).toBeNull();
    await resolve();
    expect(touch).toHaveBeenCalledTimes(2);
    expect(await lastUsed(store, row.id)).toEqual(T0);
  });

  test("does not touch an expired or unknown token", async () => {
    const { store, resolve } = await withToken({ expiresAt: new Date(T0.getTime() - 1) });
    const touch = vi.spyOn(store.tokens, "touch");
    expect(await resolve()).toBeNull();
    expect(await resolve(`Bearer ${generateAccessToken()}`)).toBeNull();
    expect(touch).not.toHaveBeenCalled();
  });
});

test("gatewayUnauthorized is a 401 with WWW-Authenticate: Bearer", async () => {
  const res = gatewayUnauthorized();
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toBe("Bearer");
  expect(await res.json()).toEqual({
    error: { code: "unauthorized", message: expect.any(String) },
  });
});
