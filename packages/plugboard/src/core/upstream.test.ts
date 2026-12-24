import { type McpFixture, startMcpServer } from "@ai-vita/plugboard-fixtures";
import { SdkErrorCode, SdkHttpError } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test } from "vitest";
import { createCheckedFetch } from "./checked-fetch.ts";
import type { ResolvedConfig } from "./config.ts";
import { isPlugboardError, PlugboardError, ServerFault } from "./errors.ts";
import { sessionServer } from "./testing/session-server.ts";
import type { McpClient } from "./types.ts";
import {
  connectUpstream,
  createUpstreamFetch,
  isUnauthorized,
  listToolDefs,
  toUpstreamError,
  upstreamStatus,
} from "./upstream.ts";

const config = { appName: "Plugboard test" } as ResolvedConfig;
const deps = { config, fetch: createCheckedFetch({ allowPrivateNetwork: true }) };

let fixture: McpFixture | undefined;
let client: McpClient | undefined;

afterEach(async () => {
  await client?.close();
  await fixture?.close();
  client = undefined;
  fixture = undefined;
});

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("connectUpstream", () => {
  test("connects without credentials and lists every tool as a ToolDef", async () => {
    fixture = await startMcpServer({ auth: "none" });
    client = await connectUpstream(deps, { url: fixture.mcpUrl });
    const tools = await listToolDefs(client);
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["create_item", "delete_item", "echo", "list_items", "notes.search"].sort(),
    );
    const echo = tools.find((t) => t.name === "echo");
    expect(echo?.annotations?.readOnlyHint).toBe(true);
    expect(echo?.inputSchema).toMatchObject({ type: "object" });
  });

  test("lists from the server even while the SDK may still answer from its own cache", async () => {
    const tools = [{ name: "one", inputSchema: { type: "object" } }];
    const { fetch } = sessionServer({ unknownSession: 404, tools, ttlMs: 60_000 });
    client = await connectUpstream({ config, fetch }, { url: "https://mcp.example.com/mcp" });
    expect(await listToolDefs(client)).toHaveLength(1);
    tools.push({ name: "two", inputSchema: { type: "object" } });
    expect((await client.listTools()).tools).toHaveLength(1); // the SDK's cached list
    expect(await listToolDefs(client)).toHaveLength(2);
  });

  test("reports a 401 as unauthorized for an OAuth server", async () => {
    fixture = await startMcpServer({ auth: "oauth" });
    let challenge: string | null = null;
    const error = await failure(
      connectUpstream(
        deps,
        { url: fixture.mcpUrl },
        {},
        {
          onResponse: (r) => {
            if (r.status === 401) challenge = r.headers.get("www-authenticate");
          },
        },
      ),
    );
    expect(isUnauthorized(error)).toBe(true);
    expect(upstreamStatus(error)).toBe(401);
    expect(challenge).toMatch(/resource_metadata=/);
  });

  test("adds credential headers to the connector's origin", async () => {
    fixture = await startMcpServer({ auth: "headers" });
    expect(isUnauthorized(await failure(connectUpstream(deps, { url: fixture.mcpUrl })))).toBe(
      true,
    );
    client = await connectUpstream(
      deps,
      { url: fixture.mcpUrl },
      { headers: { "X-API-Key": "test-api-key" } },
    );
    expect((await listToolDefs(client)).length).toBeGreaterThan(0);
  });

  test("never adds credential headers to another origin, and uses mcp only for the endpoint", async () => {
    const seen: [string, string | null, string][] = [];
    const spy = {
      fetch: async (input: string | URL, init: RequestInit & { purpose: string }) => {
        seen.push([String(input), new Headers(init.headers).get("x-api-key"), init.purpose]);
        return new Response("{}");
      },
    };
    const upstream = createUpstreamFetch(spy, new URL("https://mcp.example.com/mcp"), {
      headers: { "X-API-Key": "secret" },
    });
    await upstream("https://mcp.example.com/mcp?session=1", {});
    await upstream("https://mcp.example.com/.well-known/oauth-authorization-server", {});
    await upstream("https://auth.example.com/token", {});
    expect(seen).toEqual([
      ["https://mcp.example.com/mcp?session=1", "secret", "mcp"],
      ["https://mcp.example.com/.well-known/oauth-authorization-server", "secret", "discovery"],
      ["https://auth.example.com/token", null, "discovery"],
    ]);
  });

  test("a signal aborts the client's requests", async () => {
    fixture = await startMcpServer({ auth: "none" });
    const controller = new AbortController();
    controller.abort();
    await expect(
      connectUpstream(deps, { url: fixture.mcpUrl }, {}, { signal: controller.signal }),
    ).rejects.toThrow();
  });

  test("passes the checked fetch's blocked_url through", async () => {
    fixture = await startMcpServer({ auth: "none" });
    const strict = { config, fetch: createCheckedFetch({ allowPrivateNetwork: false }) };
    const error = toUpstreamError(await failure(connectUpstream(strict, { url: fixture.mcpUrl })));
    expect(isPlugboardError(error, "blocked_url")).toBe(true);
  });

  test("maps other failures to upstream_error with the status", async () => {
    fixture = await startMcpServer({ auth: "none" });
    const error = toUpstreamError(
      await failure(connectUpstream(deps, { url: `${fixture.url}/missing` })),
    );
    expect(error.code).toBe("upstream_error");
    expect(error.details).toMatchObject({ message: expect.any(String) });
  });

  test("finds Plugboard's own error and the status however deep they are wrapped", () => {
    const own = new PlugboardError("blocked_url", "blocked", { url: "https://x" });
    const wrapped = new Error("adapter", { cause: new Error("sdk", { cause: own }) });
    expect(toUpstreamError(wrapped)).toBe(own);
    const http = new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, "down", { status: 503 });
    expect(toUpstreamError(new Error("adapter", { cause: http })).details).toEqual({
      status: 503,
      message: "adapter",
    });
  });

  test("redacts before cutting the message, and never changes the error", () => {
    const error = new DOMException(`${"x".repeat(295)}SECRET-KEY`, "TimeoutError");
    const mapped = toUpstreamError(error, (text) => text.replace("SECRET-KEY", "[redacted]"));
    expect(mapped.details).toEqual({ message: `${"x".repeat(295)}[reda…` });
  });

  test("a server fault is thrown, not reported as the upstream's", () => {
    const fault = new Error("connect ECONNREFUSED db");
    const wrapped = new Error("sdk", { cause: new ServerFault(fault) });
    expect(() => toUpstreamError(wrapped)).toThrow(fault);
    expect(new ServerFault(fault).message).not.toContain("db");
  });
});
