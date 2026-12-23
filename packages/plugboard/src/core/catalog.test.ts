import { describe, expect, test } from "vitest";
import curatedEntries from "./catalog.json" with { type: "json" };
import { loadCatalog, mergeCatalog, parseCurated, searchCatalog } from "./catalog.ts";
import type { PlugboardConfig, ResolvedConfig } from "./config.ts";
import { createMemoryStore } from "./memory-store.ts";
import { plugboard } from "./plugboard.ts";
import { PlugboardConfigError } from "./resolve-config.ts";
import type { CatalogEntry } from "./types.ts";

// Fixture entries only: tests never depend on real catalog ids (#36 adds those).
const alpha: CatalogEntry = {
  id: "alpha",
  title: "Alpha Docs",
  description: "Pages and databases",
  url: "https://alpha.example/mcp",
  auth: "oauth",
  tags: ["docs", "wiki"],
};
const beta: CatalogEntry = {
  id: "beta",
  title: "Beta Tracker",
  description: "Issues and projects",
  url: "https://beta.example/mcp",
  auth: "headers",
  headers: [{ name: "Authorization", value: "Bearer {api_key}" }],
};
const gamma: CatalogEntry = {
  id: "gamma",
  title: "Gamma",
  description: "Payments",
  url: "https://gamma.example/mcp",
  auth: "none",
};
const curated = [alpha, beta];

function configError(fn: () => unknown): PlugboardConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PlugboardConfigError);
    return error as PlugboardConfigError;
  }
  throw new Error("expected a PlugboardConfigError");
}

describe("catalog.json", () => {
  test("is a valid curated catalog", () => {
    expect(() => parseCurated(curatedEntries)).not.toThrow();
  });

  test("loadCatalog returns the curated entries when the host adds nothing", () => {
    expect(loadCatalog({} as ResolvedConfig)).toEqual(parseCurated(curatedEntries));
  });
});

describe("parseCurated", () => {
  test("accepts valid entries", () => {
    expect(parseCurated(curated)).toEqual(curated);
  });

  test.each([
    ["a missing field", [{ ...alpha, title: undefined }]],
    ["an id that is not a slug", [{ ...alpha, id: "Alpha" }]],
    ["an unknown auth type", [{ ...alpha, auth: "basic" }]],
    ["an http URL", [{ ...alpha, url: "http://alpha.example/mcp" }]],
    ["an unknown key", [{ ...alpha, verified: true }]],
    ["a duplicate id", [alpha, { ...beta, id: "alpha" }]],
    ["something other than an array", { entries: [] }],
  ])("refuses %s", (_, input) => {
    expect(() => parseCurated(input)).toThrow(/Invalid catalog\.json/);
  });
});

