import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type FixtureFile,
  type GitHubFixture,
  startGitHubFixture,
  ZIP_SYMLINK,
  zip,
} from "@ai-vita/plugboard-fixtures";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Caps, PlugboardConfig } from "../config.ts";
import { createMemoryStore } from "../memory-store.ts";
import { plugboard } from "../plugboard.ts";
import { CHANGE_LEASE_MS } from "../skill-change.ts";
import { dbSkillFiles } from "../skill-files.ts";
import type { Store } from "../store.ts";
import type { Context, SkillFiles } from "../types.ts";

const ORIGIN = "https://app.example.com";
const MB = 1024 * 1024;
const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };
const alice: Context = { userId: "u_alice", orgId: "org_a", role: "member" };
const bob: Context = { userId: "u_bob", orgId: "org_a", role: "member" };
const users: Record<string, Context> = { admin, alice, bob };

const skillMd = (name: string, description = "Does things") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n`;
const pdf: FixtureFile[] = [
  { path: "README.md", content: "repo" },
  { path: "skills/pdf/SKILL.md", content: skillMd("pdf-tools") },
  { path: "skills/pdf/references/guide.md", content: "guide" },
  { path: "skills/pdf/old.md", content: "old" },
];

const closers: Array<() => Promise<void>> = [];
let github: GitHubFixture;
let store: Store;

beforeEach(async () => {
  github = await startGitHubFixture({ repos: { "acme/skills": { refs: { main: pdf } } } });
  closers.push(() => github.close());
  store = createMemoryStore();
});
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

function caps(overrides: Partial<PlugboardConfig> = {}): Caps {
  return plugboard({
    baseURL: ORIGIN,
    secret: "s".repeat(32),
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    github: { apiUrl: github.apiUrl, codeloadUrl: github.codeloadUrl },
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  });
}

/** Every file of a skill as text. */
async function filesOf(id: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const { path } of await store.skillFiles.list(id)) {
    out[path] = new TextDecoder().decode((await store.skillFiles.read(id, path)) as Uint8Array);
  }
  return out;
}

async function server(respond: (req: IncomingMessage, res: ServerResponse) => void) {
  const http = createServer(respond);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => http.close(() => resolve())));
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
}

const install = { scope: "org", repo: "acme/skills", path: "skills/pdf" } as const;

describe("install from GitHub", () => {
  test("installs a folder with one API request and one download", async () => {
    const view = await caps({
      github: { apiUrl: github.apiUrl, codeloadUrl: github.codeloadUrl, token: "gh-token" },
    }).api.skills.install(admin, install);
    const commit = github.commitOf("acme/skills", "main");
    expect(view).toMatchObject({
      scope: "org",
      name: "pdf-tools",
      revision: 1,
      source: { type: "github", repo: "acme/skills", path: "skills/pdf", ref: "HEAD", commit },
    });
    expect(await filesOf(view.id)).toEqual({
      "SKILL.md": skillMd("pdf-tools"),
      "references/guide.md": "guide",
      "old.md": "old",
    });
    expect(github.requests.map((r) => r.path)).toEqual([
      "/api/repos/acme/skills/commits/HEAD",
      `/codeload/acme/skills/tar.gz/${commit}`,
    ]);
    // The host's token goes to the API and never to the download.
    expect(github.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer gh-token",
      undefined,
    ]);
  });

  test("through HTTP, from a URL, as a member's personal skill", async () => {
    github.setRef("acme/skills", "v1", pdf);
    const res = await caps().handler(
      new Request(`${ORIGIN}/api/plugboard/skills/install`, {
        method: "POST",
        headers: { origin: ORIGIN, "x-test-user": "alice", "content-type": "application/json" },
        body: JSON.stringify({
          scope: "personal",
          url: "https://github.com/acme/skills/tree/v1/skills/pdf",
        }),
      }),
    );
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({
      scope: "personal",
      source: { ref: "v1", path: "skills/pdf", commit: github.commitOf("acme/skills", "v1") },
    });
  });

  test("finds the folder of a search result by the skill's name", async () => {
    const { scope, repo } = install;
    const view = await caps().api.skills.install(admin, { scope, repo, skill: "pdf-tools" });
    expect(view.source).toMatchObject({ path: "skills/pdf" });
    await expect(
      caps().api.skills.install(admin, { scope, repo, skill: "nope" }),
    ).rejects.toMatchObject({
      code: "validation",
      details: { issues: [expect.objectContaining({ path: ["skill"] })] },
    });
  });

  test("a ref with slashes, a tag and a commit resolve", async () => {
    const commit = github.setRef("acme/skills", "feature/x", pdf);
    for (const [i, ref] of ["feature/x", commit].entries()) {
      github.setRef("acme/skills", "feature/x", pdf);
      const view = await caps({ store: createMemoryStore() }).api.skills.install(admin, {
        ...install,
        ref,
      });
      expect(view.source, String(i)).toMatchObject({ ref, commit });
    }
  });

  test("a member may not install for the organization; nothing is requested", async () => {
    await expect(caps().api.skills.install(alice, install)).rejects.toMatchObject({
      code: "forbidden",
      details: { action: "skill.org.manage" },
    });
    await expect(
      caps().api.skills.install(admin, { ...install, repo: "../.." }),
    ).rejects.toMatchObject({ code: "validation" });
    expect(github.requests).toEqual([]);
  });

  test("a taken name is a conflict and leaves the first skill alone", async () => {
    const first = await caps().api.skills.install(admin, install);
    await expect(caps().api.skills.install(admin, install)).rejects.toMatchObject({
      code: "conflict",
      details: { field: "name" },
    });
    expect((await store.skills.list("org_a", null)).map((s) => s.id)).toEqual([first.id]);
  });

  const MD: FixtureFile = { path: "s/SKILL.md", content: skillMd("s") };
  test.each<[string, FixtureFile[], string]>([
    ["path traversal", [MD, { path: "../../evil.md", content: "x" }], "validation"],
    ["an absolute path", [MD, { path: "/etc/evil", rawPath: true, content: "x" }], "validation"],
    ["a symlink", [MD, { path: "s/l", type: "symlink", target: "/etc/passwd" }], "validation"],
    ["a hard link", [MD, { path: "s/l", type: "link", target: "s/SKILL.md" }], "validation"],
    ["a file over 1 MB", [MD, { path: "s/a", content: new Uint8Array(MB + 1) }], "too_large"],
    [
      "more than 5 MB",
      [MD, ...[1, 2, 3, 4, 5].map((i) => ({ path: `s/${i}`, content: new Uint8Array(MB) }))],
      "too_large",
    ],
    [
      "more than 500 files",
      [MD, ...Array.from({ length: 500 }, (_, i) => ({ path: `s/f${i}`, content: "" }))],
      "too_large",
    ],
    ["a missing SKILL.md", [{ path: "s/README.md", content: "x" }], "validation"],
    ["a missing folder", [{ path: "README.md", content: "x" }], "validation"],
    ["an invalid SKILL.md", [{ path: "s/SKILL.md", content: skillMd("Bad Name") }], "validation"],
  ])("refuses %s and writes nothing", async (_, files, code) => {
    github.setRef("acme/bad", "main", files);
    const input = { scope: "org", repo: "acme/bad", path: "s" } as const;
    await expect(caps().api.skills.install(admin, input)).rejects.toMatchObject({ code });
    expect(await store.skills.list("org_a", null)).toEqual([]);
  });

  test("an unknown repository or ref is not_found", async () => {
    for (const input of [
      { ...install, repo: "acme/none" },
      { ...install, ref: "none" },
    ]) {
      await expect(caps().api.skills.install(admin, input)).rejects.toMatchObject({
        code: "not_found",
      });
    }
  });

  test("a private repository the token can see reads as not found", async () => {
    // The API answers (the host's token sees the repository), the anonymous download does not.
    const url = await server((req, res) => {
      if (req.url?.startsWith("/repos/")) res.end("a".repeat(40));
      else res.writeHead(404).end();
    });
    const c = caps({ github: { apiUrl: url, codeloadUrl: url, token: "t" } });
    // The same words as for a repository that does not exist: no commit in them.
    await expect(c.api.skills.install(admin, { ...install, ref: "secret" })).rejects.toMatchObject({
      code: "not_found",
      message: "No public GitHub repository or ref acme/skills@secret",
    });
    await expect(caps().api.skills.install(admin, { ...install, ref: "secret" })).rejects.toThrow(
      "No public GitHub repository or ref acme/skills@secret",
    );
  });

  test("GitHub's failures are upstream_error with the status", async () => {
    let status = 403;
    let body = "";
    const url = await server((req, res) => {
      if (req.url?.startsWith("/repos/")) res.writeHead(status).end(body);
      else res.end("this is not a tarball");
    });
    const c = caps({ github: { apiUrl: url, codeloadUrl: url } });
    const attempt = () => c.api.skills.install(admin, install);
    await expect(attempt()).rejects.toMatchObject({
      code: "upstream_error",
      details: { status: 403, message: expect.stringContaining("rate limit") },
    });
    status = 409; // An empty repository.
    await expect(attempt()).rejects.toMatchObject({ code: "not_found" });
    status = 500;
    await expect(attempt()).rejects.toMatchObject({
      code: "upstream_error",
      details: { status: 500 },
    });
    status = 200;
    body = "<html>";
    await expect(attempt()).rejects.toMatchObject({ code: "upstream_error" });
    body = "b".repeat(40);
    await expect(attempt()).rejects.toMatchObject({
      code: "upstream_error",
      details: { message: expect.stringContaining("archive could not be read") },
    });
  });
});

describe("zip upload", () => {
  function upload(c: Caps, user: string, scope: string, file: Uint8Array<ArrayBuffer>) {
    const form = new FormData();
    form.set("scope", scope);
    form.set("file", new Blob([file]), "skill.zip");
    return c.handler(
      new Request(`${ORIGIN}/api/plugboard/skills/upload`, {
        method: "POST",
        headers: { origin: ORIGIN, "x-test-user": user },
        body: form,
      }),
    );
  }

  test("creates a skill from a zip with one top-level directory", async () => {
    const file = zip([
      { path: "pdf/SKILL.md", content: skillMd("pdf") },
      { path: "pdf/scripts/run.sh", content: "echo" },
    ]);
    const res = await upload(caps(), "alice", "personal", file);
    expect(res.status, await res.clone().text()).toBe(200);
    const view = (await res.json()) as { id: string };
    expect(view).toMatchObject({ scope: "personal", name: "pdf", source: { type: "upload" } });
    expect(await filesOf(view.id)).toEqual({
      "SKILL.md": skillMd("pdf"),
      "scripts/run.sh": "echo",
    });
    expect((await upload(caps(), "alice", "org", file)).status).toBe(403);
  });

  test("refuses unsafe and invalid zips and writes nothing", async () => {
    const md = { path: "SKILL.md", content: skillMd("x") };
    const cases: [Parameters<typeof zip>[0], number][] = [
      [[md, { path: "../evil", content: "x" }], 400],
      [[md, { path: "/evil", content: "x" }], 400],
      [[md, { path: "l", content: "SKILL.md", mode: ZIP_SYMLINK }], 400],
      [[md, { path: "a", content: "x" }, { path: "a", content: "y" }], 400],
      [[{ path: "README.md", content: "x" }], 400],
      [[{ path: "SKILL.md", content: "no frontmatter" }], 400],
      [[md, { path: "big", content: new Uint8Array(MB + 1) }], 413],
    ];
    for (const [entries, status] of cases) {
      const res = await upload(caps(), "admin", "org", zip(entries));
      expect(res.status, entries.at(-1)?.path).toBe(status);
    }
    expect(await store.skills.list("org_a", null)).toEqual([]);
  });
});

describe("updates", () => {
  test("reports and installs the new commit in place", async () => {
    const c = caps();
    const { id } = await c.api.skills.install(alice, { ...install, scope: "personal" });
    const current = github.commitOf("acme/skills", "main");
    expect(await c.api.skills.checkUpdate(alice, { id })).toEqual({
      current,
      latest: current,
      updateAvailable: false,
    });

    const latest = github.setRef("acme/skills", "main", [
      { path: "skills/pdf/SKILL.md", content: skillMd("pdf-suite", "Does more") },
      // The old file `references/guide.md` makes way for a file called `references`.
      { path: "skills/pdf/references", content: "flat" },
      { path: "skills/pdf/new.md", content: "new" },
    ]);
    expect(await c.api.skills.checkUpdate(alice, { id })).toEqual({
      current,
      latest,
      updateAvailable: true,
    });
    await c.api.skills.update(alice, { id, enabled: false });

    const view = await c.api.skills.applyUpdate(alice, { id });
    expect(view).toMatchObject({
      id,
      name: "pdf-suite",
      description: "Does more",
      revision: 3,
      enabled: false,
      source: { type: "github", commit: latest, path: "skills/pdf", ref: "HEAD" },
    });
    const files = await filesOf(id);
    expect(files).toEqual({
      "SKILL.md": skillMd("pdf-suite", "Does more"),
      references: "flat",
      "new.md": "new",
    });
    expect(view.sizeBytes).toBe(Object.values(files).join("").length);
  });

  test("an update to the same commit changes nothing and downloads nothing", async () => {
    const c = caps();
    const { id } = await c.api.skills.install(admin, install);
    github.requests.length = 0;
    expect(await c.api.skills.applyUpdate(admin, { id })).toMatchObject({ revision: 1 });
    expect(github.requests).toHaveLength(1);
  });

  test("a bad new commit, or a name that is taken, leaves the skill as it was", async () => {
    const c = caps();
    const { id } = await c.api.skills.install(admin, install);
    await c.api.skills.create(admin, {
      scope: "org",
      files: [{ path: "SKILL.md", content: skillMd("taken") }],
    });
    const before = [await store.skills.get("org_a", id), await filesOf(id)];

    github.setRef("acme/skills", "main", [{ path: "README.md", content: "moved" }]);
    await expect(c.api.skills.applyUpdate(admin, { id })).rejects.toMatchObject({
      code: "validation",
    });
    github.setRef("acme/skills", "main", [
      { path: "skills/pdf/SKILL.md", content: skillMd("taken") },
    ]);
    await expect(c.api.skills.applyUpdate(admin, { id })).rejects.toMatchObject({
      code: "conflict",
    });
    expect([await store.skills.get("org_a", id), await filesOf(id)]).toEqual(before);
  });

  test("a failed write puts the files and the row back", async () => {
    const db = dbSkillFiles(store);
    let failOn: string | undefined;
    const skillFiles: SkillFiles = {
      ...db,
      async write(skill, path, content) {
        if (path === failOn) throw new Error("disk full");
        await db.write(skill, path, content);
      },
      // A drive may refuse to delete a file that is not there.
      async delete(skill, path) {
        if (path && !(await db.read(skill, path))) throw new Error(`no file ${path}`);
        await db.delete(skill, path);
      },
    };
    const c = caps({ skillFiles });
    const { id, source } = await c.api.skills.install(admin, install);
    const files = await filesOf(id);

    github.setRef("acme/skills", "main", [
      { path: "skills/pdf/SKILL.md", content: skillMd("renamed") },
      { path: "skills/pdf/a.md", content: "a" },
      { path: "skills/pdf/z.md", content: "z" },
    ]);
    failOn = "z.md";
    await expect(c.api.skills.applyUpdate(admin, { id })).rejects.toThrow("disk full");
    expect(await filesOf(id)).toEqual(files);
    // Only the revision moved on, past the one that readers may have seen half-changed.
    expect(await store.skills.get("org_a", id)).toMatchObject({
      name: "pdf-tools",
      source,
      revision: 5,
    });
  });

  test("an update that was cut off is offered again and completes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    closers.push(async () => void vi.useRealTimers());
    const db = dbSkillFiles(store);
    let stalled = false;
    const skillFiles: SkillFiles = {
      ...db,
      write(skill, path, content) {
        if (path !== "z.md") return db.write(skill, path, content);
        stalled = true;
        return new Promise(() => {}); // The process dies here.
      },
    };
    const c = caps();
    const { id } = await c.api.skills.install(admin, install);
    const latest = github.setRef("acme/skills", "main", [
      { path: "skills/pdf/SKILL.md", content: skillMd("pdf-tools") },
      { path: "skills/pdf/z.md", content: "z" },
    ]);
    void caps({ skillFiles }).api.skills.applyUpdate(admin, { id });
    await expect.poll(() => stalled).toBe(true);

    expect(await c.api.skills.checkUpdate(admin, { id })).toMatchObject({ updateAvailable: true });
    // Until its hold on the skill runs out, it could still be going on.
    await expect(c.api.skills.applyUpdate(admin, { id })).rejects.toMatchObject({
      code: "conflict",
    });
    vi.setSystemTime(Date.now() + CHANGE_LEASE_MS);
    expect(await c.api.skills.applyUpdate(admin, { id })).toMatchObject({
      source: { commit: latest },
    });
    expect(await filesOf(id)).toEqual({ "SKILL.md": skillMd("pdf-tools"), "z.md": "z" });
  });

  test("files that did not change are not written again", async () => {
    const db = dbSkillFiles(store);
    const write = vi.fn(db.write);
    const c = caps({ skillFiles: { ...db, write } });
    const { id } = await c.api.skills.install(admin, install);
    write.mockClear();
    github.setRef("acme/skills", "main", [
      ...pdf.slice(0, 3),
      { path: "skills/pdf/old.md", content: "changed" },
    ]);
    await c.api.skills.applyUpdate(admin, { id });
    expect(write.mock.calls.map(([, path]) => path)).toEqual(["old.md"]);
  });

  test("an edit during the download wins over the update", async () => {
    const c = caps();
    const { id } = await c.api.skills.install(admin, install);
    const latest = "c".repeat(40);
    const url = await server(async (req, res) => {
      if (req.url?.startsWith("/repos/")) return res.end(latest);
      await c.api.skills.writeFile(admin, {
        id,
        path: "old.md",
        content: new TextEncoder().encode("mine"),
      });
      const commit = github.commitOf("acme/skills", "main");
      const real = await fetch(`${github.codeloadUrl}/acme/skills/tar.gz/${commit}`);
      res.end(Buffer.from(await real.arrayBuffer()));
    });
    const other = caps({ github: { apiUrl: url, codeloadUrl: url } });
    await expect(other.api.skills.applyUpdate(admin, { id })).rejects.toMatchObject({
      code: "conflict",
    });
    expect((await filesOf(id))["old.md"]).toBe("mine");
  });

  test("while the files are written, an edit is refused and a delete leaves nothing", async () => {
    const db = dbSkillFiles(store);
    let during: (() => Promise<unknown>) | undefined;
    const skillFiles: SkillFiles = {
      ...db,
      async write(skill, path, content) {
        const run = path === "z.md" ? during : undefined;
        during = undefined;
        await run?.();
        await db.write(skill, path, content);
      },
    };
    const c = caps({ skillFiles });
    const { id } = await c.api.skills.install(admin, install);
    const next = (text: string) =>
      github.setRef("acme/skills", "main", [
        ...pdf.slice(0, 3),
        { path: "skills/pdf/z.md", content: text },
      ]);

    const commit = next("1");
    const content = new TextEncoder().encode("mine");
    during = () =>
      expect(
        c.api.skills.writeFile(admin, { id, path: "references/guide.md", content }),
      ).rejects.toMatchObject({ code: "conflict" });
    expect(await c.api.skills.applyUpdate(admin, { id })).toMatchObject({
      source: { type: "github", commit },
      revision: 3,
    });
    expect(await filesOf(id)).toMatchObject({ "references/guide.md": "guide", "z.md": "1" });

    next("2");
    during = () => c.api.skills.delete(admin, { id });
    await expect(c.api.skills.applyUpdate(admin, { id })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await filesOf(id)).toEqual({});
  });

  test("an update during an edit is refused before anything is asked of GitHub", async () => {
    const db = dbSkillFiles(store);
    let during: (() => Promise<unknown>) | undefined;
    const c = caps({
      skillFiles: {
        ...db,
        async write(skill, path, content) {
          await during?.();
          await db.write(skill, path, content);
        },
      },
    });
    const { id } = await c.api.skills.install(admin, install);
    github.requests.length = 0;
    during = () =>
      expect(c.api.skills.applyUpdate(admin, { id })).rejects.toMatchObject({ code: "conflict" });
    await c.api.skills.writeFile(admin, { id, path: "old.md", content: new Uint8Array([1]) });
    expect(github.requests).toEqual([]);
  });

  test("only GitHub skills update; another member's skill is not_found", async () => {
    const c = caps();
    const authored = await c.api.skills.create(admin, {
      scope: "org",
      files: [{ path: "SKILL.md", content: skillMd("own") }],
    });
    const { id } = await c.api.skills.install(alice, { ...install, scope: "personal" });
    const org = await c.api.skills.install(admin, install);
    for (const api of [c.api.skills.checkUpdate, c.api.skills.applyUpdate]) {
      await expect(api(admin, { id: authored.id })).rejects.toMatchObject({ code: "validation" });
      await expect(api(bob, { id })).rejects.toMatchObject({ code: "not_found" });
    }
    // Members may see whether an organization skill has an update, and not install it.
    await expect(c.api.skills.checkUpdate(bob, { id: org.id })).resolves.toMatchObject({
      updateAvailable: false,
    });
    await expect(c.api.skills.applyUpdate(bob, { id: org.id })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("search", () => {
  // The shape of skills.sh/api/search, with entries that cannot be installed from GitHub.
  const response = {
    query: "pdf",
    searchType: "fuzzy",
    skills: [
      {
        id: "acme/skills/pdf-tools",
        skillId: "pdf-tools",
        name: "pdf-tools",
        source: "acme/skills",
        installs: 1200,
      },
      { id: "acme/other/no-skill-id", name: "No skill id", source: "acme/other" },
      { id: "docs.example.com/x", skillId: "x", name: "x", source: "docs.example.com" },
      { id: "a/b/c", skillId: 7, name: null, source: "a/b", installs: "many" },
      { source: "a/b" },
      { skillId: "x", name: "x", source: "../.." },
      null,
    ],
    count: 6,
  };

  test("maps results, drops what GitHub cannot install, and one installs", async () => {
    const seen: string[] = [];
    const url = await server((req, res) => {
      seen.push(req.url ?? "");
      res.setHeader("content-type", "application/json").end(JSON.stringify(response));
    });
    const c = caps({ skillSearch: { url } });
    const res = await c.handler(
      new Request(`${ORIGIN}/api/plugboard/skills/search?q=%20pdf%20`, {
        headers: { "x-test-user": "admin" },
      }),
    );
    const { items } = (await res.json()) as {
      items: { name: string; repo: string; skill: string }[];
    };
    expect(items).toEqual([
      { name: "pdf-tools", repo: "acme/skills", skill: "pdf-tools", installs: 1200 },
      { name: "No skill id", repo: "acme/other", skill: "no-skill-id" },
      { name: "c", repo: "a/b", skill: "c" },
    ]);
    expect(seen).toEqual(["/api/search?q=pdf&limit=30"]);

    const { repo = "", skill = "" } = items[0] ?? {};
    const view = await c.api.skills.install(admin, { scope: "org", repo, skill });
    expect(view.name).toBe("pdf-tools");
  });

  test("a query under two characters asks nothing", async () => {
    const respond = vi.fn((_: IncomingMessage, res: ServerResponse) => void res.end("{}"));
    const c = caps({ skillSearch: { url: await server(respond) } });
    expect(await c.api.skills.search(alice, { q: " p " })).toEqual({ items: [] });
    expect(respond).not.toHaveBeenCalled();
  });

  test("failures are upstream_error; turned off it is not_found", async () => {
    let status = 429;
    let body = "slow down";
    const url = await server((_, res) => void res.writeHead(status).end(body));
    const c = caps({ skillSearch: { url } });
    const search = () => c.api.skills.search(alice, { q: "pdf" });
    await expect(search()).rejects.toMatchObject({
      code: "upstream_error",
      details: { status: 429 },
    });
    status = 200;
    await expect(search()).rejects.toMatchObject({ code: "upstream_error" });
    body = '{"skills":{}}';
    await expect(search()).rejects.toMatchObject({ code: "upstream_error" });
    await expect(
      caps({ skillSearch: { url: "http://127.0.0.1:1" } }).api.skills.search(alice, { q: "pdf" }),
    ).rejects.toMatchObject({ code: "upstream_error" });
    await expect(
      caps({ skillSearch: { enabled: false } }).api.skills.search(alice, { q: "pdf" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
