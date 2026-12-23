import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { type GitHubFixture, startGitHubFixture } from "./github.ts";

let fixture: GitHubFixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});

const skill = "---\nname: pdf\ndescription: Reads PDFs.\n---\n# PDF\n";

/** Lists a .tar.gz with the system tar, as `type path` lines. */
function list(archive: Uint8Array): string[] {
  return execFileSync("tar", ["-tvzf", "-"], { input: archive, stdio: ["pipe", "pipe", "ignore"] })
    .toString()
    .trim()
    .split("\n")
    .map((line) => {
      const fields = line.split(/\s+/);
      return `${fields[0]?.[0]} ${fields.slice(5).join(" ")}`;
    });
}

async function start(): Promise<GitHubFixture> {
  fixture = await startGitHubFixture({
    repos: {
      "acme/skills": {
        refs: {
          main: [
            { path: "README.md", content: "# Skills" },
            { path: "skills/pdf/SKILL.md", content: skill },
            { path: "skills/pdf/references/forms.md", content: "forms" },
          ],
          "release/v1": [{ path: "skills/pdf/SKILL.md", content: skill }],
        },
      },
    },
  });
  return fixture;
}

describe("startGitHubFixture", () => {
  it("resolves refs to commits through the commits API", async () => {
    const gh = await start();
    const main = gh.commitOf("acme/skills", "main");
    expect(main).toMatch(/^[0-9a-f]{40}$/);

    const sha = await fetch(`${gh.apiUrl}/repos/acme/skills/commits/main`, {
      headers: { accept: "application/vnd.github.sha", authorization: "Bearer gh-token" },
    });
    expect(sha.status).toBe(200);
    expect(await sha.text()).toBe(main);
    expect(gh.requests.at(-1)).toMatchObject({
      method: "GET",
      path: "/api/repos/acme/skills/commits/main",
      headers: expect.objectContaining({ authorization: "Bearer gh-token" }),
    });

    const asJson = await (await fetch(`${gh.apiUrl}/repos/acme/skills/commits/HEAD`)).json();
    expect(asJson.sha).toBe(main);

    const slashRef = await fetch(`${gh.apiUrl}/repos/acme/skills/commits/release%2Fv1`, {
      headers: { accept: "application/vnd.github.sha" },
    });
    expect(await slashRef.text()).toBe(gh.commitOf("acme/skills", "release/v1"));
    const byPrefix = await fetch(`${gh.apiUrl}/repos/acme/skills/commits/${main.slice(0, 7)}`, {
      headers: { accept: "application/vnd.github.sha" },
    });
    expect(await byPrefix.text()).toBe(main);
  });

  it("answers 422 for an unknown ref and 404 for an unknown repo", async () => {
    const gh = await start();
    expect((await fetch(`${gh.apiUrl}/repos/acme/skills/commits/nope`)).status).toBe(422);
    expect((await fetch(`${gh.apiUrl}/repos/acme/other/commits/main`)).status).toBe(404);
    expect((await fetch(`${gh.codeloadUrl}/acme/other/tar.gz/main`)).status).toBe(404);
  });

  it("serves a tarball for a commit with GitHub's layout", async () => {
    const gh = await start();
    const commit = gh.commitOf("acme/skills", "main");
    const response = await fetch(`${gh.codeloadUrl}/acme/skills/tar.gz/${commit}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-gzip");
    const archive = new Uint8Array(await response.arrayBuffer());

    const top = `skills-${commit}`;
    // GNU tar reads the pax global header without listing it; check it in the raw bytes.
    const raw = gunzipSync(archive);
    expect(raw.subarray(0, 17).toString()).toBe("pax_global_header");
    expect(String.fromCharCode(raw[156] as number)).toBe("g");
    expect(raw.subarray(512, 1024).toString()).toContain(`comment=${commit}\n`);
    expect(list(archive)).toEqual([
      `d ${top}/`,
      `- ${top}/README.md`,
      `d ${top}/skills/`,
      `d ${top}/skills/pdf/`,
      `- ${top}/skills/pdf/SKILL.md`,
      `d ${top}/skills/pdf/references/`,
      `- ${top}/skills/pdf/references/forms.md`,
    ]);

    const dir = mkdtempSync(join(tmpdir(), "fixture-tar-"));
    try {
      execFileSync("tar", ["-xzf", "-", "-C", dir], {
        input: archive,
        stdio: ["pipe", "pipe", "ignore"],
      });
      expect(readFileSync(join(dir, top, "skills/pdf/SKILL.md"), "utf8")).toBe(skill);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("moves a ref to a new commit with setRef", async () => {
    const gh = await start();
    const before = gh.commitOf("acme/skills", "main");
    const after = gh.setRef("acme/skills", "main", [
      { path: "skills/pdf/SKILL.md", content: `${skill}\nUpdated.\n` },
    ]);
    expect(after).not.toBe(before);
    expect(gh.commitOf("acme/skills", "main")).toBe(after);
    // The old commit stays downloadable, like on GitHub.
    expect((await fetch(`${gh.codeloadUrl}/acme/skills/tar.gz/${before}`)).status).toBe(200);
  });

  it("builds hostile archives for extraction tests", async () => {
    const gh = await start();
    const commit = gh.setRef("evil/skills", "main", [
      { path: "SKILL.md", content: skill },
      { path: "../escape.md", content: "x" },
      { path: "/etc/absolute.md", content: "x", rawPath: true },
      { path: "link", type: "symlink", target: "/etc/passwd" },
      { path: "hard", type: "link", target: "SKILL.md" },
      { path: "big.bin", content: new Uint8Array(2 * 1024 * 1024) },
    ]);
    const archive = new Uint8Array(
      await (await fetch(`${gh.codeloadUrl}/evil/skills/tar.gz/${commit}`)).arrayBuffer(),
    );
    const top = `skills-${commit}`;
    const entries = list(archive);
    expect(entries).toContain(`- ${top}/../escape.md`);
    expect(entries).toContain("- /etc/absolute.md");
    expect(entries).toContain(`l ${top}/link -> /etc/passwd`);
    expect(entries).toContain(`h ${top}/hard link to ${top}/SKILL.md`);
    expect(entries).toContain(`- ${top}/big.bin`);
  });
});
