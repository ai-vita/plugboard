import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ClientCache, clientCache } from "./client-cache.ts";
import type { ResolvedConfig } from "./config.ts";
import { sessionServer } from "./testing/session-server.ts";
import type { CheckedFetch, McpClient } from "./types.ts";
import { connectUpstream, listToolDefs } from "./upstream.ts";

interface FakeClient {
  onclose?: () => void;
  close: ReturnType<typeof vi.fn>;
}

function fakeClient(): FakeClient & McpClient {
  const client: FakeClient = {
    close: vi.fn(async () => {
      client.onclose?.();
    }),
  };
  return client as unknown as FakeClient & McpClient;
}

const ok: CheckedFetch = async () => new Response("{}");
const post = { method: "POST", purpose: "mcp" } as const;

describe("ClientCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("concurrent and later calls for one key share one client; another key gets its own", async () => {
    const cache = new ClientCache();
    const open = vi.fn(async () => fakeClient());
    const [a, b] = await Promise.all([cache.get("k:1", open), cache.get("k:1", open)]);
    expect(a).toBe(b);
    expect(await cache.get("k:1", open)).toBe(a);
    expect(open).toHaveBeenCalledTimes(1);
    expect(await cache.get("k:2", open)).not.toBe(a);
  });

  test("a failed connect reaches every waiting caller and is not kept", async () => {
    const cache = new ClientCache();
    const failing = vi.fn(async () => {
      throw new Error("down");
    });
    const calls = await Promise.allSettled([cache.get("k", failing), cache.get("k", failing)]);
    expect(calls.map((c) => c.status)).toEqual(["rejected", "rejected"]);
    expect(failing).toHaveBeenCalledTimes(1);
    const client = fakeClient();
    expect(await cache.get("k", async () => client)).toBe(client);
    expect(vi.getTimerCount()).toBe(1);
  });

  test("closes a client after the idle time; a get and a sent message restart it", async () => {
    const cache = new ClientCache();
    const client = fakeClient();
    let send: CheckedFetch = ok;
    const open = async (track: (f: CheckedFetch) => CheckedFetch) => {
      send = track(ok);
      return client;
    };
    await cache.get("k", open);
    const almost = clientCache.idleMs - 1;
    await vi.advanceTimersByTimeAsync(almost);
    await cache.get("k", open);
    await vi.advanceTimersByTimeAsync(almost);
    await send("https://mcp.example.com/mcp", post);
    await vi.advanceTimersByTimeAsync(almost);
    expect(client.close).not.toHaveBeenCalled();
    // The event stream reconnecting on its own is not use.
    await send("https://mcp.example.com/mcp", { purpose: "mcp" });
    await vi.advanceTimersByTimeAsync(1);
    expect(client.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    const next = fakeClient();
    expect(await cache.get("k", async () => next)).toBe(next);
  });

  test("only a refused message with a session id drops a client", async () => {
    const cache = new ClientCache();
    let send: CheckedFetch = ok;
    const client = fakeClient();
    const open = async (track: (f: CheckedFetch) => CheckedFetch) => {
      send = track(async () => new Response(null, { status: 404 }));
      return client;
    };
    await cache.get("k", open);
    const headers = { "mcp-session-id": "s1" };
    await send("https://mcp.example.com/mcp", post);
    await send("https://mcp.example.com/mcp", { purpose: "mcp", headers });
    const reopen = vi.fn(open);
    expect(await cache.get("k", reopen)).toBe(client);
    expect(reopen).not.toHaveBeenCalled();
    await send("https://mcp.example.com/mcp", { ...post, headers });
    expect(await cache.get("k", async () => fakeClient())).not.toBe(client);
    // Runs that hold it can go on; the idle time closes it.
    expect(client.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(clientCache.idleMs);
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  test("a client closed by someone else is not handed out again", async () => {
    const cache = new ClientCache();
    const client = fakeClient();
    let track: (f: CheckedFetch) => CheckedFetch = (f) => f;
    await cache.get("k", async (t) => {
      track = t;
      return client;
    });
    await client.close();
    await track(ok)("https://mcp.example.com/mcp", post); // a late message starts no timer
    expect(vi.getTimerCount()).toBe(0);
    expect(await cache.get("k", async () => fakeClient())).not.toBe(client);
  });
});

describe("an upstream with sessions", () => {
  test.each([400, 404] as const)(
    "a client whose session ended (%i) is replaced on the next call",
    async (unknownSession) => {
      const server = sessionServer({ unknownSession });
      const cache = new ClientCache();
      const connect = () =>
        cache.get("k", (track) =>
          connectUpstream(
            { config: { appName: "test" } as ResolvedConfig, fetch: track(server.fetch) },
            { url: "https://mcp.example.com/mcp" },
          ),
        );
      const first = await connect();
      expect(await listToolDefs(first)).toHaveLength(1);
      expect(await connect()).toBe(first);

      server.restart();
      await expect(listToolDefs(first)).rejects.toThrow(/session not found/);
      const second = await connect();
      expect(second).not.toBe(first);
      expect(await listToolDefs(second)).toHaveLength(1);
      await first.close();
      // Closing the replaced client leaves the new one in place.
      expect(await connect()).toBe(second);
      await second.close();
    },
  );
});
