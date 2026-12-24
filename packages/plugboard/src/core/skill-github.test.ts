import { describe, expect, test } from "vitest";
import { type GitHubInput, parseGitHubInput } from "./skill-github.ts";

describe("parseGitHubInput", () => {
  test.each<[GitHubInput, object]>([
    [{ repo: "o/r" }, { repo: "o/r", ref: "HEAD", path: "" }],
    [
      { repo: "o/r.js", path: "skills/pdf/", ref: "feature/x" },
      { repo: "o/r.js", ref: "feature/x", path: "skills/pdf" },
    ],
    [
      { repo: "o/r", skill: "pdf" },
      { repo: "o/r", ref: "HEAD", path: "", skill: "pdf" },
    ],
    [{ url: "https://github.com/o/r" }, { repo: "o/r", ref: "HEAD", path: "" }],
    [{ url: "https://github.com/o/r.git" }, { repo: "o/r", ref: "HEAD", path: "" }],
    [{ url: "https://github.com/o/r/tree/v1.0/" }, { repo: "o/r", ref: "v1.0", path: "" }],
    [
      { url: "https://github.com/o/r/tree/main/skills/my%20skill?tab=readme#x" },
      { repo: "o/r", ref: "main", path: "skills/my skill" },
    ],
  ])("%o", (input, expected) => {
    expect(parseGitHubInput(input)).toEqual(expected);
  });

  test.each<[GitHubInput, string]>([
    [{ repo: "../.." }, "repo"],
    [{ repo: "o/.." }, "repo"],
    [{ repo: "./r" }, "repo"],
    [{ repo: "o/r/x" }, "repo"],
    [{ repo: "o/r?x" }, "repo"],
    [{ repo: `o/${"r".repeat(101)}` }, "repo"],
    [{ repo: "o/r", path: "../x" }, "path"],
    [{ repo: "o/r", path: "/x" }, "path"],
    [{ repo: "o/r", path: "a//b" }, "path"],
    [{ repo: "o/r", ref: "" }, "ref"],
    [{ repo: "o/r", ref: ".." }, "ref"],
    [{ repo: "o/r", ref: "a/../b" }, "ref"],
    [{ repo: "o/r", ref: "main~1" }, "ref"],
    [{ repo: "o/r", ref: "a b" }, "ref"],
    [{ repo: "o/r", ref: "a\nb" }, "ref"],
    [{ repo: "o/r", ref: "r".repeat(256) }, "ref"],
    [{ repo: "o/r", path: "a", skill: "b" }, "skill"],
    [{ url: "https://github.com/o" }, "url"],
    [{ url: "https://github.com/" }, "url"],
    [{ url: "http://github.com/o/r" }, "url"],
    [{ url: "https://github.com.evil.example/o/r" }, "url"],
    [{ url: "https://user:pw@github.com/o/r" }, "url"],
    [{ url: "https://github.com:8443/o/r" }, "url"],
    [{ url: "https://github.com/o/r/blob/main/SKILL.md" }, "url"],
    [{ url: "https://github.com/o/r/tree" }, "url"],
    [{ url: "https://github.com/o/r/tree/main/a%2F..%2F..%2Fb" }, "url"],
    [{ url: "https://github.com/o/r/tree/%E0%A4%A" }, "url"],
    [{ url: "not a url" }, "url"],
  ])("refuses %o", (input, field) => {
    expect(() => parseGitHubInput(input)).toThrow(
      expect.objectContaining({
        code: "validation",
        details: { issues: [expect.objectContaining({ path: [field] })] },
      }),
    );
  });
});
