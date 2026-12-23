import { expect, test } from "vitest";
import { createMemoryStore } from "./memory-store.ts";
import { connectorRow, runStoreContractTests } from "./testing/store-contract.ts";

runStoreContractTests(() => createMemoryStore());

test("returns copies, so callers cannot change stored rows", async () => {
  const store = createMemoryStore();
  const c = await store.connectors.create(connectorRow());
  c.title = "changed";
  c.policy.default = "block";
  const stored = await store.connectors.get(c.orgId, c.id);
  expect(stored?.title).toBe("Notion");
  expect(stored?.policy).toEqual({});
});
