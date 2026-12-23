import { describe, expect, test } from "vitest";
import { PlugboardError } from "./errors.ts";
import {
  checkSkillFiles,
  parseSkillMd,
  pathClash,
  SKILL_LIMITS,
  type SkillFileInput,
  skillPathProblem,
} from "./skill-package.ts";

const text = (s: string) => new TextEncoder().encode(s);
const skillMd = (frontmatter: string, body = "\n# Body\n") => `---\n${frontmatter}\n---${body}`;

/** The thrown PlugboardError, so tests can check its code, details and issue paths. */
function thrown(fn: () => unknown): PlugboardError {
  try {
    fn();
  } catch (error) {
    if (error instanceof PlugboardError) return error;
    throw error;
  }
  throw new Error("expected a PlugboardError");
}

function issues(error: PlugboardError): { path: unknown[]; message: string }[] {
  return (error.details as { issues: { path: unknown[]; message: string }[] }).issues;
}

describe("parseSkillMd (skills.md §1)", () => {
  test("reads the known frontmatter fields", () => {
    const fm = parseSkillMd(
      skillMd(
        [
          "name: pdf-tools",
          "description: >-",
          "  Work with PDF files:",
          "  split, merge and fill.",
          "license: MIT",
          "compatibility: Needs Python 3",
          "metadata:",
          '  version: "1.0"',
          "  author: someone",
          "allowed-tools: Bash Read",
        ].join("\n"),
      ),
    );
    expect(fm).toEqual({
      name: "pdf-tools",
      description: "Work with PDF files: split, merge and fill.",
      license: "MIT",
      compatibility: "Needs Python 3",
      metadata: { version: "1.0", author: "someone" },
      "allowed-tools": "Bash Read",
    });
  });

  test("accepts a BOM, CRLF line ends, an empty body and bytes", () => {
    const raw = "\uFEFF---\r\nname: a\r\ndescription: b\r\n---";
    expect(parseSkillMd(raw)).toEqual({ name: "a", description: "b" });
    expect(parseSkillMd(text(raw))).toEqual({ name: "a", description: "b" });
  });

  test.each([
    ["Pdf-Tools", "lowercase"],
    ["pdf--tools", "lowercase"],
    ["-pdf", "lowercase"],
    ["pdf-", "lowercase"],
    ["pdf_tools", "lowercase"],
    ["a".repeat(65), "64"],
  ])("rejects the name %j", (name, message) => {
    const error = thrown(() => parseSkillMd(skillMd(`name: ${name}\ndescription: d`)));
    expect(error.code).toBe("validation");
    expect(issues(error)[0]?.path).toEqual(["content", "name"]);
    expect(issues(error)[0]?.message).toContain(message);
  });

  test("YAML 1.2 core schema: numbers are not strings, yes stays a string", () => {
    expect(parseSkillMd(skillMd("name: yes\ndescription: no")).name).toBe("yes");
    const error = thrown(() => parseSkillMd(skillMd("name: 123\ndescription: d")));
    expect(issues(error)[0]?.message).toBe("name must be a string");
    const meta = thrown(() =>
      parseSkillMd(skillMd("name: a\ndescription: d\nmetadata:\n  version: 1.0")),
    );
    expect(issues(meta)[0]?.path).toEqual(["content", "metadata", "version"]);
  });

  test.each([
    ["name: a", ["content", "description"]],
    ["description: d", ["content", "name"]],
    [`name: a\ndescription: ${"d".repeat(1025)}`, ["content", "description"]],
    ["name: a\ndescription: ''", ["content", "description"]],
    [`name: a\ndescription: d\ncompatibility: ${"c".repeat(501)}`, ["content", "compatibility"]],
    ["name: a\ndescription: d\nmetadata: just text", ["content", "metadata"]],
    ['name: a\ndescription: "nul \\0 here"', ["content", "description"]],
    ['name: a\ndescription: "lone \\uD800 surrogate"', ["content", "description"]],
    ['name: a\ndescription: "bell \\a here"', ["content", "description"]],
    ["name: a\ndescription: '   '", ["content", "description"]],
    ["name: a\ndescription: d\nmetadata:\n  __proto__: x", ["content", "metadata"]],
    ["name: a\ndescription: d\nmetadata:\n  ? [a, b]\n  : c", ["content", "metadata"]],
    ["name: a\ndescription: d\nmetadata:\n  k: a\n  k: b", ["content", "metadata", "k"]],
    ["name: a\ndescription: d\n1: x", ["content"]],
  ])("rejects %j", (frontmatter, path) => {
    const error = thrown(() => parseSkillMd(skillMd(frontmatter)));
    expect(error.code).toBe("validation");
    expect(issues(error)[0]?.path).toEqual(path);
  });

  test("unknown fields fail", () => {
    const error = thrown(() => parseSkillMd(skillMd("name: a\ndescription: d\nversion: 2")));
    expect(issues(error)[0]?.message).toBe("Unknown frontmatter fields: version");
  });

  test.each([
    ["no frontmatter", "# Just markdown"],
    ["unclosed frontmatter", "---\nname: a\ndescription: d\n"],
    ["text before the block", "intro\n---\nname: a\ndescription: d\n---\n"],
    ["a list", "---\n- a\n- b\n---\n"],
    ["an empty block", "---\n\n---\n"],
    ["invalid YAML", "---\nname: [a\ndescription: d\n---\n"],
    ["duplicate keys", "---\nname: a\nname: b\ndescription: d\n---\n"],
  ])("rejects %s", (_, raw) => {
    const error = thrown(() => parseSkillMd(raw, ["files", 0, "content"]));
    expect(error.code).toBe("validation");
    expect(issues(error)[0]?.path.slice(0, 3)).toEqual(["files", 0, "content"]);
  });

  test("rejects bytes that are not UTF-8", () => {
    const error = thrown(() => parseSkillMd(new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff])));
    expect(issues(error)[0]?.message).toBe("not UTF-8 text");
  });

  test("keeps multi-line descriptions", () => {
    const fm = parseSkillMd(skillMd("name: a\ndescription: |\n  line one\n  \tline two"));
    expect(fm.description).toBe("line one\n\tline two\n");
  });

  test("refuses a frontmatter block over 64 KB before parsing it", () => {
    const keys = Array.from({ length: 20_000 }, (_, i) => `  k${i}: v`).join("\n");
    const started = performance.now();
    const error = thrown(() =>
      parseSkillMd(skillMd(`name: a\ndescription: d\nmetadata:\n${keys}`)),
    );
    expect(performance.now() - started).toBeLessThan(200);
    expect(issues(error)[0]?.message).toBe("frontmatter is longer than 64 KB");
  });

  test("many keys or deep nesting within 64 KB parse quickly", () => {
    const keys = Array.from({ length: 6_000 }, (_, i) => `  k${i}: v`).join("\n");
    let started = performance.now();
    const fm = parseSkillMd(skillMd(`name: a\ndescription: d\nmetadata:\n${keys}`));
    expect(Object.keys(fm.metadata ?? {})).toHaveLength(6_000);
    expect(performance.now() - started).toBeLessThan(1_000);

    const deep = `${"[".repeat(30_000)}${"]".repeat(30_000)}`;
    started = performance.now();
    expect(thrown(() => parseSkillMd(skillMd(`name: a\ndescription: d\nx: ${deep}`))).code).toBe(
      "validation",
    );
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("limits YAML aliases", () => {
    const bomb = [
      "a: &a [x, x, x, x, x, x, x, x, x]",
      "b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]",
      "c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]",
      "name: n",
      "description: d",
    ].join("\n");
    expect(thrown(() => parseSkillMd(skillMd(bomb))).code).toBe("validation");
  });
});

