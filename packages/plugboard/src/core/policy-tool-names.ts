// Validation of the tool names that key `Policy.tools` (contracts.md §1, connections.md §3).
// Names are the server's own and are not checked against the tool cache, so a tool that disappears
// and comes back keeps its tier. Only names that cannot be stored or kept faithfully are rejected.

import { z } from "zod";

/**
 * A key of `Policy.tools`: non-empty and without NUL, which Postgres jsonb cannot store. Any other
 * server tool name is accepted, since MCP servers are not held to a name pattern.
 */
export const policyToolNameSchema = z
  .string()
  .min(1)
  .refine((name) => !name.includes("\u0000"), { message: "Tool name must not contain NUL" });

/**
 * Rejects an own `__proto__` key before `z.record` parses the object: zod's record skips that key
 * silently, so without this check an entry (whatever its value) would vanish and the request
 * would still succeed.
 */
export const noProtoKey = z.unknown().superRefine((value, ctx) => {
  if (typeof value === "object" && value !== null && Object.hasOwn(value, "__proto__")) {
    ctx.addIssue({
      code: "custom",
      path: ["__proto__"],
      message: "Tool name __proto__ is not supported",
    });
  }
});
