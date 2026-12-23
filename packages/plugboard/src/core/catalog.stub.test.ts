// Placeholder test for the catalog.ts stub (contracts.md §5). Its owner (#13) deletes this
// file when it fills the stub in, so no other issue touches it.

import { expect, test } from "vitest";
import { loadCatalog } from "./catalog.ts";
import type { ResolvedConfig } from "./config.ts";

const notYet = /not implemented yet/;

test("the catalog.ts stub is not implemented yet", async () => {
  expect(() => loadCatalog({} as ResolvedConfig)).toThrow(notYet);
});
