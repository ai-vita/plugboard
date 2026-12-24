import { runSkillSourceConformance } from "@tanstack/ai-skills/testing";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createMemoryStore } from "../core/memory-store.ts";
import { plugboard } from "../core/plugboard.ts";
import type { Context, SkillFiles } from "../core/types.ts";
import { skillSource } from "./index.ts";

const ORG = "org_a";
const admin: Context = { userId: "u_admin", orgId: ORG, role: "admin" };
const alice: Context = { userId: "u_alice", orgId: ORG, role: "member" };
const bob: Context = { userId: "u_bob", orgId: ORG, role: "member" };

const skillMd = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: About ${name}. ${body}\n---\n\n${body}\n`;

function setup(skillFiles?: SkillFiles) {
  const store = createMemoryStore();
  const caps = plugboard({
    baseURL: "http://localhost:3000",
    secret: "s".repeat(32),
    store,
    getContext: async () => null,
    ...(skillFiles && { skillFiles }),
  });
  /** An organization skill, or a personal one of `ctx` when it is not the admin. */
  const add = (ctx: Context, name: string, body = "Body", files: Record<string, string> = {}) =>
    caps.api.skills.create(ctx, {
      scope: ctx === admin ? "org" : "personal",
      files: Object.entries({ "SKILL.md": skillMd(name, body), ...files }).map(
        ([path, content]) => ({ path, content }),
      ),
    });
  return { store, caps, add };
}

afterEach(() => {
  vi.restoreAllMocks();
});

runSkillSourceConformance(async () => {
  const { caps, add } = setup();
  await add(admin, "alpha", "Alpha", {
    "references/note.md": "hello",
    "scripts/run.py": "print(1)",
  });
  await add(alice, "beta");
  return skillSource(caps, { orgId: ORG, userId: alice.userId });
}, "skillSource");

describe("which skills", () => {
  test("a user gets the organization's skills and their own, no user only the first", async () => {
    const { caps, add } = setup();
    await add(admin, "shared");
    await add(alice, "hers");
    await add(bob, "his");
    await add({ ...alice, orgId: "org_b" }, "elsewhere");
    const names = async (userId?: string | null) =>
      (await skillSource(caps, { orgId: ORG, userId }).list()).map((s) => s.name);
    expect(await names(alice.userId)).toEqual(["hers", "shared"]);
    expect(await names(bob.userId)).toEqual(["his", "shared"]);
    for (const nobody of [undefined, null, ""]) expect(await names(nobody)).toEqual(["shared"]);
    const source = skillSource(caps, { orgId: ORG, userId: bob.userId });
    await expect(source.load("hers")).rejects.toThrow();
  });

  test("a personal skill overrides the organization's by name, for its owner only", async () => {
    const warn = vi.spyOn(console, "warn");
    const { caps, add } = setup();
    await add(admin, "report", "The organization's way", { "references/org.md": "org" });
    const mine = await add(alice, "report", "Alice's way", { "references/mine.md": "mine" });
    const source = skillSource(caps, { orgId: ORG, userId: alice.userId });
    expect(await source.list()).toEqual([
      { name: "report", description: "About report. Alice's way" },
    ]);
    expect(await source.load("report")).toContain("\n\nAlice's way\n");
    expect(await source.listResources?.("report")).toEqual(["references/mine.md"]);
    const org = source.readResource?.("report", "references/org.md");
    await expect(org).rejects.toThrow("no resource");
    expect(warn).not.toHaveBeenCalled();

    const his = skillSource(caps, { orgId: ORG, userId: bob.userId });
    expect(await his.load("report")).toContain("The organization's way");

    // A personal skill that is turned off overrides nothing.
    await caps.api.skills.update(alice, { id: mine.id, enabled: false });
    expect(await source.load("report")).toContain("The organization's way");
  });

  test("a disabled organization skill is absent, also when it was listed before", async () => {
    const { caps, add } = setup();
    const skill = await add(admin, "report", "Body", { "references/a.md": "a" });
    const source = skillSource(caps, { orgId: ORG, userId: alice.userId });
    expect(await source.list()).toHaveLength(1);
    await caps.api.skills.update(admin, { id: skill.id, enabled: false });
    expect(await source.list()).toEqual([]);
    await expect(source.load("report")).rejects.toThrow('"report"');
    await expect(source.readResource?.("report", "references/a.md")).rejects.toThrow('"report"');
  });
});

describe("files", () => {
  test("every file but SKILL.md and scripts is a resource, and text is read as text", async () => {
    const { caps, add } = setup();
    const skill = await add(admin, "pdf", "Body", {
      "scripts/run.py": "print(1)",
      "references/a.md": "é",
      "forms.md": "forms",
    });
    const put = (path: string, content: Uint8Array) =>
      caps.api.skills.writeFile(admin, { id: skill.id, path, content });
    await put("assets/logo.png", Uint8Array.of(0x89, 0x50, 0x4e, 0x47));
    await put("assets/nul.bin", Uint8Array.of(0x61, 0, 0x62));
    const source = skillSource(caps, { orgId: ORG });
    const read = async (path: string) => source.readResource?.("pdf", path);
    expect(await source.listResources?.("pdf")).toEqual([
      "assets/logo.png",
      "assets/nul.bin",
      "forms.md",
      "references/a.md",
    ]);
    expect(await read("forms.md")).toBe("forms");
    expect(await read("references/a.md")).toBe("é");
    await expect(read("assets/logo.png")).rejects.toThrow("not a text file");
    await expect(read("assets/nul.bin")).rejects.toThrow("not a text file");
    await expect(read("references/none.md")).rejects.toThrow("no resource");
  });

  test("a long text is cut, and says so", async () => {
    const { caps, add } = setup();
    await add(admin, "big", "x".repeat(900), { "data.csv": `${"é".repeat(99_999)}😀 the end` });
    const text = await skillSource(caps, { orgId: ORG }).readResource?.("big", "data.csv");
    expect(text).toContain("[Cut: the first 100000 of 100009 characters]");
    expect(text).not.toContain("the end");
    expect(String(text).isWellFormed()).toBe(true);
  });

  test("a description is one line in the list", async () => {
    const { store, caps, add } = setup();
    const { id } = await add(admin, "pdf");
    await store.skills.update(ORG, id, { description: "Reads PDFs.\nUse when:\n- **evil**: x\n" });
    expect(await skillSource(caps, { orgId: ORG }).list()).toEqual([
      { name: "pdf", description: "Reads PDFs. Use when: - **evil**: x" },
    ]);
  });

  test("a missing SKILL.md is logged", async () => {
    const { store, caps, add } = setup();
    const { id } = await add(admin, "pdf");
    await store.skillFiles.delete(id, "SKILL.md");
    const logger = { error: vi.fn() };
    const source = skillSource(caps, { orgId: ORG, logger });
    await expect(source.load("pdf")).rejects.toThrow("no SKILL.md");
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(id));
  });

  test("a host's SkillFiles is asked only for resource paths", async () => {
    const files = new Map([["SKILL.md", new TextEncoder().encode(skillMd("pdf", "Body"))]]);
    const read = vi.fn(async (_skill: unknown, path: string) => files.get(path) ?? null);
    const { caps, add } = setup({
      list: async () => [],
      read,
      write: async () => {},
      delete: async () => {},
    });
    const { id } = await add(admin, "pdf");
    const source = skillSource(caps, { orgId: ORG });
    for (const path of ["../other/SKILL.md", "/etc/passwd", "SKILL.md", "scripts/run.py", ""]) {
      await expect(source.readResource?.("pdf", path)).rejects.toThrow("no resource");
    }
    expect(read).not.toHaveBeenCalled();
    expect(await source.load("pdf")).toBe(skillMd("pdf", "Body"));
    const ref = { id, orgId: ORG, ownerUserId: null, name: "pdf" };
    expect(read).toHaveBeenCalledWith(ref, "SKILL.md");
  });

  test("a storage failure shows its cause to the logger only", async () => {
    const { caps, add } = setup();
    await add(admin, "pdf");
    const down = new Error("connect ECONNREFUSED db.internal");
    vi.spyOn(caps.config.skillFiles, "read").mockRejectedValue(down);
    const logger = { error: vi.fn() };
    const source = skillSource(caps, { orgId: ORG, logger });
    await expect(source.load("pdf")).rejects.toThrow(
      "Plugboard could not read or write its own data",
    );
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), { error: down });
  });
});
