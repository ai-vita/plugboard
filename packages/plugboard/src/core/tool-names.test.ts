import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  defaultSlug,
  exposedName,
  exposedNames,
  isValidSlug,
  SLUG_MAX,
  uniqueSlug,
} from "./tool-names.ts";

const hash6 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 6);

describe("exposedName", () => {
  test("joins the slug and the tool name", () => {
    expect(exposedName("notion", "search")).toBe("notion_search");
    expect(exposedName("linear", "create_issue-v2")).toBe("linear_create_issue-v2");
  });

  test("replaces characters outside [A-Za-z0-9_-] with _", () => {
    expect(exposedName("gh", "repos.list/all ✓")).toBe("gh_repos_list_all__");
  });

  test("keeps names of exactly 64 characters", () => {
    const tool = "t".repeat(64 - "notion_".length);
    expect(exposedName("notion", tool)).toHaveLength(64);
    expect(exposedName("notion", tool)).toBe(`notion_${tool}`);
  });

  test("truncates to 57 characters plus _ and the hash of the unsanitized slug/name", () => {
    const tool = `${"a".repeat(70)}.x`;
    const name = exposedName("notion", tool);
    expect(name).toHaveLength(64);
    expect(name).toBe(`notion_${"a".repeat(50)}_${hash6(`notion/${tool}`)}`);
  });

  test("forceHash adds the suffix to a short name", () => {
    expect(exposedName("a", "b.c", true)).toBe(`a_b_c_${hash6("a/b.c")}`);
  });
});

describe("exposedNames", () => {
  test("leaves names that do not collide", () => {
    expect(
      exposedNames([
        { slug: "notion", serverToolName: "search" },
        { slug: "linear", serverToolName: "search" },
      ]),
    ).toEqual(["notion_search", "linear_search"]);
  });

  test("hashes both tools when sanitizing makes them collide", () => {
    const names = exposedNames([
      { slug: "gh", serverToolName: "a.b" },
      { slug: "gh", serverToolName: "a_b" },
      { slug: "gh", serverToolName: "c" },
    ]);
    expect(names).toEqual([`gh_a_b_${hash6("gh/a.b")}`, `gh_a_b_${hash6("gh/a_b")}`, "gh_c"]);
  });

  test("hashes both when a slug boundary makes them collide", () => {
    const names = exposedNames([
      { slug: "a", serverToolName: "b_c" },
      { slug: "a-b", serverToolName: "c" },
      { slug: "a_b", serverToolName: "c" },
    ]);
    expect(names[1]).toBe("a-b_c");
    expect(names[0]).toBe(`a_b_c_${hash6("a/b_c")}`);
    expect(names[2]).toBe(`a_b_c_${hash6("a_b/c")}`);
  });

  test("hashes long names that truncate to the same prefix", () => {
    const long = "x".repeat(80);
    const names = exposedNames([
      { slug: "s", serverToolName: `${long}1` },
      { slug: "s", serverToolName: `${long}2` },
    ]);
    expect(names[0]).not.toBe(names[1]);
    for (const n of names) expect(n).toHaveLength(64);
  });

  test("hashes a plain name that equals another tool's hashed name", () => {
    const long = `${"y".repeat(80)}`;
    const hashedName = exposedName("s", long);
    const tool = hashedName.slice("s_".length);
    const names = exposedNames([
      { slug: "s", serverToolName: long },
      { slug: "s", serverToolName: tool },
    ]);
    expect(new Set(names).size).toBe(2);
  });

  test("gives the same pair the same name", () => {
    expect(
      exposedNames([
        { slug: "n", serverToolName: "t" },
        { slug: "n", serverToolName: "t" },
      ]),
    ).toEqual(["n_t", "n_t"]);
  });

  test("names are unique and at most 64 characters", () => {
    const tools = Array.from({ length: 200 }, (_, i) => ({
      slug: `c${i % 7}`,
      serverToolName: `${i % 3 ? "tool.name" : "tool_name"}${i % 11}${"z".repeat(i % 70)}`,
    }));
    const names = exposedNames(tools);
    const distinct = new Set(tools.map((t) => `${t.slug}/${t.serverToolName}`));
    expect(new Set(names).size).toBe(distinct.size);
    for (const n of names) {
      expect(n.length).toBeLessThanOrEqual(64);
      expect(n).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });
});

describe("slugs", () => {
  test("isValidSlug follows ^[a-z][a-z0-9-]{0,23}$", () => {
    expect(isValidSlug("notion")).toBe(true);
    expect(isValidSlug("a")).toBe(true);
    expect(isValidSlug("a".repeat(24))).toBe(true);
    expect(isValidSlug("a".repeat(25))).toBe(false);
    expect(isValidSlug("1abc")).toBe(false);
    expect(isValidSlug("Notion")).toBe(false);
    expect(isValidSlug("no_tion")).toBe(false);
    expect(isValidSlug("")).toBe(false);
  });

  test("defaultSlug uses the catalog id", () => {
    expect(defaultSlug({ catalogId: "linear", title: "Linear MCP" })).toBe("linear");
  });

  test("defaultSlug derives from the title", () => {
    expect(defaultSlug({ title: "Atlassian Rovo (Jira & Confluence)" })).toBe(
      "atlassian-rovo-jira-conf",
    );
    expect(defaultSlug({ title: "  --Hello, World!--  " })).toBe("hello-world");
    expect(defaultSlug({ title: "123 Tools" })).toBe("c123-tools");
    expect(defaultSlug({ title: "Café Ünïcode" })).toBe("caf-n-code");
    expect(defaultSlug({ title: "!!!" })).toBe("connector");
    expect(defaultSlug({ title: "" })).toBe("connector");
  });

  test("defaultSlug never ends with - after cutting", () => {
    const slug = defaultSlug({ title: "abcdefghijklmnopqrstuvw xyz" });
    expect(slug).toBe("abcdefghijklmnopqrstuvw");
    expect(isValidSlug(slug)).toBe(true);
  });

  test("defaultSlug falls back to the title rule for an invalid catalog id", () => {
    expect(defaultSlug({ catalogId: "Google Drive", title: "x" })).toBe("google-drive");
  });

  test("uniqueSlug appends -2, -3, … within 24 characters", () => {
    expect(uniqueSlug("notion", [])).toBe("notion");
    expect(uniqueSlug("notion", ["notion"])).toBe("notion-2");
    expect(uniqueSlug("notion", new Set(["notion", "notion-2"]))).toBe("notion-3");
    const long = "a".repeat(SLUG_MAX);
    expect(uniqueSlug(long, [long])).toBe(`${"a".repeat(22)}-2`);
    const taken = [long, ...Array.from({ length: 8 }, (_, i) => `${"a".repeat(22)}-${i + 2}`)];
    expect(uniqueSlug(long, taken)).toBe(`${"a".repeat(21)}-10`);
    for (const s of [uniqueSlug(long, [long]), uniqueSlug(long, taken)]) {
      expect(isValidSlug(s)).toBe(true);
    }
  });
});
