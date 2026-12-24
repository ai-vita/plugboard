// Owner: #20 (skill sources). Implements the routes of the route table whose module is
// "skill-sources": install from GitHub, zip upload, search and updates (skills.md §3, §5). The
// generated route wrappers are enough, so the module has no routes.

import { PlugboardError } from "../errors.ts";
import type { Module, ModuleDeps } from "../module.ts";
import { createSkillAccess } from "../skill-access.ts";
import { findSkillDir, invalidInput, readTarballDir, readZip } from "../skill-archive.ts";
import {
  type GitHubSkillTarget,
  type GitHubTarget,
  parseGitHubInput,
  resolveCommit,
  withTarball,
} from "../skill-github.ts";
import {
  createSkillFromFiles,
  SKILL_MD,
  type SkillFileInput,
  skillManageAction,
  toSkillView,
} from "../skill-package.ts";
import { replaceSkillFiles } from "../skill-replace.ts";
import { searchSkills } from "../skill-search.ts";
import type { Skill, SkillSource } from "../types.ts";

type GitHubSource = Extract<SkillSource, { type: "github" }>;

export const skillSourcesModule: Module = {
  routes: [],
  api: (deps) => {
    const { authorize, config } = deps;
    const { loadForRead, loadForManage } = createSkillAccess(deps);

    return {
      skills: {
        async search(ctx, input) {
          // With search turned off the route answers as if it did not exist, like registry search.
          if (!config.skillSearch.enabled) {
            throw new PlugboardError("not_found", "skill search is turned off");
          }
          await authorize(ctx, "skill.read");
          return { items: await searchSkills(deps, input.q) };
        },

        async install(ctx, input) {
          // Before any request to GitHub; createSkillFromFiles is reached only after the download.
          await authorize(ctx, skillManageAction(input.scope));
          const target = parseGitHubInput(input);
          const commit = await resolveCommit(deps, target);
          const path = await skillPath(deps, target, commit);
          const files = await downloadSkill(deps, target, commit, path);
          const skill = await createSkillFromFiles(deps, ctx, {
            scope: input.scope,
            files,
            source: { type: "github", repo: target.repo, path, ref: target.ref, commit },
            issuePathOf: (i) => ["files", (files[i] as SkillFileInput).path],
          });
          return toSkillView(skill);
        },

        async upload(ctx, input) {
          await authorize(ctx, skillManageAction(input.scope));
          const files = await readZip(input.file);
          const skill = await createSkillFromFiles(deps, ctx, {
            scope: input.scope,
            files,
            source: { type: "upload" },
            issuePathOf: (i) => ["file", (files[i] as SkillFileInput).path],
          });
          return toSkillView(skill);
        },

        async checkUpdate(ctx, input) {
          const source = githubSource(await loadForRead(ctx, input.id));
          const latest = await resolveCommit(deps, source);
          return { current: source.commit, latest, updateAvailable: latest !== source.commit };
        },

        async applyUpdate(ctx, input) {
          const skill = await loadForManage(ctx, input.id);
          const source = githubSource(skill);
          const commit = await resolveCommit(deps, source);
          if (commit === source.commit) return toSkillView(skill);
          const files = await downloadSkill(deps, source, commit, source.path);
          // The download can take a minute; an edit made meanwhile must not be overwritten.
          const current = await deps.store.skills.get(skill.orgId, skill.id);
          if (current?.revision !== skill.revision) {
            throw new PlugboardError("conflict", "The skill changed during the update");
          }
          return toSkillView(await replaceSkillFiles(deps, skill, files, { ...source, commit }));
        },
      },
    };
  },
};

function githubSource(skill: Skill): GitHubSource {
  if (skill.source.type !== "github") {
    throw invalidInput("Only a skill installed from GitHub can be updated", ["id"]);
  }
  return skill.source;
}

/** The skill's folder: given, or looked up by name in the repository. */
async function skillPath(
  deps: ModuleDeps,
  target: GitHubSkillTarget,
  commit: string,
): Promise<string> {
  const { skill } = target;
  if (skill === undefined) return target.path;
  const dir = await withTarball(deps, target, commit, (tarball) => findSkillDir(tarball, skill));
  if (dir === null) {
    throw invalidInput(`${target.repo} has no skill called ${skill}`, ["skill"]);
  }
  return dir;
}

async function downloadSkill(
  deps: ModuleDeps,
  target: GitHubTarget,
  commit: string,
  path: string,
): Promise<SkillFileInput[]> {
  const files = await withTarball(deps, target, commit, (tarball) => readTarballDir(tarball, path));
  if (!files.some((file) => file.path === SKILL_MD)) {
    const folder = path || "its root folder";
    throw invalidInput(`${target.repo} has no ${SKILL_MD} in ${folder}`, ["path"]);
  }
  return files;
}
