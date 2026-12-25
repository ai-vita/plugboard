// One change of a skill at a time (skills.md §4), through `caps.api` where a caller can cause the
// case, on the in-memory store. The module suites test what a change does; these test what
// happens when two meet or one stops halfway.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Caps } from "./config.ts";
import { createMemoryStore } from "./memory-store.ts";
import { plugboard } from "./plugboard.ts";
import { CHANGE_LEASE_MS } from "./skill-change.ts";
import { dbSkillFiles } from "./skill-files.ts";
import type { Store } from "./store.ts";
import type { Context, SkillFiles } from "./types.ts";

const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };
const bytes = (text: string) => new TextEncoder().encode(text);
const skillMd = (name: string) => `---\nname: ${name}\ndescription: Does things\n---\n`;

let store: Store;
let caps: Caps;
/** Runs before a file operation, instead of it when it throws. */
let before: (op: "write" | "delete", path: string | undefined) => unknown;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  store = createMemoryStore();
  before = () => {};
  const db = dbSkillFiles(store);
  const skillFiles: SkillFiles = {
    ...db,
    async write(skill, path, content) {
      await before("write", path);
      await db.write(skill, path, content);
    },
    async delete(skill, path) {
      await before("delete", path);
      await db.delete(skill, path);
    },
  };
  caps = plugboard({
    baseURL: "https://app.example.com",
    secret: "s".repeat(32),
    store,
    skillFiles,
    getContext: async () => null,
  });
});
afterEach(() => void vi.useRealTimers());

const create = (name: string, files: Record<string, string> = {}) =>
  caps.api.skills.create(admin, {
    scope: "org",
    files: Object.entries({ "SKILL.md": skillMd(name), ...files }).map(([path, content]) => ({
      path,
      content,
    })),
  });
const write = (id: string, path: string, text: string) =>
  caps.api.skills.writeFile(admin, { id, path, content: bytes(text) });
const row = (id: string) => store.skills.get("org_a", id);
async function filesOf(id: string) {
  const files: Record<string, string> = {};
  for (const { path } of await store.skillFiles.list(id)) {
    files[path] = new TextDecoder().decode((await store.skillFiles.read(id, path)) ?? undefined);
  }
  return files;
}

/** Stops the next write of `path` before it happens, until `go`, or for good. */
function stopAt(path: string) {
  let go = () => {};
  const passed = new Promise<void>((resolve) => {
    go = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    before = (op, at) => {
      if (op !== "write" || at !== path) return;
      before = () => {};
      resolve();
      return passed;
    };
  });
  return { reached, go };
}

describe("two changes at once", () => {
  test("a change is refused while another one writes, and goes through afterwards", async () => {
    const { id } = await create("one", { "a.md": "a" });
    const stop = stopAt("b.md");
    const first = write(id, "b.md", "b");
    await stop.reached;
    // Even: being changed. That comes before any other reason to refuse, since the files that
    // the reason would rest on may still go back.
    expect(await row(id)).toMatchObject({ revision: 2 });
    for (const path of ["b.md", "a.md/c.md", "SKILL.md"]) {
      await expect(write(id, path, skillMd("two"))).rejects.toMatchObject({ code: "conflict" });
    }
    await expect(caps.api.skills.deleteFile(admin, { id, path: "a.md" })).rejects.toMatchObject({
      code: "conflict",
    });
    // Turning it off changes no content.
    await caps.api.skills.update(admin, { id, enabled: false });
    stop.go();
    await first;
    expect(await row(id)).toMatchObject({ revision: 3, name: "one", enabled: false });
    await write(id, "b.md", "bb");
    const files = { "SKILL.md": skillMd("one"), "a.md": "a", "b.md": "bb" };
    expect(await filesOf(id)).toEqual(files);
    expect(await row(id)).toMatchObject({
      revision: 5,
      sizeBytes: Object.values(files).join("").length,
    });
  });

  test("a file that a change just removed is refused as being changed, not as missing", async () => {
    const { id } = await create("one", { "a.md": "a" });
    let second: Promise<void> | undefined;
    const update = store.skills.update;
    const spy = vi.spyOn(store.skills, "update").mockImplementation(async (...args) => {
      if (args[2].revision === 3) {
        spy.mockImplementation(update);
        expect(await filesOf(id)).not.toHaveProperty(["a.md"]);
        second = caps.api.skills.deleteFile(admin, { id, path: "a.md" });
        await expect(second).rejects.toMatchObject({ code: "conflict" });
      }
      return update(...args);
    });
    await caps.api.skills.deleteFile(admin, { id, path: "a.md" });
    expect(second).toBeDefined();
  });

  test("a new skill cannot be changed until its files are there", async () => {
    const stop = stopAt("b.md");
    const creating = create("new", { "b.md": "b" });
    await stop.reached;
    const [listed] = await store.skills.list("org_a", null);
    expect(listed).toMatchObject({ revision: 0 });
    await expect(write(listed?.id as string, "c.md", "c")).rejects.toMatchObject({
      code: "conflict",
    });
    stop.go();
    expect(await creating).toMatchObject({ revision: 1 });
  });

  test("a skill deleted during a change leaves no files", async () => {
    const { id } = await create("gone");
    const stop = stopAt("b.md");
    const writing = write(id, "b.md", "b");
    await stop.reached;
    await caps.api.skills.delete(admin, { id });
    stop.go();
    await expect(writing).rejects.toMatchObject({ code: "not_found" });
    expect(await filesOf(id)).toEqual({});
  });
});