describe("mergeCatalog", () => {
  test("keeps the curated order, then appends the host's entries in order", () => {
    expect(mergeCatalog(curated, { add: [gamma] }).map((e) => e.id)).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(mergeCatalog(curated, undefined)).toEqual(curated);
  });

  test("disable hides curated entries; unknown ids are ignored", () => {
    expect(mergeCatalog(curated, { disable: ["alpha", "removed-later"] })).toEqual([beta]);
  });

  test("override replaces the given fields of a curated entry", () => {
    const [first] = mergeCatalog(curated, {
      override: { alpha: { title: "Alpha (EU)", url: "https://eu.alpha.example/mcp" } },
    });
    expect(first).toEqual({ ...alpha, title: "Alpha (EU)", url: "https://eu.alpha.example/mcp" });
  });

  test("override may repeat the entry's own id", () => {
    const [first] = mergeCatalog(curated, { override: { alpha: { id: "alpha", title: "A" } } });
    expect(first?.title).toBe("A");
  });

  test("override of an unknown or disabled id is ignored", () => {
    expect(
      mergeCatalog(curated, {
        disable: ["beta"],
        override: { beta: { title: "B" }, "removed-later": { title: "X" } },
      }),
    ).toEqual([alpha]);
  });

  test("override cannot change the id", () => {
    const error = configError(() =>
      mergeCatalog(curated, { override: { alpha: { id: "alpha2" } } }),
    );
    expect(error.issues[0]?.path).toEqual(["catalog", "override", "alpha", "id"]);
  });

  test("override refuses keys that CatalogEntry does not have", () => {
    const error = configError(() =>
      mergeCatalog(curated, { override: { alpha: { titel: "A" } as never } }),
    );
    expect(error.issues).toMatchObject([
      { code: "unrecognized_keys", keys: ["titel"], path: ["catalog", "override", "alpha"] },
    ]);
  });

  test("an id change and an unknown key in one override are both reported", () => {
    const error = configError(() =>
      mergeCatalog(curated, { override: { alpha: { id: "other", titel: "A" } as never } }),
    );
    expect(error.issues.map((i) => i.path)).toEqual([
      ["catalog", "override", "alpha", "id"],
      ["catalog", "override", "alpha"],
    ]);
  });

  test("host URLs must be https unless private networks are allowed", () => {
    const http = "http://127.0.0.1:4000/mcp";
    const host = { override: { alpha: { url: http } }, add: [{ ...gamma, url: http }] };
    expect(configError(() => mergeCatalog(curated, host)).issues.map((i) => i.path)).toEqual([
      ["catalog", "override", "alpha", "url"],
      ["catalog", "add", 0, "url"],
    ]);
    expect(mergeCatalog(curated, host, { allowHttp: true }).map((e) => e.url)).toEqual([
      http,
      beta.url,
      http,
    ]);
  });

  test("the merged entry must be a valid CatalogEntry", () => {
    const error = configError(() =>
      mergeCatalog(curated, { override: { beta: { auth: "basic" as never } } }),
    );
    expect(error.issues[0]?.path).toEqual(["catalog", "override", "beta", "auth"]);
  });

  test("an added id cannot clash with a curated or another added entry", () => {
    expect(
      configError(() => mergeCatalog(curated, { add: [{ ...gamma, id: "beta" }] })).issues,
    ).toMatchObject([{ path: ["catalog", "add", 0, "id"] }]);
    expect(configError(() => mergeCatalog(curated, { add: [gamma, gamma] })).issues).toMatchObject([
      { path: ["catalog", "add", 1, "id"] },
    ]);
  });

  test("an added entry may replace a disabled curated one", () => {
    const replacement = { ...gamma, id: "alpha" };
    expect(mergeCatalog(curated, { disable: ["alpha"], add: [replacement] })).toEqual([
      beta,
      replacement,
    ]);
  });

  test("every problem is reported at once", () => {
    const error = configError(() =>
      mergeCatalog(curated, {
        override: { alpha: { id: "other" }, beta: { url: "not a url" } },
        add: [{ ...gamma, id: "beta" }],
      }),
    );
    expect(error.issues.map((i) => i.path.slice(0, 3))).toEqual([
      ["catalog", "override", "alpha"],
      ["catalog", "override", "beta"],
      ["catalog", "add", 0],
    ]);
  });

  test("the result is frozen and shares nothing with its inputs", () => {
    const add = [{ ...gamma, tags: ["pay"] }];
    const merged = mergeCatalog(curated, { add });
    expect(Object.isFrozen(merged)).toBe(true);
    expect(Object.isFrozen(merged[1]?.headers?.[0])).toBe(true);
    expect(Object.isFrozen(merged[2]?.tags)).toBe(true);
    expect(() => (merged as CatalogEntry[]).push(gamma)).toThrow(TypeError);
    // The host's own objects stay mutable.
    add[0]?.tags.push("billing");
    expect(merged[2]?.tags).toEqual(["pay"]);
    expect(Object.isFrozen(alpha)).toBe(false);
  });
});

describe("searchCatalog", () => {
  const entries = [alpha, beta, gamma];
  const ids = (q?: string) => searchCatalog(entries, q).map((e) => e.id);

  test("an empty or absent query returns every entry, in order", () => {
    expect(ids()).toEqual(["alpha", "beta", "gamma"]);
    expect(ids("")).toEqual(["alpha", "beta", "gamma"]);
    expect(ids("   ")).toEqual(["alpha", "beta", "gamma"]);
  });

  test("matches the id, title, description and tags, ignoring case", () => {
    expect(ids("BETA")).toEqual(["beta"]);
    expect(ids("tracker")).toEqual(["beta"]);
    expect(ids("payments")).toEqual(["gamma"]);
    expect(ids("wiki")).toEqual(["alpha"]);
    expect(ids("a")).toEqual(["alpha", "beta", "gamma"]);
  });

  test("every term must match", () => {
    expect(ids("docs pages")).toEqual(["alpha"]);
    expect(ids("docs  issues")).toEqual([]);
  });

  test("does not match the URL", () => {
    expect(ids("example")).toEqual([]);
  });
});

describe("plugboard()", () => {
  const config = (catalog: PlugboardConfig["catalog"]): PlugboardConfig => ({
    baseURL: "https://app.example.com",
    secret: "s".repeat(32),
    store: createMemoryStore(),
    getContext: async () => null,
    catalog,
  });

  test("an invalid config.catalog fails at startup", () => {
    // catalog.json may be empty, so the clash is between two added entries.
    expect(() => plugboard(config({ add: [gamma, gamma] }))).toThrow(PlugboardConfigError);
  });

  test("an added entry with a key CatalogEntry does not have fails at startup", () => {
    const error = configError(() =>
      plugboard(config({ add: [{ ...gamma, requiresPreregistredClient: true } as never] })),
    );
    expect(error.issues).toMatchObject([
      {
        code: "unrecognized_keys",
        keys: ["requiresPreregistredClient"],
        path: ["catalog", "add", 0],
      },
    ]);
  });

  test("an invalid nested field of an added entry names its path", () => {
    const error = configError(() =>
      plugboard(config({ add: [{ ...beta, headers: [{ name: "" }] }] })),
    );
    expect(error.issues[0]?.path).toEqual(["catalog", "add", 0, "headers", 0, "name"]);
  });
});
