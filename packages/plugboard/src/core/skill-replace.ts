// Replacing every file of a skill in place (skills.md §5), for updates from GitHub.

import type { ModuleDeps } from "./module.ts";
import { changeSkillFiles } from "./skill-change.ts";
import { checkSkillFiles, type SkillFileInput, skillRef } from "./skill-package.ts";
import type { Skill, SkillSource } from "./types.ts";

/**
 * Makes `files` the whole content of `skill` and `source` its source, and returns the new row.
 * The caller has authorized the change; `skill` is the row it decided on, so `conflict` when the
 * skill has changed since. Everything is checked before anything is written. `source` comes last,
 * so an update that is cut off still reads as "update available" and the next one completes it.
 */
export async function replaceSkillFiles(
  deps: Pick<ModuleDeps, "store" | "config">,
  skill: Skill,
  files: readonly SkillFileInput[],
  source: SkillSource,
): Promise<Skill> {
  const { frontmatter, sizeBytes } = checkSkillFiles(files, (i) => [
    "files",
    (files[i] as SkillFileInput).path,
  ]);
  const contents = new Map<string, Uint8Array | null>();
  for (const { path } of await deps.config.skillFiles.list(skillRef(skill))) {
    contents.set(path, null);
  }
  for (const { path, content } of files) contents.set(path, content);
  return changeSkillFiles(deps, skill, {
    patch: { name: frontmatter.name, description: frontmatter.description, sizeBytes },
    files: contents,
    source,
  });
}
