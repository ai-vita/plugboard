import { describe, expect, test, vi } from "vitest";
import { keyPath, keyPrefix, PENDING, QueryCache } from "./cache.ts";
import { PlugboardClientError } from "./client.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("key matchers", () => {
  test("keyPrefix matches the path, its query strings and everything below it", () => {
    const m = keyPrefix("/connectors/con_1");
    expect(m("/connectors/con_1")).toBe(true);
    expect(m("/connectors/con_1/tools")).toBe(true);
    expect(m("/connectors/con_1?x=1")).toBe(true);
    expect(m("/connectors/con_10")).toBe(false);
    expect(m("/connectors")).toBe(false);
  });

  test("keyPath matches the path and its query strings only", () => {
    const m = keyPath("/connectors");
    expect(m("/connectors")).toBe(true);
    expect(m("/connectors?q=a")).toBe(true);
    expect(m("/connectors/con_1")).toBe(false);
  });
});

describe("QueryCache", () => {
  test("loads once for concurrent callers and keeps fresh data", async () => {
    const load = vi.fn(async (key: string) => `data for ${key}`);
    const cache = new QueryCache(load);
    expect(cache.getSnapshot("/a")).toBe(PENDING);
    await Promise.all([cache.ensure("/a"), cache.ensure("/a")]);
    await cache.ensure("/a");
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.getSnapshot("/a")).toEqual({
      data: "data for /a",
      error: undefined,
      isLoading: false,
      isFetching: false,
    });
  });

  test("keeps the previous data while it reloads and after a failed reload", async () => {
    let fail = false;
    const cache = new QueryCache(async () => {
      if (fail) throw new PlugboardClientError("upstream_error", "down", 502);
      return 1;
    });
    await cache.ensure("/a");
    fail = true;
    const reload = cache.refetch("/a");
    expect(cache.getSnapshot("/a")).toMatchObject({ data: 1, isLoading: false, isFetching: true });
    await reload;
    expect(cache.getSnapshot("/a")).toMatchObject({
      data: 1,
      error: { code: "upstream_error" },
      isFetching: false,
    });
  });

  test("an invalidation reloads shown keys and drops the answer of the request it superseded", async () => {
    const answers = [deferred<string>(), deferred<string>()];
    let n = 0;
    const cache = new QueryCache(
      () => (answers[n++] as ReturnType<typeof deferred<string>>).promise,
    );
    const listener = vi.fn();
    cache.subscribe("/a", listener);
    void cache.ensure("/a");
    cache.invalidate(keyPath("/a"));
    expect(n).toBe(2);
    answers[1]?.resolve("new");
    await Promise.resolve();
    answers[0]?.resolve("old");
    await new Promise((r) => setTimeout(r, 0));
    expect(cache.getSnapshot("/a")).toMatchObject({ data: "new", isFetching: false });
    expect(listener).toHaveBeenCalled();
  });

  test("an invalidated key nothing shows loads again only when it is next asked for", async () => {
    const load = vi.fn(async () => "x");
    const cache = new QueryCache(load);
    await cache.ensure("/a");
    cache.invalidate(keyPrefix("/a"));
    expect(load).toHaveBeenCalledTimes(1);
    await cache.ensure("/a");
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("wraps an unexpected failure in a PlugboardClientError", async () => {
    const cache = new QueryCache(async () => {
      throw new Error("boom");
    });
    await cache.ensure("/a");
    const { error } = cache.getSnapshot("/a");
    expect(error).toBeInstanceOf(PlugboardClientError);
    expect(error).toMatchObject({ code: "http_error", message: "boom" });
  });
});

test("a failed load is tried again the next time the key is asked for", async () => {
  let calls = 0;
  const cache = new QueryCache(async () => {
    calls++;
    if (calls === 1) throw new PlugboardClientError("network_error", "offline", 0);
    return "ok";
  });
  await cache.ensure("/a");
  expect(cache.getSnapshot("/a").error?.code).toBe("network_error");
  await cache.ensure("/a");
  expect(calls).toBe(2);
  expect(cache.getSnapshot("/a")).toMatchObject({ data: "ok", error: undefined });
});

describe("set", () => {
  test("replaces the data and drops the answer of a running load", async () => {
    const answer = deferred<string>();
    const cache = new QueryCache(() => answer.promise);
    const listener = vi.fn();
    cache.subscribe("/a", listener);
    const loading = cache.ensure("/a");
    cache.set("/a", "written");
    answer.resolve("from before the write");
    await loading;
    expect(cache.getSnapshot("/a")).toMatchObject({ data: "written", isFetching: false });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("adds no key that nothing has asked for", () => {
    const cache = new QueryCache(async () => "");
    cache.set("/a", "written");
    expect(cache.size).toBe(0);
  });
});

describe("garbage collection", () => {
  test("drops an entry nothing has shown for gcTime and keeps one that is shown again", async () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn(async (key: string) => key);
      const cache = new QueryCache(load, 1000);
      const stopA = cache.subscribe("/a", () => {});
      const stopB = cache.subscribe("/b", () => {});
      await Promise.all([cache.ensure("/a"), cache.ensure("/b")]);
      stopA();
      stopB();
      vi.advanceTimersByTime(500);
      cache.subscribe("/b", () => {});
      vi.advanceTimersByTime(1000);
      expect(cache.size).toBe(1);
      expect(cache.getSnapshot("/b").data).toBe("/b");
      expect(cache.getSnapshot("/a")).toBe(PENDING);
      await cache.ensure("/a");
      expect(load).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
