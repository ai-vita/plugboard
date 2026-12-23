// Placeholder test for the crypto.ts stub (contracts.md §5). Its owner (#3) deletes this
// file when it fills the stub in, so no other issue touches it.

import { expect, test } from "vitest";
import { createCrypto } from "./crypto.ts";

const notYet = /not implemented yet/;

test("the crypto.ts stub is not implemented yet", async () => {
  expect(() => createCrypto(["s"])).toThrow(notYet);
});
