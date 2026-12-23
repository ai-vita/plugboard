// Owner: the catalog issue (#13). The strict CatalogEntry check for entries that people write by
// hand (catalog.json and config.catalog), kept apart from catalog.ts so resolve-config.ts can use
// it without an import cycle.

import { z } from "zod";
import { catalogEntrySchema } from "./schemas.ts";
import type { CatalogEntry } from "./types.ts";

/** Every key of `CatalogEntry`; the Record type makes the compiler keep it complete. */
const ENTRY_KEYS: Record<keyof CatalogEntry, true> = {
  id: true,
  title: true,
  description: true,
  url: true,
  iconUrl: true,
  homepage: true,
  auth: true,
  headers: true,
  requiresPreregisteredClient: true,
  sharing: true,
  tags: true,
};

/**
 * `catalogEntrySchema`, but a key that `CatalogEntry` does not have is refused instead of
 * dropped, so a misspelt field fails at startup (catalog.md §1.3). The shared schema stays
 * stripping because it also parses API responses, where unknown keys must just be left out.
 */
export const strictCatalogEntrySchema: z.ZodType<CatalogEntry, unknown> = z
  .looseObject({})
  .transform((input, ctx) => {
    const unknownKeys = Object.keys(input).filter((k) => !Object.hasOwn(ENTRY_KEYS, k));
    if (unknownKeys.length > 0) {
      ctx.addIssue({
        code: "unrecognized_keys",
        keys: unknownKeys,
        input,
        message: `unknown catalog entry keys: ${unknownKeys.join(", ")}`,
      });
    }
    const parsed = catalogEntrySchema.safeParse(input);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.message, input });
      }
      return z.NEVER;
    }
    return unknownKeys.length > 0 ? z.NEVER : parsed.data;
  });
