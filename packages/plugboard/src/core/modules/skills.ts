// Owner: #19 (skill storage). Implements the routes of the route table whose module is "skills":
// authored skills, listing, reading, editing and deleting skills and their files (skills.md §2,
// §4, §6; http-api.md §1). The generated route wrappers are enough, so the module has no routes;
// the handler serves file bytes as security.md §3 says.

import { PlugboardError } from "../errors.ts";
import type { Module } from "../module.ts";
import {
  assertSkillPath,
  createSkillFromFiles,
  parseSkillMd,
  pathClash,
  SKILL_LIMITS,
  SKILL_MD,
  skillManageAction,
  skillRef,
  skillScope,
  toSkillView,
} from "../skill-package.ts";
import type { Context, ResourceRef, Skill, SkillPatch } from "../types.ts";

function resourceOf(skill: Skill): ResourceRef {
  return { type: "skill", id: skill.id, ownerUserId: skill.ownerUserId };
}

/**
 * What every content change sets: the next revision and the new size, and a GitHub skill whose
 * files are edited becomes an authored one (skills.md §5).
 */
function contentPatch(skill: Skill, sizeBytes: number): SkillPatch {
  return {
    revision: skill.revision + 1,
    sizeBytes,
    ...(skill.source.type === "github" ? { source: { type: "authored" as const } } : {}),
  };
}

function invalidPath(message: string): PlugboardError<"validation"> {
  return new PlugboardError("validation", message, {
    issues: [{ code: "custom", path: ["path"], message }],
  });
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export const skillsModule: Module = {
  routes: [],
  api: (deps) => {
    const { store, authorize, config } = deps;

    /** Another member's personal skill is not visible: `not_found`, like a missing one. */
    async function loadVisible(ctx: Context, id: string): Promise<Skill> {
      const skill = await store.skills.get(ctx.orgId, id);
      if (!skill || (skill.ownerUserId !== null && skill.ownerUserId !== ctx.userId)) {
        throw new PlugboardError("not_found", "Skill not found");
      }
      return skill;
    }

    async function loadForRead(ctx: Context, id: string): Promise<Skill> {
      const skill = await loadVisible(ctx, id);
      await authorize(ctx, "skill.read", resourceOf(skill));
      return skill;
    }

    async function loadForManage(ctx: Context, id: string): Promise<Skill> {
      const skill = await loadVisible(ctx, id);
      await authorize(ctx, skillManageAction(skillScope(skill)), resourceOf(skill));
      return skill;
    }

    /**
     * Updates the row first, so a renamed `SKILL.md` that hits `conflict` changes nothing, then
     * changes the file. If that fails, the row's name, description, size and source go back; the
     * revision stays incremented, which only makes readers reload.
     */
    async function changeContent(
      skill: Skill,
      patch: SkillPatch,
      change: (updated: Skill) => Promise<void>,
    ): Promise<void> {
      const updated = await store.skills.update(skill.orgId, skill.id, patch);
      try {
        await change(updated);
      } catch (error) {
        await store.skills
          .update(skill.orgId, skill.id, {
            name: skill.name,
            description: skill.description,
            sizeBytes: skill.sizeBytes,
            source: skill.source,
          })
          .catch(() => {});
        throw error;
      }
    }

    return {
      skills: {
        async list(ctx) {
          await authorize(ctx, "skill.read");
          const rows = await store.skills.list(ctx.orgId, ctx.userId);
          rows.sort(
            (a, b) => a.name.localeCompare(b.name) || skillScope(a).localeCompare(skillScope(b)),
          );
          return { items: rows.map(toSkillView) };
        },

        async create(ctx, input) {
          const encoder = new TextEncoder();
          const skill = await createSkillFromFiles(deps, ctx, {
            scope: input.scope,
            files: input.files.map((f) => ({ path: f.path, content: encoder.encode(f.content) })),
            source: { type: "authored" },
          });
          return toSkillView(skill);
        },

        async get(ctx, input) {
          const skill = await loadForRead(ctx, input.id);
          const files = await config.skillFiles.list(skillRef(skill));
          return {
            ...toSkillView(skill),
            files: files.map((f) => ({ path: f.path, size: f.size })).sort(byPath),
          };
        },

        async readFile(ctx, input) {
          const skill = await loadForRead(ctx, input.id);
          assertSkillPath(input.path);
          return config.skillFiles.read(skillRef(skill), input.path);
        },

        async writeFile(ctx, input) {
          const skill = await loadForManage(ctx, input.id);
          assertSkillPath(input.path);
          if (input.content.byteLength > SKILL_LIMITS.fileBytes) {
            throw new PlugboardError("too_large", `${input.path} is larger than 1 MB`, {
              limit: SKILL_LIMITS.fileBytes,
            });
          }

          const others = (await config.skillFiles.list(skillRef(skill))).filter(
            (f) => f.path !== input.path,
          );
          if (others.length + 1 > SKILL_LIMITS.files) {
            throw new PlugboardError(
              "too_large",
              `A skill has at most ${SKILL_LIMITS.files} files`,
              {
                limit: SKILL_LIMITS.files,
              },
            );
          }
          const sizeBytes = others.reduce((sum, f) => sum + f.size, 0) + input.content.byteLength;
          if (sizeBytes > SKILL_LIMITS.totalBytes) {
            throw new PlugboardError("too_large", "A skill is at most 5 MB in total", {
              limit: SKILL_LIMITS.totalBytes,
            });
          }
          const clash = pathClash(
            input.path,
            others.map((f) => f.path),
          );
          if (clash) {
            throw invalidPath(
              `${input.path} and ${clash} cannot both exist: one is a directory of the other`,
            );
          }

          const patch = contentPatch(skill, sizeBytes);
          if (input.path === SKILL_MD) {
            // Rewriting SKILL.md re-validates it and renames the skill (http-api.md §1).
            const frontmatter = parseSkillMd(input.content, ["content"]);
            patch.name = frontmatter.name;
            patch.description = frontmatter.description;
          }
          await changeContent(skill, patch, (updated) =>
            config.skillFiles.write(skillRef(updated), input.path, input.content),
          );
        },

        async deleteFile(ctx, input) {
          const skill = await loadForManage(ctx, input.id);
          assertSkillPath(input.path);
          if (input.path === SKILL_MD) throw invalidPath(`${SKILL_MD} cannot be deleted`);
          const files = await config.skillFiles.list(skillRef(skill));
          const file = files.find((f) => f.path === input.path);
          if (!file) throw new PlugboardError("not_found", "File not found");
          const sizeBytes = files.reduce((sum, f) => sum + f.size, 0) - file.size;
          await changeContent(skill, contentPatch(skill, sizeBytes), (updated) =>
            config.skillFiles.delete(skillRef(updated), input.path),
          );
        },

        async update(ctx, input) {
          const skill = await loadForManage(ctx, input.id);
          const updated = await store.skills.update(skill.orgId, skill.id, {
            enabled: input.enabled,
          });
          return toSkillView(updated);
        },

        /** Row first, then files (contracts.md §4), so a skill never exists without its files. */
        async delete(ctx, input) {
          const skill = await loadForManage(ctx, input.id);
          await store.skills.delete(skill.orgId, skill.id);
          await config.skillFiles.delete(skillRef(skill));
        },
      },
    };
  },
};
