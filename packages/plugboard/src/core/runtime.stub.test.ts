// Placeholder test for the runtime.ts stub (contracts.md §5). Its owner (#9) deletes this
// file when it fills the stub in, so no other issue touches it.

import { expect, test } from "vitest";
import type { RuntimeDeps } from "./runtime.ts";
import { createRuntime } from "./runtime.ts";

const notYet = /not implemented yet/;

test("the runtime.ts stub is not implemented yet", async () => {
  expect(() => createRuntime({} as RuntimeDeps)).toThrow(notYet);
});
