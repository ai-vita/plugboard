// Owner: the runtime issue (#9). The per-process cache of connected MCP clients behind
// `caps.connect` (runtime.md §1).

import type { CheckedFetch, McpClient } from "./types.ts";

/** How long an unused client stays open. A mutable object so tests can shorten it. */
export const clientCache = { idleMs: 10 * 60_000 };

interface Entry {
  client: Promise<McpClient>;
  /** Restarts the idle time. */
  touch(): void;
}

/**
 * Connected clients by key, shared by every caller of this process. Concurrent calls for one key
 * share one connect; a failed connect is not kept. A client closes `clientCache.idleMs` after its
 * last use: the last `get` or the last message it sent, so a run that keeps one client for a long
 * time does not lose it between two calls.
 */
export class ClientCache {
  private readonly entries = new Map<string, Entry>();

  /**
   * The client under `key`, or the one `open` connects. `open` must send the client's requests
   * through `track(fetch)`, which is how the cache sees them.
   */
  get(
    key: string,
    open: (track: (fetch: CheckedFetch) => CheckedFetch) => Promise<McpClient>,
  ): Promise<McpClient> {
    const cached = this.entries.get(key);
    if (cached) {
      cached.touch();
      return cached.client;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    const drop = () => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    };
    const end = () => {
      ended = true;
      clearTimeout(timer);
      drop();
    };
    const touch = () => {
      if (ended) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        drop();
        entry.client.then((client) => client.close()).catch(() => {});
      }, clientCache.idleMs);
      timer.unref?.();
    };
    const track =
      (fetch: CheckedFetch): CheckedFetch =>
      async (input, init) => {
        // The client's event stream (GET) reconnects by itself, so only messages count as use.
        const isMessage = init.method === "POST";
        if (isMessage) touch();
        const response = await fetch(input, init);
        // The server no longer knows the session (it restarted, or the session expired): 404 in
        // the MCP spec, 400 from many servers. The SDK does not start a new one, so every later
        // request of this client would fail: stop handing it out. Runs that hold it finish with
        // it, and the idle time closes it. A 400 for another reason costs a new
        // connect, and the old client stays open until its idle time.
        if (
          isMessage &&
          (response.status === 404 || response.status === 400) &&
          new Headers(init.headers).has("mcp-session-id")
        ) {
          drop();
        }
        return response;
      };

    const entry: Entry = {
      touch,
      client: open(track).then(
        (client) => {
          client.onclose = end;
          return client;
        },
        (error: unknown) => {
          end();
          throw error;
        },
      ),
    };
    this.entries.set(key, entry);
    touch();
    return entry.client;
  }
}
