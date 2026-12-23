// Tests of the Drizzle store beyond the shared contract (contracts.md §4), run on every
// dialect by store.pg.test.ts and store.mysql.test.ts.

import { describe, expect, test } from "vitest";
import { isPlugboardError } from "../core/errors.ts";
import type { Store } from "../core/store.ts";
import { connectionRow, connectorRow } from "../core/testing/store-contract.ts";

export function runDrizzleStoreTests(makeStore: () => Promise<Store>): void {
  describe("drizzle store", () => {
    test("a conflict caught inside a transaction leaves the transaction usable", async () => {
      const store = await makeStore();
      await store.transaction(async (tx) => {
        await tx.connectors.create(connectorRow());
        const error = await tx.connectors.create(connectorRow()).catch((e: unknown) => e);
        expect(isPlugboardError(error) && error.code).toBe("conflict");
        await tx.connectors.create(connectorRow({ slug: "notion-2" }));
      });
      expect((await store.connectors.list("org_a")).map((c) => c.slug).sort()).toEqual([
        "notion",
        "notion-2",
      ]);
    });

    test("concurrent upsertPending calls for one owner return the same row", async () => {
      const store = await makeStore();
      const connector = await store.connectors.create(connectorRow());
      const rows = await Promise.all(
        Array.from({ length: 8 }, () =>
          store.connections.upsertPending(connectionRow(connector.id, { ownerUserId: "u1" })),
        ),
      );
      expect(new Set(rows.map((r) => r.id)).size).toBe(1);
      expect(await store.connections.listByConnector("org_a", connector.id)).toHaveLength(1);
    });

    test("concurrent upsertPending calls inside transactions return the same row", async () => {
      const store = await makeStore();
      const connector = await store.connectors.create(connectorRow());
      const rows = await Promise.all(
        Array.from({ length: 4 }, () =>
          store.transaction(async (tx) => {
            await tx.connectors.get("org_a", connector.id); // takes a snapshot first
            return tx.connections.upsertPending(connectionRow(connector.id, { ownerUserId: "u1" }));
          }),
        ),
      );
      expect(new Set(rows.map((r) => r.id)).size).toBe(1);
      expect(await store.connections.listByConnector("org_a", connector.id)).toHaveLength(1);
    });

    test("ids, slugs and names compare exactly, not by case", async () => {
      const store = await makeStore();
      const connector = await store.connectors.create(connectorRow());
      const lower = await store.connections.upsertPending(
        connectionRow(connector.id, { ownerUserId: "user_a" }),
      );
      const upper = await store.connections.upsertPending(
        connectionRow(connector.id, { ownerUserId: "USER_A" }),
      );
      expect(upper.id).not.toBe(lower.id);
      expect((await store.connections.find("org_a", connector.id, "User_A"))?.id).toBeUndefined();
      expect(await store.connectors.list("ORG_A")).toEqual([]);
      await store.skillFiles.write("skl_1", "a.md", new Uint8Array([1]));
      await store.skillFiles.write("skl_1", "A.md", new Uint8Array([2, 2]));
      expect(await store.skillFiles.list("skl_1")).toEqual([
        { path: "A.md", size: 2 },
        { path: "a.md", size: 1 },
      ]);
    });

    test("binary skill files of 1 MB round-trip", async () => {
      const store = await makeStore();
      const content = Uint8Array.from({ length: 1024 * 1024 }, (_, i) => (i * 31) % 256);
      await store.skillFiles.write("skl_1", "assets/big.bin", content);
      const read = await store.skillFiles.read("skl_1", "assets/big.bin");
      expect(read).toBeInstanceOf(Uint8Array);
      expect(read?.byteLength).toBe(content.byteLength);
      expect(Buffer.compare(Buffer.from(read ?? []), Buffer.from(content))).toBe(0);
    });
  });
}
