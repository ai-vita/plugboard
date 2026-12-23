// Placeholder test for the checked-fetch.ts stub (contracts.md §5). Its owner (#5) deletes this
// file when it fills the stub in, so no other issue touches it.

import { expect, test } from "vitest";
import { assertAllowedUrl, createCheckedFetch, redact, validateReturnTo } from "./checked-fetch.ts";

const notYet = /not implemented yet/;

test("the checked-fetch.ts stub is not implemented yet", async () => {
  expect(() => createCheckedFetch({ allowPrivateNetwork: false })).toThrow(notYet);
  expect(() => assertAllowedUrl("https://x.example", { allowPrivateNetwork: false })).toThrow(
    notYet,
  );
  expect(() => validateReturnTo("/")).toThrow(notYet);
  expect(() => redact("https://x.example")).toThrow(notYet);
});
