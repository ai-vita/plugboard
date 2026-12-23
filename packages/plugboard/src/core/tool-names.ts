// Tool names and connector slugs (contracts.md §3).

import { createHash } from "node:crypto";

const MAX_NAME = 64;
const HASHED_PREFIX = 57;

function sanitize(serverToolName: string): string {
  return serverToolName.replace(/[^A-Za-z0-9_-]/g, "_");
}

function hashed(slug: string, serverToolName: string, joined: string): string {
  const hash = createHash("sha256").update(`${slug}/${serverToolName}`).digest("hex").slice(0, 6);
  return `${joined.slice(0, HASHED_PREFIX)}_${hash}`;
}

/**
 * Steps 1–3: the name a model or gateway client sees for one tool, ignoring collisions.
 * `forceHash` applies step 3's suffix whatever the length (used for colliding names).
 */
export function exposedName(slug: string, serverToolName: string, forceHash = false): string {
  const joined = `${slug}_${sanitize(serverToolName)}`;
  return forceHash || joined.length > MAX_NAME ? hashed(slug, serverToolName, joined) : joined;
}

export interface ToolNameInput {
  slug: string;
  serverToolName: string;
}

/**
 * Step 4: names for every tool a runtime offers, in input order. When two different tools end
 * with the same name, both get the hash suffix; this repeats until no two differ only by
 * collision. The same (slug, tool) pair given twice is one tool and gets one name.
 */
export function exposedNames(tools: readonly ToolNameInput[]): string[] {
  const key = (t: ToolNameInput) => `${t.slug}\u0000${t.serverToolName}`;
  const forced = new Set<string>();
  for (;;) {
    const names = tools.map((t) => exposedName(t.slug, t.serverToolName, forced.has(key(t))));
    const owners = new Map<string, Set<string>>();
    tools.forEach((t, i) => {
      const name = names[i] as string;
      const set = owners.get(name) ?? new Set<string>();
      set.add(key(t));
      owners.set(name, set);
    });
    let changed = false;
    for (const set of owners.values()) {
      if (set.size < 2) continue;
      for (const k of set) {
        if (!forced.has(k)) {
          forced.add(k);
          changed = true;
        }
      }
    }
    // Every colliding tool is hashed already. Names can still repeat only when two tools'
    // 6-hex hash prefixes clash (with valid slugs, only within one connector); the caller keeps
    // the first and drops the rest with a warning, as for live-only tools (runtime.md §1).
    if (!changed) return names;
  }
}

/** Connector slugs: `^[a-z][a-z0-9-]{0,23}$`, unique per organization. */
export const SLUG_PATTERN = /^[a-z][a-z0-9-]{0,23}$/;
export const SLUG_MAX = 24;

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug);
}

/**
 * The default slug: the catalog id (catalog ids are slugs, contracts.md §1), otherwise the title
 * lowercased, runs of other characters replaced by one `-`, trimmed of `-`, prefixed with `c`
 * when it does not start with a letter, cut to 24 characters and trimmed again; `connector` if
 * empty.
 */
export function defaultSlug(input: { catalogId?: string | null; title: string }): string {
  if (input.catalogId && isValidSlug(input.catalogId)) return input.catalogId;
  let slug = input.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug === "") return "connector";
  if (!/^[a-z]/.test(slug)) slug = `c${slug}`;
  return slug.slice(0, SLUG_MAX).replace(/-+$/, "");
}

/** `base` when free, else `base` cut so that `-2`, `-3`, … fits in 24 characters. */
export function uniqueSlug(base: string, taken: ReadonlySet<string> | readonly string[]): string {
  const used = taken instanceof Set ? taken : new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}