describe("skill paths (skills.md §6)", () => {
  test.each([
    "SKILL.md",
    "references/guide.md",
    "assets/logo.svg",
    "scripts/run.py",
    "a b/ünïcode.md",
    "x".repeat(512),
  ])("allows %j", (path) => {
    expect(skillPathProblem(path)).toBeNull();
  });

  test.each([
    "",
    "/etc/passwd",
    "../x",
    "a/../b",
    "a/./b",
    "./SKILL.md",
    "a//b",
    "a/",
    "a\\b",
    "a\u0000b",
    "a\nb",
    "a\u007fb",
    "a\u0085b",
    "lone\uD800",
    "SKILL.md ",
    "dir /a.md",
    "x".repeat(513),
  ])("rejects %j", (path) => {
    expect(skillPathProblem(path)).not.toBeNull();
  });

  test("a file cannot also be a directory", () => {
    expect(pathClash("a", ["a/b.md"])).toBe("a/b.md");
    expect(pathClash("a/b.md/c", ["a/b.md"])).toBe("a/b.md");
    expect(pathClash("a/b.md", ["a/b.md", "a/c.md", "ab"])).toBeNull();
  });
});

describe("checkSkillFiles", () => {
  const md = (name = "pdf"): SkillFileInput => ({
    path: "SKILL.md",
    content: text(skillMd(`name: ${name}\ndescription: d`)),
  });
  const file = (path: string, size = 1): SkillFileInput => ({
    path,
    content: new Uint8Array(size),
  });

  test("returns the frontmatter and the total size", () => {
    const files = [md(), file("references/a.md", 10)];
    const total = (files[0]?.content.byteLength ?? 0) + 10;
    expect(checkSkillFiles(files)).toMatchObject({
      frontmatter: { name: "pdf" },
      sizeBytes: total,
    });
  });

  test("needs SKILL.md at the root", () => {
    const nested: SkillFileInput = { path: "pdf/SKILL.md", content: md().content };
    const error = thrown(() => checkSkillFiles([nested]));
    expect(error.code).toBe("validation");
    expect(error.message).toContain("SKILL.md at its root");
  });

  test("reports bad paths, duplicates and clashes at the file's index", () => {
    expect(issues(thrown(() => checkSkillFiles([md(), file("../x")])))[0]?.path).toEqual([
      "files",
      1,
      "path",
    ]);
    expect(issues(thrown(() => checkSkillFiles([md(), file("a"), file("a")])))[0]?.path).toEqual([
      "files",
      2,
      "path",
    ]);
    expect(thrown(() => checkSkillFiles([md(), file("a"), file("a/b")])).message).toContain(
      "cannot both exist",
    );
  });

  test("enforces the size and count limits with too_large", () => {
    const perFile = thrown(() => checkSkillFiles([md(), file("big", SKILL_LIMITS.fileBytes + 1)]));
    expect(perFile.code).toBe("too_large");
    expect(perFile.details).toEqual({ limit: 1_048_576 });

    const exactlyOneMb = checkSkillFiles([md(), file("max", SKILL_LIMITS.fileBytes)]);
    expect(exactlyOneMb.sizeBytes).toBeGreaterThan(SKILL_LIMITS.fileBytes);

    const sixMb = Array.from({ length: 6 }, (_, i) => file(`f${i}`, SKILL_LIMITS.fileBytes));
    const total = thrown(() => checkSkillFiles([md(), ...sixMb]));
    expect(total.code).toBe("too_large");
    expect(total.details).toEqual({ limit: 5 * 1_048_576 });

    const many = Array.from({ length: SKILL_LIMITS.files }, (_, i) => file(`f${i}`));
    const count = thrown(() => checkSkillFiles([md(), ...many]));
    expect(count.code).toBe("too_large");
    expect(count.details).toEqual({ limit: 500 });
    expect(() => checkSkillFiles([md(), ...many.slice(1)])).not.toThrow();
  });
});
