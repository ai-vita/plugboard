// Replacing every file of a skill in place (skills.md §5), for updates from GitHub.

import type { ModuleDeps } from "./module.ts";
import { checkSkillFiles, type SkillFileInput, skillRef } from "./skill-package.ts";
import type { Skill, SkillSource } from "./types.ts";

/**
 * Makes `files` the whole content of `skill` and `source` its source, and returns the new row.
 * The caller has authorized the change. Everything is checked first; then the row gets the next
 * `revision` and the new name and description, so a name that is taken is `conflict` before any
 * file changes; then the files change; `source` comes last, so an update that is cut off still
 * reads as "update available" and the next one completes it. An edit made meanwhile keeps the
 * source it set, `authored`, so that no later update overwrites it.
 *
 * If a step fails, the files and the row go back to what they were, under one more `revision`,
 * because a reader may have cached the half-changed content of the last one.
 */
export async function replaceSkillFiles(
  { store, config }: Pick<ModuleDeps, "store" | "config">,
  skill: Skill,
  files: readonly SkillFileInput[],
  source: SkillSource,
): Promise<Skill> {
  const { frontmatter, sizeBytes } = checkSkillFiles(files, (i) => [
    "files",
    (files[i] as SkillFileInput).path,
  ]);
  const { skillFiles } = config;
  const before = new Map<string, Uint8Array>();
  for (const { path } of await skillFiles.list(skillRef(skill))) {
    const content = await skillFiles.read(skillRef(skill), path);
    if (content) before.set(path, content);
  }
  const after = new Map(files.map((file) => [file.path, file.content]));

  const updated = await store.skills.update(skill.orgId, skill.id, {
    name: frontmatter.name,
    description: frontmatter.description,
    revision: skill.revision + 1,
    sizeBytes,
  });
  const ref = skillRef(updated);
  const touched: string[] = [];
  try {
    // Files that go are deleted first: a new `a/b.md` cannot be written beside an old file `a`
    // (skills.md §6). A file that stays the same is left alone.
    for (const path of before.keys()) {
      if (after.has(path)) continue;
      touched.push(path);
      await skillFiles.delete(ref, path);
    }
    for (const [path, content] of after) {
      const current = before.get(path);
      if (current && Buffer.compare(current, content) === 0) continue;
      touched.push(path);
      await skillFiles.write(ref, path, content);
    }
    const current = await store.skills.get(skill.orgId, skill.id);
    if (current && current.revision !== updated.revision) return current;
    return await store.skills.update(skill.orgId, skill.id, { source });
  } catch (error) {
    await restore();
    throw error;
  }

  /** Best effort, step by step, so that one failure does not keep the rest from coming back. */
  async function restore(): Promise<void> {
    const current = await store.skills.get(skill.orgId, skill.id).catch(() => skill);
    if (!current) {
      // The skill was deleted meanwhile; what was written since would be left without a row.
      await skillFiles.delete(ref).catch(() => {});
      return;
    }
    for (const path of touched) {
      if (!before.has(path)) await skillFiles.delete(ref, path).catch(() => {});
    }
    for (const path of touched) {
      const content = before.get(path);
      if (content) await skillFiles.write(ref, path, content).catch(() => {});
    }
    await store.skills
      .update(skill.orgId, skill.id, {
        name: skill.name,
        description: skill.description,
        source: skill.source,
        sizeBytes: skill.sizeBytes,
        revision: updated.revision + 1,
      })
      .catch(() => {});
  }
}
