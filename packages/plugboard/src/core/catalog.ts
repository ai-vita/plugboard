// Owner: the catalog issue (#13). Curated entries plus the host's add, override and disable
// (catalog.md §1.3).

import { z } from "zod";
import curatedEntries from "./catalog.json" with { type: "json" };
import type { PlugboardConfig, ResolvedConfig } from "./config.ts";
import { PlugboardConfigError } from "./resolve-config.ts";
import { catalogEntrySchema } from "./schemas.ts";
import type { CatalogEntry } from "./types.ts";

type Issue = z.core.$ZodIssue;

/** Every key of `CatalogEntry`, so a misspelt override key is refused instead of ignored. */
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
 * The curated entries of `catalog.json` merged with `config.catalog`, frozen. `plugboard()` calls
 * it once at startup, so an invalid `config.catalog` throws `PlugboardConfigError` there.
 */
export function loadCatalog(config: ResolvedConfig): readonly CatalogEntry[] {
  return mergeCatalog(parseCurated(curatedEntries), config.catalog);
}

/**
 * Checks the bundled entries: each a valid `CatalogEntry` with an https URL (catalog.md §1), ids
 * unique. A failure is a bug in the package, not in the host's config, so it is a plain Error.
 */
export function parseCurated(input: unknown): CatalogEntry[] {
  const curatedSchema = z
    .array(
      catalogEntrySchema.refine((e) => e.url.startsWith("https://"), {
        message: "curated entries need an https URL",
        path: ["url"],
      }),
    )
    .superRefine((entries, ctx) => {
      for (const i of duplicateIndexes(entries.map((e) => e.id))) {
        ctx.addIssue({ code: "custom", message: "duplicate catalog id", path: [i, "id"] });
      }
    });
  const parsed = curatedSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid catalog.json:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/**
 * The merge rules of catalog.md §1.3: drop disabled curated entries, apply overrides to the
 * remaining curated entries, then append the host's own entries. Unknown ids in `disable` and
 * `override` are ignored, so a host config keeps working when a release removes an entry.
 */
export function mergeCatalog(
  curated: readonly CatalogEntry[],
  hostConfig: PlugboardConfig["catalog"],
): readonly CatalogEntry[] {
  const { add = [], override = {}, disable = [] } = hostConfig ?? {};
  const disabled = new Set(disable);
  const issues: Issue[] = [];
  const entries: CatalogEntry[] = [];

  for (const entry of curated) {
    if (disabled.has(entry.id)) continue;
    const patch = Object.hasOwn(override, entry.id) ? override[entry.id] : undefined;
    if (!patch) {
      entries.push(entry);
      continue;
    }
    const path = ["catalog", "override", entry.id];
    if (patch.id !== undefined && patch.id !== entry.id) {
      issues.push({
        code: "custom",
        path: [...path, "id"],
        message: "an override cannot change the entry id; disable it and add a new entry",
        input: patch.id,
      });
      continue;
    }
    const unknownKeys = Object.keys(patch).filter((k) => !Object.hasOwn(ENTRY_KEYS, k));
    if (unknownKeys.length > 0) {
      issues.push({
        code: "unrecognized_keys",
        keys: unknownKeys,
        path,
        message: `unknown catalog entry keys: ${unknownKeys.join(", ")}`,
        input: patch,
      });
      continue;
    }
    const merged = catalogEntrySchema.safeParse({ ...entry, ...patch, id: entry.id });
    if (merged.success) entries.push(merged.data);
    else issues.push(...merged.error.issues.map((i) => ({ ...i, path: [...path, ...i.path] })));
  }

  // Every curated id that is not disabled, even one whose override failed above.
  const taken = new Set(curated.filter((e) => !disabled.has(e.id)).map((e) => e.id));
  add.forEach((entry, i) => {
    if (taken.has(entry.id)) {
      issues.push({
        code: "custom",
        path: ["catalog", "add", i, "id"],
        message: `catalog id "${entry.id}" is already taken; use override, or disable the curated entry first`,
        input: entry.id,
      });
      return;
    }
    taken.add(entry.id);
    entries.push(entry);
  });

  if (issues.length > 0) throw new PlugboardConfigError(issues);
  return deepFreeze(entries.map((e) => structuredClone(e)));
}

/**
 * `GET /catalog?q`: entries whose id, title, description or tags contain every
 * whitespace-separated term of `q`, ignoring case. An empty or absent `q` returns every entry.
 * The catalog's order is kept.
 */
export function searchCatalog(
  entries: readonly CatalogEntry[],
  q: string | undefined,
): CatalogEntry[] {
  const terms = (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...entries];
  return entries.filter((e) => {
    const text = [e.id, e.title, e.description, ...(e.tags ?? [])].join("\n").toLowerCase();
    return terms.every((t) => text.includes(t));
  });
}

function duplicateIndexes(ids: string[]): number[] {
  const seen = new Set<string>();
  return ids.flatMap((id, i) => {
    if (seen.has(id)) return [i];
    seen.add(id);
    return [];
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
