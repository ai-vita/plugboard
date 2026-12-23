// Placeholder test for the tool-cache.ts stub (contracts.md §5). Its owner (#6) deletes this
// file when it fills the stub in, so no other issue touches it.

import { expect, test } from "vitest";
import { createMemoryStore } from "./memory-store.ts";
import { updateToolCache } from "./tool-cache.ts";

const notYet = /not implemented yet/;

test("the tool-cache.ts stub is not implemented yet", async () => {
  await expect(updateToolCache(createMemoryStore(), "o", "c", [])).rejects.toThrow(notYet);
});