describe("a change that stops halfway", () => {
  test("holds the skill for two minutes; the one that takes over is not undone", async () => {
    const { id } = await create("stuck");
    const stop = stopAt("a.md");
    const stuck = write(id, "a.md", "stuck");
    await stop.reached;
    vi.setSystemTime(Date.now() + CHANGE_LEASE_MS - 1);
    await expect(write(id, "b.md", "b")).rejects.toMatchObject({ code: "conflict" });
    vi.setSystemTime(Date.now() + 1);
    await write(id, "b.md", "b");
    const after = await row(id);
    // The size is counted from the files, without the one that was never written.
    expect(after).toMatchObject({ revision: 5, sizeBytes: skillMd("stuck").length + 1 });

    // The first one wakes up, finds the skill taken over and leaves it alone.
    before = () => {
      throw new Error("must not write");
    };
    stop.go();
    await expect(stuck).rejects.toMatchObject({ code: "conflict" });
    expect(await row(id)).toEqual(after);
  });

  test("a long change keeps its hold", async () => {
    const files = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f${i}.md`, "x"]));
    let id = "";
    before = async (_, path) => {
      // Each file takes 40 seconds; together they take far longer than the hold.
      vi.setSystemTime(Date.now() + 40_000);
      if (path !== "f9.md") return;
      id = (await store.skills.list("org_a", null))[0]?.id as string;
      const age = Date.now() - ((await row(id))?.updatedAt.getTime() as number);
      expect(age).toBeLessThan(CHANGE_LEASE_MS);
    };
    const { revision } = await create("long", files);
    expect(revision % 2).toBe(1);
    expect(Object.keys(await filesOf(id))).toHaveLength(11);
  });

  test("a hold that is renewed just before it is taken over stays", async () => {
    const first = stopAt("a.md");
    const creating = create("alive", { "a.md": "a", "b.md": "b" });
    await first.reached;
    const id = (await store.skills.list("org_a", null))[0]?.id as string;
    vi.setSystemTime(Date.now() + CHANGE_LEASE_MS);
    // The other change finds the hold expired and reads the file it wants to replace. Meanwhile
    // the first one wakes up and goes on.
    let second = first;
    const read = store.skillFiles.read;
    vi.spyOn(store.skillFiles, "read").mockImplementationOnce(async (...args) => {
      second = stopAt("b.md");
      first.go();
      await second.reached;
      return read(...args);
    });
    await expect(write(id, "mine.md", "mine")).rejects.toMatchObject({ code: "conflict" });
    second.go();
    const { sizeBytes } = await creating;
    const files = await filesOf(id);
    expect(Object.keys(files)).toEqual(["SKILL.md", "a.md", "b.md"]);
    expect(sizeBytes).toBe(Object.values(files).join("").length);
  });

  test("a slow creation that lost the skill does not delete what someone else saved", async () => {
    const stop = stopAt("b.md");
    const creating = create("slow", { "b.md": "b" });
    await stop.reached;
    const id = (await store.skills.list("org_a", null))[0]?.id as string;
    vi.setSystemTime(Date.now() + CHANGE_LEASE_MS);
    await write(id, "mine.md", "mine");
    const settled = await row(id);
    stop.go();
    await expect(creating).rejects.toMatchObject({ code: "conflict" });
    expect(await row(id)).toEqual(settled);
    expect(await filesOf(id)).toMatchObject({ "mine.md": "mine" });
  });

  test("a creation that was deleted meanwhile leaves no files", async () => {
    const stop = stopAt("b.md");
    const creating = create("gone", { "b.md": "b" });
    await stop.reached;
    const id = (await store.skills.list("org_a", null))[0]?.id as string;
    await caps.api.skills.delete(admin, { id });
    stop.go();
    await expect(creating).rejects.toMatchObject({ code: "not_found" });
    expect(await filesOf(id)).toEqual({});
  });
});

describe("a change that fails", () => {
  test("settles under a new revision with everything as it was", async () => {
    const { id } = await create("steady", { "a.md": "a" });
    const [old, files] = [await row(id), await filesOf(id)];
    for (const change of [
      () => write(id, "SKILL.md", skillMd("moved")),
      () => write(id, "a.md", "longer"),
      () => caps.api.skills.deleteFile(admin, { id, path: "a.md" }),
    ]) {
      const { revision } = (await row(id)) as { revision: number };
      let failed = false;
      before = () => {
        if (failed) return;
        failed = true;
        throw new Error("drive is down");
      };
      await expect(change()).rejects.toThrow("drive is down");
      const now = (await row(id)) as { revision: number };
      expect(now).toEqual({ ...old, revision: now.revision, updatedAt: expect.any(Date) });
      expect(now.revision).toBeGreaterThan(revision);
      expect(now.revision % 2).toBe(1);
      expect(await filesOf(id)).toEqual(files);
    }
  });

  test("a file that was written goes back when the row cannot be settled", async () => {
    const { id } = await create("steady", { "a.md": "a" });
    const update = store.skills.update;
    const spy = vi.spyOn(store.skills, "update").mockImplementation(async (...args) => {
      if (args[2].revision === 3) {
        spy.mockImplementation(update);
        throw new Error("connection lost");
      }
      return update(...args);
    });
    await expect(write(id, "a.md", "b")).rejects.toThrow("connection lost");
    expect(await filesOf(id)).toMatchObject({ "a.md": "a" });
    expect(await row(id)).toMatchObject({ revision: 5, sizeBytes: skillMd("steady").length + 1 });
  });

  test("nothing is undone when the row was settled but the answer was lost", async () => {
    const { id } = await create("steady", { "a.md": "a" });
    const update = store.skills.update;
    vi.spyOn(store.skills, "update").mockImplementation(async (...args) => {
      const result = await update(...args);
      if (args[2].revision === 3) throw new Error("connection lost");
      return result;
    });
    await expect(write(id, "a.md", "bb")).rejects.toThrow("connection lost");
    expect(await filesOf(id)).toMatchObject({ "a.md": "bb" });
    expect(await row(id)).toMatchObject({ revision: 3, sizeBytes: skillMd("steady").length + 2 });
  });

  test("the skill keeps its new name when the old one was taken meanwhile", async () => {
    const { id } = await create("old");
    before = async () => {
      before = () => {};
      await create("old");
      throw new Error("drive is down");
    };
    await expect(write(id, "SKILL.md", `${skillMd("new")}more`)).rejects.toThrow("drive is down");
    expect(await filesOf(id)).toEqual({ "SKILL.md": skillMd("old") });
    // Settled, so the member can go on: writing SKILL.md again makes the two agree.
    expect(await row(id)).toMatchObject({
      name: "new",
      revision: 5,
      sizeBytes: skillMd("old").length,
    });
    await write(id, "SKILL.md", skillMd("newer"));
    expect(await row(id)).toMatchObject({ name: "newer", revision: 7 });
  });
});
