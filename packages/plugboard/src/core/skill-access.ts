// Loading a skill for a caller, shared by the modules that serve skills ("skills" and
// "skill-sources"), so both hide and authorize them the same way.

import { PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import { skillManageAction, skillScope } from "./skill-package.ts";
import type { Context, ResourceRef, Skill } from "./types.ts";

export interface SkillAccess {
  /** The skill, after authorizing `skill.read`. */
  loadForRead(ctx: Context, id: string): Promise<Skill>;
  /** The skill, after authorizing its scope's manage action. */
  loadForManage(ctx: Context, id: string): Promise<Skill>;
}

export function createSkillAccess({
  store,
  authorize,
}: Pick<ModuleDeps, "store" | "authorize">): SkillAccess {
  /** Another member's personal skill is not visible: `not_found`, like a missing one. */
  async function loadVisible(ctx: Context, id: string): Promise<Skill> {
    const skill = await store.skills.get(ctx.orgId, id);
    if (!skill || (skill.ownerUserId !== null && skill.ownerUserId !== ctx.userId)) {
      throw new PlugboardError("not_found", "Skill not found");
    }
    return skill;
  }

  return {
    async loadForRead(ctx, id) {
      const skill = await loadVisible(ctx, id);
      await authorize(ctx, "skill.read", resourceOf(skill));
      return skill;
    },
    async loadForManage(ctx, id) {
      const skill = await loadVisible(ctx, id);
      await authorize(ctx, skillManageAction(skillScope(skill)), resourceOf(skill));
      return skill;
    },
  };
}

function resourceOf(skill: Skill): ResourceRef {
  return { type: "skill", id: skill.id, ownerUserId: skill.ownerUserId };
}
