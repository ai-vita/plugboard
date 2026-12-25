// The skills module suite, run against every Store: skills.test.ts (memory) and
// src/drizzle/skills-module.pg.test.ts (Postgres through PGlite).

import { beforeEach, describe, expect, test } from "vitest";
import type { Caps, PlugboardConfig } from "../config.ts";
import { createCaps } from "../plugboard.ts";
import type { Store } from "../store.ts";
import type { Context, SkillFiles, SkillRef } from "../types.ts";

const ORIGIN = "https://app.example.com";
const BASE = `${ORIGIN}/api/plugboard`;
const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };
const alice: Context = { userId: "u_alice", orgId: "org_a", role: "member" };
const bob: Context = { userId: "u_bob", orgId: "org_a", role: "member" };
const outsider: Context = { userId: "u_carol", orgId: "org_b", role: "admin" };
const users: Record<string, Context> = { admin, alice, bob, outsider };

const enc = new TextEncoder();
const dec = new TextDecoder();
const skillMd = (name: string, description = "Does things") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

function config(store: Store, overrides: Partial<PlugboardConfig> = {}): PlugboardConfig {
  return {
    baseURL: ORIGIN,
    secret: "s".repeat(32),
    store,
    getContext: async (req) => users[req.headers.get("x-test-user") ?? ""] ?? null,
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  };
}

