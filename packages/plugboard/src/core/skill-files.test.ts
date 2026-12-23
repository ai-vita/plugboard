import { expect, test } from "vitest";
import { createMemoryStore } from "./memory-store.ts";
import { dbSkillFiles } from "./skill-files.ts";
import type { SkillRef } from "./types.ts";

test("dbSkillFiles keeps files in store.skillFiles under the skill id", async () => {
  const store = createMemoryStore();
  const files = dbSkillFiles(store);
  const ref: SkillRef = { id: "skl_1", orgId: "org_a", ownerUserId: null, name: "pdf" };
  const other: SkillRef = { ...ref, id: "skl_2" };
  const text = (s: string) => new TextEncoder().encode(s);

  await files.write(ref, "SKILL.md", text("---\nname: pdf\n---"));
  await files.write(ref, "references/a.md", text("a"));
  await files.write(other, "SKILL.md", text("x"));

  expect(await files.list(ref)).toEqual([
    { path: "SKILL.md", size: 17 },
    { path: "references/a.md", size: 1 },
  ]);
  expect(await store.skillFiles.read("skl_1", "references/a.md")).toEqual(text("a"));
  expect(await files.read(ref, "missing")).toBeNull();

  await files.delete(ref, "references/a.md");
  expect(await files.list(ref)).toEqual([{ path: "SKILL.md", size: 17 }]);
  await files.delete(ref);
  expect(await files.list(ref)).toEqual([]);
  expect(await files.list(other)).toEqual([{ path: "SKILL.md", size: 1 }]);
});
