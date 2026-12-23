import { describe, expect, test, vi } from "vitest";
import { createMemoryStore } from "./memory-store.ts";
import { connectorRow } from "./testing/store-contract.ts";
import { updateToolCache } from "./tool-cache.ts";
import type { ToolDef } from "./types.ts";

const a: ToolDef = {
  name: "a_tool",
  inputSchema: { type: "object" },
  annotations: { readOnlyHint: true },
};
const b: ToolDef = {
  name: "b_tool",
  description: "B",
  inputSchema: { type: "object", properties: {} },
};

async function setup() {
  const store = createMemoryStore();
  const connector = await store.connectors.create(connectorRow({ orgId: "org_a" }));
  return { store, connector };
}

describe("updateToolCache", () => {
  test("writes the first listing sorted by name", async () => {
    const { store, connector } = await setup();
    await updateToolCache(store, "org_a", connector.id, [b, a]);
    const row = await store.connectors.get("org_a", connector.id);
    expect(row?.tools?.tools).toEqual([a, b]);
    expect(Date.parse(row?.tools?.fetchedAt ?? "")).not.toBeNaN();
  });

  test("does not rewrite the row when only the order or key order differs", async () => {
    const { store, connector } = await setup();
    await updateToolCache(store, "org_a", connector.id, [a, b]);
    const update = vi.spyOn(store.connectors, "update");
    const reordered: ToolDef = {
      inputSchema: { properties: {}, type: "object" },
      description: "B",
      name: "b_tool",
    };
    await updateToolCache(store, "org_a", connector.id, [reordered, a]);
    expect(update).not.toHaveBeenCalled();
  });

  test("replaces the cache when the list changed", async () => {
    const { store, connector } = await setup();
    await updateToolCache(store, "org_a", connector.id, [a, b]);
    const changed = { ...a, description: "now described" };
    await updateToolCache(store, "org_a", connector.id, [changed]);
    expect((await store.connectors.get("org_a", connector.id))?.tools?.tools).toEqual([changed]);
  });

  test("throws not_found for a connector of another organization", async () => {
    const { store, connector } = await setup();
    await expect(updateToolCache(store, "org_b", connector.id, [a])).rejects.toMatchObject({
      code: "not_found",
    });
    expect((await store.connectors.get("org_a", connector.id))?.tools).toBeNull();
  });
});
