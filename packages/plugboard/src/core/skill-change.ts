// Changing the files of a skill, one change at a time (skills.md §4). A host's `SkillFiles` can be
// any storage, so no transaction covers the `pb_skill` row and the files together. The row's
// `revision` stands in for one: odd when the skill is settled, even while a change is made. A
// change takes the skill by moving it from the revision that it was planned on to the next even
// one, in one compare-and-swap, and settles it under the next odd one. So nothing else can change
// between the checks of a change and its writes, and a reader that caches by revision never keeps
// half-changed content under a settled revision.

import { isPlugboardError, PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import { type Store, skillRef } from "./store.ts";
import type { Skill, SkillPatch, SkillSource } from "./types.ts";

/**
 * How long a change holds the skill without a sign of life. After that its process is taken for
 * dead, and the next change goes ahead.
 */
export const CHANGE_LEASE_MS = 120_000;
/** A long change renews its hold this often, between two files. */
const RENEW_MS = 30_000;

/** The `revision` of a skill whose first files are being written; it settles at 1. */
export const NEW_SKILL_REVISION = 0;

async function isBeingChanged(store: Store, skill: Skill): Promise<boolean> {
  if (skill.revision % 2 !== 0) return false;
  // Read again: the change may have renewed its hold, which keeps the revision, since `skill` was
  // loaded.
  const now = await store.skills.get(skill.orgId, skill.id);
  return now !== null && Date.now() - now.updatedAt.getTime() < CHANGE_LEASE_MS;
}

/** The hold on a skill whose row, as given, has an even revision. */
export function holdSkill(store: Store, row: Skill) {
  const update = (patch: SkillPatch) => store.skills.update(row.orgId, row.id, patch, row.revision);
  let renewedAt = Date.now();
  /** `conflict` when another change took the skill over, `not_found` when it was deleted. */
  async function renew(): Promise<void> {
    await update({});
    renewedAt = Date.now();
  }
  return {
    renew,
    async renewIfDue(): Promise<void> {
      if (Date.now() - renewedAt >= RENEW_MS) await renew();
    },
    settle: (patch: SkillPatch = {}) => update({ ...patch, revision: row.revision + 1 }),
  };
}

export interface SkillChange {
  /** What the row gets before the files change, so a name that is taken changes nothing. */
  patch: SkillPatch;
  /** New contents by path; null deletes the file. Other files stay. */
  files: ReadonlyMap<string, Uint8Array | null>;
  /** A source that the row gets only once every file is in place. */
  source?: SkillSource;
}

/**
 * Applies a change that the caller has authorized and checked against the files of `skill`, and
 * returns the new row. `skill` must have been loaded before the files were read for those checks.
 * `conflict` when it has changed since, or is being changed.
 *
 * If a step fails, the files and the row go back to what they were, under a new revision. A change
 * that lost its hold, or whose skill was deleted, puts nothing back.
 */
export async function changeSkillFiles(
  { store, config }: Pick<ModuleDeps, "store" | "config">,
  skill: Skill,
  { patch, files, source }: SkillChange,
): Promise<Skill> {
  if (await isBeingChanged(store, skill)) {
    throw new PlugboardError("conflict", "The skill is being changed; try again in a moment");
  }
  const { skillFiles } = config;
  const before = new Map<string, Uint8Array>();
  for (const path of files.keys()) {
    const content = await skillFiles.read(skillRef(skill), path);
    if (content) before.set(path, content);
  }

  // From an even revision, which an abandoned change left, to the next even one.
  const revision = skill.revision + (skill.revision % 2 === 0 ? 2 : 1);
  const row = await store.skills.update(
    skill.orgId,
    skill.id,
    { ...patch, revision },
    skill.revision,
  );
  const ref = skillRef(row);
  const hold = holdSkill(store, row);
  const touched: string[] = [];
  try {
    // Files that go are deleted first: a new `a/b.md` cannot be written beside an old file `a`
    // (skills.md §6). A file that has its content already is left alone.
    for (const [path, content] of files) {
      if (content !== null || !before.has(path)) continue;
      await hold.renewIfDue();
      touched.push(path);
      await skillFiles.delete(ref, path);
    }
    for (const [path, content] of files) {
      const old = before.get(path);
      if (content === null || (old && Buffer.compare(old, content) === 0)) continue;
      await hold.renewIfDue();
      touched.push(path);
      await skillFiles.write(ref, path, content);
    }
    return await hold.settle(source ? { source } : {});
  } catch (error) {
    await undo();
    throw error;
  }

  /** Best effort, file by file, so that one failure does not keep the rest from coming back. */
  async function undo(): Promise<void> {
    try {
      // Fails when the skill is no longer this change's to restore, also because `settle` did
      // reach the store.
      await hold.renew();
      for (const path of touched) {
        if (before.has(path)) continue;
        await hold.renewIfDue();
        await skillFiles.delete(ref, path).catch(() => {});
      }
      for (const path of touched) {
        const content = before.get(path);
        if (!content) continue;
        await hold.renewIfDue();
        await skillFiles.write(ref, path, content).catch(() => {});
      }
      const { name, description, sizeBytes } = skill;
      const old = { description, sizeBytes, source: skill.source };
      await hold.settle({ ...old, name }).catch((error) => {
        // Another skill took the old name meanwhile. This one keeps the new name until its
        // SKILL.md is written again.
        if (isPlugboardError(error, "conflict") && error.details?.field === "name") {
          return hold.settle(old);
        }
        throw error;
      });
    } catch (error) {
      // Deleted meanwhile: what was written since would be left without a row.
      if (isPlugboardError(error, "not_found")) await skillFiles.delete(ref).catch(() => {});
    }
  }
}
