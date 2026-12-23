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

test("outer calls wait for a running transaction, so its rollback loses none of them", async () => {
  const store = createMemoryStore();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tx = store.transaction(async (t) => {
    await t.connectors.create(connectorRow({ slug: "inside" }));
    await gate;
    throw new Error("rollback");
  });
  const outside = store.connectors.create(connectorRow({ slug: "outside" }));
  const seen = store.connectors.list("org_a");
  release();
  await expect(tx).rejects.toThrow("rollback");
  await outside;
  // The read waited for the transaction, so it never saw the rolled-back row.
  expect((await seen).map((c) => c.slug)).toEqual(["outside"]);
  expect((await store.connectors.list("org_a")).map((c) => c.slug)).toEqual(["outside"]);
});

test("transactions run one at a time", async () => {
  const store = createMemoryStore();
  const order: string[] = [];
  await Promise.all(
    ["a", "b", "c"].map((name) =>
      store.transaction(async () => {
        order.push(`${name}:start`);
        await new Promise((r) => setTimeout(r, 5));
        order.push(`${name}:end`);
      }),
    ),
  );
  expect(order).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
});
