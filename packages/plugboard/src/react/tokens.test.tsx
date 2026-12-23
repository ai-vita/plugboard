// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { isPlugboardClientError, PlugboardProvider, useAccessTokens } from "./index.ts";
import { createMockApi, type MockApi } from "./testing/mock-api.ts";
import { createTokenApi, type TokenApi, tokenView } from "./testing/token-api.ts";

let api: MockApi;
let tokens: TokenApi;

function wrapper({ children }: { children: ReactNode }) {
  return <PlugboardProvider fetch={api.fetch}>{children}</PlugboardProvider>;
}

beforeEach(() => {
  tokens = createTokenApi([tokenView()]);
  api = createMockApi(tokens.handlers);
});

afterEach(() => {
  cleanup();
  expect(api.problems).toEqual([]);
});

describe("useAccessTokens", () => {
  test("lists the caller's tokens", async () => {
    const { result } = renderHook(() => useAccessTokens(), { wrapper });
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.data).toEqual([tokenView()]));
    expect(api.callsOf("tokens.list")).toHaveLength(1);
  });

  test("create returns the plaintext once and reloads the list without it", async () => {
    const { result } = renderHook(() => useAccessTokens(), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));

    let created: Awaited<ReturnType<typeof result.current.create>> | undefined;
    await act(async () => {
      created = await result.current.create({ name: "Cursor", expiresInDays: 30 });
    });
    expect(api.callsOf("tokens.create")[0]?.body).toEqual({ name: "Cursor", expiresInDays: 30 });
    expect(created?.token).toMatch(/^pbat_/);
    expect(created?.name).toBe("Cursor");
    // The hook never puts the plaintext into the cached list, not even before the reload lands.
    expect(JSON.stringify(result.current.data)).not.toContain(created?.token);

    await waitFor(() =>
      expect(result.current.data?.map((t) => t.name)).toEqual(["Cursor", "Laptop"]),
    );
    expect(api.callsOf("tokens.list")).toHaveLength(2);
    expect(JSON.stringify(result.current.data)).not.toContain(created?.token);
    expect(result.current.mutation.isPending).toBe(false);
  });

  test("delete removes the token and reloads the list", async () => {
    const { result } = renderHook(() => useAccessTokens(), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    await act(() => result.current.delete("pat_1"));
    expect(api.callsOf("tokens.delete")[0]?.path).toBe("/tokens/pat_1");
    await waitFor(() => expect(result.current.data).toEqual([]));
  });

  test("a delete answered not_found still reloads the list", async () => {
    const { result } = renderHook(() => useAccessTokens(), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    // Another tab deleted it already.
    tokens.tokens = [];
    await act(() => result.current.delete("pat_1").catch(() => {}));
    expect(result.current.mutation.error?.code).toBe("not_found");
    await waitFor(() => expect(result.current.data).toEqual([]));
  });

  test("a failed call rejects and lands in mutation.error until reset", async () => {
    const { result } = renderHook(() => useAccessTokens(), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));

    let caught: unknown;
    await act(async () => {
      await result.current.delete("pat_gone").catch((e: unknown) => {
        caught = e;
      });
    });
    expect(isPlugboardClientError(caught, "not_found")).toBe(true);
    expect(result.current.mutation.error?.code).toBe("not_found");
    // The query itself did not fail.
    expect(result.current.error).toBeUndefined();

    act(() => result.current.mutation.reset());
    expect(result.current.mutation.error).toBeUndefined();
  });

  test("hooks under one provider share the list", async () => {
    const { result } = renderHook(() => [useAccessTokens(), useAccessTokens()] as const, {
      wrapper,
    });
    await waitFor(() => expect(result.current[1].data).toHaveLength(1));
    await act(async () => {
      await result.current[0].create({ name: "CI" });
    });
    await waitFor(() => expect(result.current[1].data).toHaveLength(2));
  });
});