function call(
  caps: Caps,
  who: keyof typeof users,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { "x-test-user": who, origin: ORIGIN };
  let payload: BodyInit | undefined;
  if (body instanceof Uint8Array) {
    headers["content-type"] = "application/octet-stream";
    payload = body as Uint8Array<ArrayBuffer>;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  return caps.handler(new Request(`${BASE}${path}`, { method, headers, body: payload }));
}

// biome-ignore lint/suspicious/noExplicitAny: the tests check response bodies by assertion
async function json(res: Response): Promise<any> {
  return res.json();
}

async function createSkill(
  caps: Caps,
  who: keyof typeof users,
  scope: "org" | "personal",
  name: string,
  extra: { path: string; content: string }[] = [],
) {
  const res = await call(caps, who, "POST", "/skills", {
    scope,
    files: [{ path: "SKILL.md", content: skillMd(name) }, ...extra],
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return json(res);
}

export function runSkillsModuleTests(makeStore: () => Promise<Store>): void {
  describe("skills module (#19)", () => {
    let store: Store;
    let caps: Caps;

    beforeEach(async () => {
      store = await makeStore();
      caps = createCaps(config(store));
    });

    test("POST /skills creates an authored skill with its files", async () => {
      const view = await createSkill(caps, "admin", "org", "pdf-tools", [
        { path: "references/guide.md", content: "guide" },
      ]);
      expect(view).toMatchObject({
        scope: "org",
        name: "pdf-tools",
        description: "Does things",
        source: { type: "authored" },
        revision: 1,
        enabled: true,
      });
      expect(view.id).toMatch(/^skl_/);
      expect(view.sizeBytes).toBe(enc.encode(skillMd("pdf-tools")).byteLength + 5);
      expect(Object.keys(view).sort()).toEqual(
        [
          "description",
          "enabled",
          "id",
          "name",
          "revision",
          "scope",
          "sizeBytes",
          "source",
          "updatedAt",
        ].sort(),
      );

      const detail = await json(await call(caps, "alice", "GET", `/skills/${view.id}`));
      expect(detail.files).toEqual([
        { path: "SKILL.md", size: enc.encode(skillMd("pdf-tools")).byteLength },
        { path: "references/guide.md", size: 5 },
      ]);
      const file = await call(caps, "alice", "GET", `/skills/${view.id}/files/references/guide.md`);
      expect(file.status).toBe(200);
      expect(await file.text()).toBe("guide");
    });

    test("validation errors leave nothing behind", async () => {
      const bad = await call(caps, "admin", "POST", "/skills", {
        scope: "org",
        files: [
          { path: "SKILL.md", content: skillMd("Bad Name") },
          { path: "a.md", content: "a" },
        ],
      });
      expect(bad.status).toBe(400);
      const body = await json(bad);
      expect(body.error.code).toBe("validation");
      expect(body.error.details.issues[0].path).toEqual(["files", 0, "content", "name"]);

      const noSkillMd = await call(caps, "admin", "POST", "/skills", {
        scope: "org",
        files: [{ path: "README.md", content: "x" }],
      });
      expect((await json(noSkillMd)).error.code).toBe("validation");

      const badPath = await call(caps, "admin", "POST", "/skills", {
        scope: "org",
        files: [
          { path: "SKILL.md", content: skillMd("ok") },
          { path: "../escape.md", content: "x" },
        ],
      });
      expect((await json(badPath)).error.details.issues[0].path).toEqual(["files", 1, "path"]);

      expect(await store.skills.list("org_a", null)).toEqual([]);
    });

    test("names are unique per scope", async () => {
      await createSkill(caps, "admin", "org", "pdf");
      const dup = await call(caps, "admin", "POST", "/skills", {
        scope: "org",
        files: [{ path: "SKILL.md", content: skillMd("pdf") }],
      });
      expect(dup.status).toBe(409);
      expect((await json(dup)).error).toMatchObject({
        code: "conflict",
        details: { field: "name" },
      });

      // Same name, other scopes: allowed.
      await createSkill(caps, "alice", "personal", "pdf");
      await createSkill(caps, "bob", "personal", "pdf");
      const aliceDup = await call(caps, "alice", "POST", "/skills", {
        scope: "personal",
        files: [{ path: "SKILL.md", content: skillMd("pdf") }],
      });
      expect(aliceDup.status).toBe(409);

      const list = await json(await call(caps, "alice", "GET", "/skills"));
      expect(
        list.items.map((s: { scope: string; name: string }) => `${s.scope}:${s.name}`),
      ).toEqual(["org:pdf", "personal:pdf"]);
    });

    test("permissions follow the scope", async () => {
      // Members cannot create, edit, disable or delete organization skills.
      const memberOrg = await call(caps, "alice", "POST", "/skills", {
        scope: "org",
        files: [{ path: "SKILL.md", content: skillMd("x") }],
      });
      expect(memberOrg.status).toBe(403);
      expect((await json(memberOrg)).error.details).toEqual({ action: "skill.org.manage" });

      const org = await createSkill(caps, "admin", "org", "org-skill");
      for (const [method, path, body] of [
        ["PATCH", `/skills/${org.id}`, { enabled: false }],
        ["DELETE", `/skills/${org.id}`, undefined],
        ["PUT", `/skills/${org.id}/files/a.md`, enc.encode("a")],
        ["DELETE", `/skills/${org.id}/files/a.md`, undefined],
      ] as const) {
        const res = await call(caps, "alice", method, path, body);
        expect(res.status, `${method} ${path}`).toBe(403);
      }
      // Members can read organization skills.
      expect((await call(caps, "alice", "GET", `/skills/${org.id}`)).status).toBe(200);

      // Personal skills are visible and manageable by their owner only, admins included.
      const mine = await createSkill(caps, "alice", "personal", "mine");
      expect(
        (await call(caps, "alice", "PATCH", `/skills/${mine.id}`, { enabled: false })).status,
      ).toBe(200);
      for (const who of ["bob", "admin", "outsider"] as const) {
        for (const [method, path, body] of [
          ["GET", `/skills/${mine.id}`, undefined],
          ["GET", `/skills/${mine.id}/files/SKILL.md`, undefined],
          ["PATCH", `/skills/${mine.id}`, { enabled: true }],
          ["PUT", `/skills/${mine.id}/files/a.md`, enc.encode("a")],
          ["DELETE", `/skills/${mine.id}`, undefined],
        ] as const) {
          const res = await call(caps, who, method, path, body);
          expect(res.status, `${who} ${method} ${path}`).toBe(404);
        }
        const list = await json(await call(caps, who, "GET", "/skills"));
        expect(list.items.map((s: { id: string }) => s.id)).not.toContain(mine.id);
      }
      // Another organization cannot see organization skills either.
      expect((await call(caps, "outsider", "GET", `/skills/${org.id}`)).status).toBe(404);
    });

    test("an admin can disable an organization skill", async () => {
      const org = await createSkill(caps, "admin", "org", "org-skill");
      const res = await call(caps, "admin", "PATCH", `/skills/${org.id}`, { enabled: false });
      expect(await json(res)).toMatchObject({ enabled: false, revision: 1 });
      const list = await json(await call(caps, "alice", "GET", "/skills"));
      expect(list.items[0]).toMatchObject({ id: org.id, enabled: false });
    });

    test("PUT and DELETE of files change revision and size", async () => {
      const view = await createSkill(caps, "alice", "personal", "notes");
      const base = view.sizeBytes;

      const put = await call(
        caps,
        "alice",
        "PUT",
        `/skills/${view.id}/files/references/a.md`,
        enc.encode("hello"),
      );
      expect(put.status).toBe(204);
      let detail = await json(await call(caps, "alice", "GET", `/skills/${view.id}`));
      expect(detail).toMatchObject({ revision: 3, sizeBytes: base + 5 });

      // Overwriting replaces the old size.
      await call(
        caps,
        "alice",
        "PUT",
        `/skills/${view.id}/files/references/a.md`,
        enc.encode("hi"),
      );
      detail = await json(await call(caps, "alice", "GET", `/skills/${view.id}`));
      expect(detail).toMatchObject({ revision: 5, sizeBytes: base + 2 });

      const del = await call(caps, "alice", "DELETE", `/skills/${view.id}/files/references/a.md`);
      expect(del.status).toBe(204);
      detail = await json(await call(caps, "alice", "GET", `/skills/${view.id}`));
      expect(detail).toMatchObject({ revision: 7, sizeBytes: base });
      expect(detail.files.map((f: { path: string }) => f.path)).toEqual(["SKILL.md"]);

      const missing = await call(
        caps,
        "alice",
        "DELETE",
        `/skills/${view.id}/files/references/a.md`,
      );
      expect(missing.status).toBe(404);
      const missingRead = await call(caps, "alice", "GET", `/skills/${view.id}/files/nope.md`);
      expect(missingRead.status).toBe(404);
    });

    test("SKILL.md rewrites rename the skill, re-validate, and cannot be deleted", async () => {
      const view = await createSkill(caps, "admin", "org", "old-name");
      await createSkill(caps, "admin", "org", "taken");

      const renamed = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/SKILL.md`,
        enc.encode(skillMd("new-name", "New description")),
      );
      expect(renamed.status).toBe(204);
      expect(await json(await call(caps, "admin", "GET", `/skills/${view.id}`))).toMatchObject({
        name: "new-name",
        description: "New description",
        revision: 3,
      });

      const invalid = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/SKILL.md`,
        enc.encode("no frontmatter"),
      );
      expect(invalid.status).toBe(400);
      expect((await json(invalid)).error.details.issues[0].path).toEqual(["content"]);

      const clash = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/SKILL.md`,
        enc.encode(skillMd("taken")),
      );
      expect(clash.status).toBe(409);
      // Neither failure changed the row or the file.
      const after = await json(await call(caps, "admin", "GET", `/skills/${view.id}`));
      expect(after).toMatchObject({ name: "new-name", revision: 3 });
      const file = await call(caps, "admin", "GET", `/skills/${view.id}/files/SKILL.md`);
      expect(await file.text()).toBe(skillMd("new-name", "New description"));

      const del = await call(caps, "admin", "DELETE", `/skills/${view.id}/files/SKILL.md`);
      expect(del.status).toBe(400);
      expect((await json(del)).error.code).toBe("validation");
    });

    test("editing a GitHub skill makes it authored", async () => {
      const row = await store.skills.create({
        orgId: "org_a",
        ownerUserId: null,
        name: "gh",
        description: "From GitHub",
        source: { type: "github", repo: "o/r", path: "", ref: "main", commit: "abc" },
        revision: 1,
        sizeBytes: 0,
        enabled: true,
        createdBy: "u_admin",
      });
      await call(caps, "admin", "PUT", `/skills/${row.id}/files/notes.md`, enc.encode("x"));
      expect((await store.skills.get("org_a", row.id))?.source).toEqual({ type: "authored" });
    });

    test("file writes enforce paths and limits", async () => {
      const view = await createSkill(caps, "admin", "org", "limits");

      const big = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/big.bin`,
        new Uint8Array(1_048_577),
      );
      expect(big.status).toBe(413);
      expect((await json(big)).error.details).toEqual({ limit: 1_048_576 });

      // Five 1 MB files fill the 5 MB budget together with SKILL.md's few bytes.
      for (let i = 0; i < 4; i++) {
        const ok = await call(
          caps,
          "admin",
          "PUT",
          `/skills/${view.id}/files/f${i}.bin`,
          new Uint8Array(1_048_576),
        );
        expect(ok.status).toBe(204);
      }
      const over = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/f4.bin`,
        new Uint8Array(1_048_576),
      );
      expect(over.status).toBe(413);
      expect((await json(over)).error.details).toEqual({ limit: 5 * 1_048_576 });

      // The api checks the per-file limit itself, for host code that bypasses the handler.
      await expect(
        caps.api.skills.writeFile(admin, {
          id: view.id,
          path: "x.bin",
          content: new Uint8Array(1_048_577),
        }),
      ).rejects.toMatchObject({ code: "too_large" });

      const dirClash = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/f0.bin/inner`,
        enc.encode("x"),
      );
      expect(dirClash.status).toBe(400);

      await expect(
        caps.api.skills.writeFile(admin, { id: view.id, path: "a//b", content: enc.encode("x") }),
      ).rejects.toMatchObject({ code: "validation" });
      // `SKILL.md ` would be SKILL.md itself under MySQL's PAD SPACE collation.
      const padded = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/SKILL.md%20`,
        enc.encode("x"),
      );
      expect(padded.status).toBe(400);
      // The handler already refuses encoded traversal in the wildcard.
      const traversal = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/..%2Fx`,
        enc.encode("x"),
      );
      expect(traversal.status).toBe(400);
    });

    test("parallel PUTs stay within the limits, and each success has its own revision", async () => {
      const view = await createSkill(caps, "admin", "org", "parallel");
      const megabyte = new Uint8Array(1_048_576);
      let stored = 0;
      // Whoever loses a race tries again, as a client would, until the skill is full.
      const put = async (i: number): Promise<number> => {
        for (;;) {
          const path = `/skills/${view.id}/files/f${i}.bin`;
          const res = await call(caps, "admin", "PUT", path, megabyte);
          if (res.status === 204) stored++;
          if (res.status !== 409) return res.status;
          expect((await json(res)).error).toMatchObject({ code: "conflict" });
        }
      };
      const statuses = await Promise.all(Array.from({ length: 8 }, (_, i) => put(i)));
      // Four fit beside SKILL.md.
      expect(statuses.sort()).toEqual([204, 204, 204, 204, 413, 413, 413, 413]);
      const row = await store.skills.get("org_a", view.id);
      expect(row?.revision).toBe(1 + 2 * stored);
      const files = await store.skillFiles.list(view.id);
      expect(files).toHaveLength(5);
      expect(row?.sizeBytes).toBe(files.reduce((sum, f) => sum + f.size, 0));
    });

    test("a PUT with a revision writes only while the skill has it", async () => {
      const view = await createSkill(caps, "admin", "org", "guarded", [
        { path: "a.md", content: "a" },
      ]);
      const put = (query: string, text: string) =>
        call(caps, "admin", "PUT", `/skills/${view.id}/files/a.md${query}`, enc.encode(text));
      expect((await put("?revision=1", "b")).status).toBe(204);
      const stale = await put("?revision=1", "c");
      expect(stale.status).toBe(409);
      expect((await json(stale)).error).toMatchObject({ code: "conflict" });
      for (const bad of ["", "x", "-1", "1.5"]) {
        expect((await put(`?revision=${bad}`, "c")).status, bad).toBe(400);
      }
      const file = await call(caps, "admin", "GET", `/skills/${view.id}/files/a.md`);
      expect(await file.text()).toBe("b");
      expect(await store.skills.get("org_a", view.id)).toMatchObject({ revision: 3 });
    });

    test("the file count limit holds for PUT", async () => {
      const view = await createSkill(caps, "admin", "org", "many");
      const ref: SkillRef = { id: view.id, orgId: "org_a", ownerUserId: null, name: "many" };
      // Fill to 500 files directly through the default SkillFiles.
      for (let i = 0; i < 499; i++)
        await caps.config.skillFiles.write(ref, `f${i}`, new Uint8Array(0));
      // Overwriting an existing file is fine; a 501st file is not.
      expect(
        (await call(caps, "admin", "PUT", `/skills/${view.id}/files/f0`, enc.encode("x"))).status,
      ).toBe(204);
      const res = await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/f499`,
        enc.encode("x"),
      );
      expect(res.status).toBe(413);
      expect((await json(res)).error.details).toEqual({ limit: 500 });
    });

    test("an .html file is served as an attachment with the sandbox CSP and nosniff", async () => {
      const html = '<!doctype html><script>alert("x")</script>';
      const view = await createSkill(caps, "admin", "org", "html", [
        { path: "assets/page.html", content: html },
      ]);
      const res = await call(caps, "alice", "GET", `/skills/${view.id}/files/assets/page.html`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("content-disposition")).toBe("attachment");
      expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await res.text()).toBe(html);

      await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/assets/logo.bin`,
        new Uint8Array([0xff, 0xfe, 0x00]),
      );
      const bin = await call(caps, "alice", "GET", `/skills/${view.id}/files/assets/logo.bin`);
      expect(bin.headers.get("content-type")).toBe("application/octet-stream");
      expect(new Uint8Array(await bin.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xfe, 0x00]));
    });

    test("DELETE /skills/:id removes the row and its files", async () => {
      const view = await createSkill(caps, "alice", "personal", "gone", [
        { path: "a.md", content: "a" },
      ]);
      expect((await call(caps, "alice", "DELETE", `/skills/${view.id}`)).status).toBe(204);
      expect(await store.skills.get("org_a", view.id)).toBeNull();
      expect(await store.skillFiles.list(view.id)).toEqual([]);
      expect((await call(caps, "alice", "GET", `/skills/${view.id}`)).status).toBe(404);
    });
  });

  /** A host SkillFiles that records every call and can be told to fail. */
  function recordingSkillFiles() {
    const files = new Map<string, Map<string, Uint8Array>>();
    const log: string[] = [];
    let failWrite: string | null = null;
    const impl: SkillFiles = {
      async list(skill) {
        log.push(`list ${skill.id}`);
        return [...(files.get(skill.id) ?? new Map()).entries()].map(([path, c]) => ({
          path,
          size: c.byteLength,
        }));
      },
      async read(skill, path) {
        log.push(`read ${skill.id} ${path}`);
        return files.get(skill.id)?.get(path) ?? null;
      },
      async write(skill, path, content) {
        log.push(`write ${skill.name} ${path} ${dec.decode(content).length}`);
        if (path === failWrite) throw new Error("drive is down");
        const map = files.get(skill.id) ?? new Map();
        map.set(path, content);
        files.set(skill.id, map);
      },
      async delete(skill, path) {
        log.push(path === undefined ? `delete ${skill.name} *` : `delete ${skill.name} ${path}`);
        if (path === undefined) files.delete(skill.id);
        else files.get(skill.id)?.delete(path);
      },
    };
    return {
      impl,
      log,
      files,
      failOn(path: string | null) {
        failWrite = path;
      },
    };
  }

  describe("a custom SkillFiles", () => {
    test("receives every write and delete, and the default store gets none", async () => {
      const store = await makeStore();
      const custom = recordingSkillFiles();
      const caps = createCaps(config(store, { skillFiles: custom.impl }));

      const view = await createSkill(caps, "admin", "org", "drive", [
        { path: "a.md", content: "aa" },
      ]);
      await call(caps, "admin", "PUT", `/skills/${view.id}/files/b.md`, enc.encode("bbb"));
      await call(
        caps,
        "admin",
        "PUT",
        `/skills/${view.id}/files/SKILL.md`,
        enc.encode(skillMd("renamed")),
      );
      await call(caps, "admin", "DELETE", `/skills/${view.id}/files/a.md`);
      expect(await (await call(caps, "alice", "GET", `/skills/${view.id}/files/b.md`)).text()).toBe(
        "bbb",
      );
      await call(caps, "admin", "DELETE", `/skills/${view.id}`);

      const writes = custom.log.filter((l) => l.startsWith("write") || l.startsWith("delete"));
      expect(writes).toEqual([
        `write drive SKILL.md ${skillMd("drive").length}`,
        "write drive a.md 2",
        "write drive b.md 3",
        // The ref carries the skill's new name once SKILL.md renames it.
        `write renamed SKILL.md ${skillMd("renamed").length}`,
        "delete renamed a.md",
        "delete renamed *",
      ]);
      expect(custom.log).toContain(`read ${view.id} b.md`);
      expect(await store.skillFiles.list(view.id)).toEqual([]);
    });

    test("a failed write during create removes the files and the row", async () => {
      const store = await makeStore();
      const custom = recordingSkillFiles();
      const caps = createCaps(config(store, { skillFiles: custom.impl }));
      custom.failOn("b.md");

      await expect(
        caps.api.skills.create(admin, {
          scope: "org",
          files: [
            { path: "SKILL.md", content: skillMd("flaky") },
            { path: "a.md", content: "a" },
            { path: "b.md", content: "b" },
          ],
        }),
      ).rejects.toThrow("drive is down");
      expect(await store.skills.list("org_a", null)).toEqual([]);
      expect(custom.files.size).toBe(0);
      expect(custom.log.at(-1)).toBe("delete flaky *");
    });

    test("a failed SKILL.md write restores the row's name", async () => {
      const store = await makeStore();
      const custom = recordingSkillFiles();
      const caps = createCaps(config(store, { skillFiles: custom.impl }));
      const view = await createSkill(caps, "admin", "org", "steady");
      custom.failOn("SKILL.md");

      // Not a PlugboardError, so it propagates out of the handler for the host to log.
      await expect(
        call(
          caps,
          "admin",
          "PUT",
          `/skills/${view.id}/files/SKILL.md`,
          enc.encode(skillMd("moved")),
        ),
      ).rejects.toThrow("drive is down");
      const row = await store.skills.get("org_a", view.id);
      expect(row).toMatchObject({ name: "steady", sizeBytes: view.sizeBytes });
    });
  });
}
