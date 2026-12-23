import { describe, expect, test, vi } from "vitest";
import type { PlugboardConfig } from "../config.ts";
import { isPlugboardError } from "../errors.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import { connectorRow } from "../testing/store-contract.ts";
import type { Context, Policy } from "../types.ts";

const ORIGIN = "https://app.example.com";
const BASE = `${ORIGIN}/api/plugboard`;
const users: Record<string, Context> = {
  admin: { userId: "u_admin", orgId: "org_a", role: "admin" },
  member: { userId: "u_member", orgId: "org_a", role: "member" },
  adminB: { userId: "u_admin_b", orgId: "org_b", role: "admin" },
};

async function setup(overrides: Partial<PlugboardConfig> = {}) {
  const store = createMemoryStore();
  const caps = plugboard({
    baseURL: ORIGIN,
    secret: "s".repeat(32),
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
  const connector = await store.connectors.create(
    connectorRow({ policy: { default: "ask", tools: { search: "allow" } } }),
  );
  const put = (id: string, body: unknown, user = "admin") =>
    caps.handler(
      new Request(`${BASE}/connectors/${encodeURIComponent(id)}/policy`, {
        method: "PUT",
        headers: { origin: ORIGIN, "x-test-user": user, "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
  const policyOf = async (id = connector.id) => (await store.connectors.get("org_a", id))?.policy;
  return { store, caps, connector, put, policyOf };
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; details?: unknown } }).error;
}

describe("PUT /connectors/:id/policy", () => {
  test("an admin replaces the whole policy and gets it back", async () => {
    const { connector, put, policyOf } = await setup();
    const policy: Policy = { default: "block", tools: { create_page: "ask" }, gatewayAsk: "hide" };
    const res = await put(connector.id, policy);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(policy);
    // PUT, not merge: the old `search` entry is gone.
    expect(await policyOf()).toEqual(policy);
  });

  test("an empty policy clears it back to the hint rule", async () => {
    const { connector, put, policyOf } = await setup();
    const res = await put(connector.id, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(await policyOf()).toEqual({});
  });

  test("tool names unknown to the tool cache are kept", async () => {
    const { store, connector, put, policyOf } = await setup();
    await store.connectors.update("org_a", connector.id, {
      tools: {
        fetchedAt: new Date().toISOString(),
        tools: [{ name: "search", inputSchema: { type: "object" } }],
      },
    });
    const tools = {
      search: "allow",
      gone_for_now: "block",
      "weird name/with.dots": "ask",
    } as const;
    const res = await put(connector.id, { tools });
    expect(res.status).toBe(200);
    expect(await policyOf()).toEqual({ tools });
  });

  test("leaves the connector's other columns alone", async () => {
    const { store, connector, put } = await setup();
    await put(connector.id, { default: "allow" });
    const after = await store.connectors.get("org_a", connector.id);
    expect(after).toMatchObject({
      slug: connector.slug,
      title: connector.title,
      url: connector.url,
      enabled: connector.enabled,
      headers: connector.headers,
      tools: connector.tools,
    });
  });

  describe("permissions", () => {
    test("a member is forbidden and the policy is unchanged", async () => {
      const { connector, put, policyOf } = await setup();
      const res = await put(connector.id, { default: "allow" }, "member");
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toEqual({
        code: "forbidden",
        message: "Not allowed: connector.manage",
        details: { action: "connector.manage" },
      });
      expect(await policyOf()).toEqual({ default: "ask", tools: { search: "allow" } });
    });

    test("a member gets forbidden for a missing id too, so ids are not probed", async () => {
      const { put } = await setup();
      expect((await put("con_missing", {}, "member")).status).toBe(403);
    });

    test("no context is unauthorized", async () => {
      const { connector, put } = await setup();
      expect((await put(connector.id, {}, "nobody")).status).toBe(401);
    });

    test("an unknown connector is not_found", async () => {
      const { put } = await setup();
      const res = await put("con_missing", {});
      expect(res.status).toBe(404);
      expect((await errorOf(res)).code).toBe("not_found");
    });

    test("another organization's connector is not_found and untouched", async () => {
      const { connector, put, policyOf } = await setup();
      const res = await put(connector.id, { default: "allow" }, "adminB");
      expect(res.status).toBe(404);
      expect(await policyOf()).toEqual({ default: "ask", tools: { search: "allow" } });
    });

    test("a host authorize override is asked once, with the connector", async () => {
      const authorize = vi.fn((ctx: Context) => ctx.role === "member");
      const { connector, put } = await setup({ authorize });
      expect((await put(connector.id, { default: "allow" }, "member")).status).toBe(200);
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(authorize).toHaveBeenCalledWith(users.member, "connector.manage", {
        type: "connector",
        id: connector.id,
      });
      expect((await put(connector.id, {}, "admin")).status).toBe(403);
    });

    test("a host that grants connector.manage per connector is honoured", async () => {
      const { store, connector, put } = await setup({
        authorize: (_ctx, action, resource) =>
          action === "connector.manage" &&
          resource?.type === "connector" &&
          resource.id === connector.id,
      });
      const other = await store.connectors.create(connectorRow({ slug: "linear" }));
      expect((await put(connector.id, { default: "allow" }, "member")).status).toBe(200);
      expect((await put(other.id, { default: "allow" }, "member")).status).toBe(403);
    });
  });

  describe("validation", () => {
    test.each<[string, unknown]>([
      ["an unknown default tier", { default: "deny" }],
      ["an unknown tool tier", { tools: { search: "maybe" } }],
      ["a null tool tier", { tools: { search: null } }],
      ["tools that is not an object", { tools: ["search"] }],
      ["an unknown gatewayAsk", { gatewayAsk: "show" }],
      ["an unknown key", { default: "allow", extra: true }],
      ["a body that is not an object", ["allow"]],
      ["an empty tool name", { tools: { "": "block" } }],
      ["a tool name with NUL", { tools: { "a\u0000b": "block" } }],
      ["a __proto__ tool name, whatever its value", { tools: { ["__proto__"]: "block" } }],
    ])("rejects %s", async (_, body) => {
      const { connector, put, policyOf } = await setup();
      const res = await put(connector.id, body);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe("validation");
      expect(await policyOf()).toEqual({ default: "ask", tools: { search: "allow" } });
    });

    test("issue paths point into the body", async () => {
      const { connector, put } = await setup();
      const error = await errorOf(await put(connector.id, { tools: { search: "maybe" } }));
      expect(error.details).toMatchObject({
        issues: [expect.objectContaining({ path: ["body", "tools", "search"] })],
      });
    });

    test("a __proto__ tool name in the raw JSON is rejected, not silently dropped", async () => {
      const { connector, put, policyOf } = await setup();
      for (const body of ['{"tools":{"__proto__":"block"}}', '{"tools":{"__proto__":"nope"}}']) {
        const res = await put(connector.id, body);
        expect(res.status).toBe(400);
        expect((await errorOf(res)).details).toMatchObject({
          issues: [expect.objectContaining({ path: ["body", "tools", "__proto__"] })],
        });
      }
      expect(await policyOf()).toEqual({ default: "ask", tools: { search: "allow" } });
    });

    test.each(["list", "hide"] as const)("accepts gatewayAsk %s", async (gatewayAsk) => {
      const { connector, put, policyOf } = await setup();
      expect((await put(connector.id, { gatewayAsk })).status).toBe(200);
      expect(await policyOf()).toEqual({ gatewayAsk });
    });
  });
});

describe("caps.api.connectors.setPolicy", () => {
  test("sets the policy for host server code", async () => {
    const { caps, connector, policyOf } = await setup();
    const policy: Policy = { tools: { search: "block" } };
    await expect(
      caps.api.connectors.setPolicy(users.admin as Context, { id: connector.id, policy }),
    ).resolves.toEqual(policy);
    expect(await policyOf()).toEqual(policy);
  });

  test("validates tiers and gatewayAsk itself, since it skips the handler", async () => {
    const { caps, connector, policyOf } = await setup();
    const bad = [
      { default: "deny" },
      { tools: { search: "nope" } },
      { gatewayAsk: "show" },
      { default: "allow", extra: 1 },
      null,
    ];
    for (const policy of bad) {
      const error = await caps.api.connectors
        .setPolicy(users.admin as Context, { id: connector.id, policy: policy as Policy })
        .catch((e: unknown) => e);
      expect(isPlugboardError(error) && error.code).toBe("validation");
    }
    const error = await caps.api.connectors
      .setPolicy(users.admin as Context, {
        id: connector.id,
        policy: { tools: { search: "nope" } } as unknown as Policy,
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      details: { issues: [expect.objectContaining({ path: ["policy", "tools", "search"] })] },
    });
    expect(await policyOf()).toEqual({ default: "ask", tools: { search: "allow" } });
  });

  test("stores a copy, not the caller's object", async () => {
    const { caps, connector, policyOf } = await setup();
    const policy: Policy = { tools: { search: "block" } };
    await caps.api.connectors.setPolicy(users.admin as Context, { id: connector.id, policy });
    (policy.tools as Record<string, string>).search = "allow";
    expect(await policyOf()).toEqual({ tools: { search: "block" } });
  });

  test("rejects input without a connector id as validation", async () => {
    const { caps } = await setup();
    for (const input of [null, {}, { id: 1, policy: {} }]) {
      const error = await caps.api.connectors
        .setPolicy(users.admin as Context, input as never)
        .catch((e: unknown) => e);
      expect(isPlugboardError(error) && error.code).toBe("validation");
    }
  });

  test("checks the role before the connector exists", async () => {
    const { caps } = await setup();
    const error = await caps.api.connectors
      .setPolicy(users.member as Context, { id: "con_missing", policy: {} })
      .catch((e: unknown) => e);
    expect(isPlugboardError(error) && error.code).toBe("forbidden");
  });
});
