// A fake upstream with 2025-era sessions, behind the checked fetch's signature, for tests of what
// happens to a cached client when its session ends (runtime.md §1).

import type { CheckedFetch } from "../types.ts";

/** A 2025-era server: `initialize` starts a session, and an unknown session id is refused. */
export function sessionServer(options: {
  unknownSession: 400 | 404;
  tools?: unknown[];
  /** How long a client may keep the tool list, as servers of spec 2026-07-28 say. */
  ttlMs?: number;
}) {
  const live = new Set<string>();
  let count = 0;
  const fetch: CheckedFetch = async (_url, init) => {
    if (init.method !== "POST") return new Response(null, { status: 405 });
    const message = JSON.parse(String(init.body)) as { id?: number; method: string };
    const answer = (result: unknown, headers: Record<string, string> = {}) =>
      Response.json({ jsonrpc: "2.0", id: message.id, result }, { headers });
    if (message.method === "initialize") {
      const session = `s${++count}`;
      live.add(session);
      return answer(
        {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "sessions", version: "1" },
        },
        { "mcp-session-id": session },
      );
    }
    const session = new Headers(init.headers).get("mcp-session-id");
    if (session === null) return new Response("no session", { status: 400 });
    if (!live.has(session))
      return new Response("session not found", { status: options.unknownSession });
    if (message.id === undefined) return new Response(null, { status: 202 });
    if (message.method === "tools/call")
      return answer({ content: [{ type: "text", text: `called in ${session}` }] });
    return answer({
      tools: options.tools ?? [{ name: "echo", inputSchema: { type: "object" } }],
      ...(options.ttlMs !== undefined && { ttlMs: options.ttlMs }),
    });
  };
  return { fetch, restart: () => live.clear() };
}
