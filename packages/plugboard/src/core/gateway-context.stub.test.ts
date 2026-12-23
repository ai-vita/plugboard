// Placeholder test for the gateway-context.ts stub (contracts.md §5). Its owner (#23) deletes this
// file when it fills the stub in, so no other issue touches it.

import { expect, test } from "vitest";
import { resolveGatewayContext } from "./gateway-context.ts";
import type { ModuleDeps } from "./module.ts";

const notYet = /not implemented yet/;

test("the gateway-context.ts stub is not implemented yet", async () => {
  await expect(
    resolveGatewayContext(new Request("https://x.example"), {} as ModuleDeps),
  ).rejects.toThrow(notYet);
});
