// Skills at runtime (skills.md §7): the skills of one organization and user as an ai-skills
// `SkillSource`.

import type { PluginSetupContext } from "@tanstack/ai-harness";
import type { SkillSource } from "@tanstack/ai-skills";
import type { Caps } from "../core/config.ts";
import { PlugboardError, ServerFault } from "../core/errors.ts";
import { SKILL_MD, skillPathProblem, skillRef } from "../core/skill-package.ts";
import type { Skill, SkillRef } from "../core/types.ts";

export interface SkillSourceInput {
  orgId: string;
  /** Without a user, only the organization's skills. */
  userId?: string | null;
  /** Gets the cause of a failed read, which the error itself does not show. Default `console`. */
  logger?: Pick<PluginSetupContext["logger"], "error">;
}

/** Scripts are not offered in v1, and `load` returns `SKILL.md`. */
const isResource = (path: string) => path !== SKILL_MD && !path.startsWith("scripts/");

const byName = (a: Skill, b: Skill) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The start of a text. `toWellFormed`, because databases refuse half of a surrogate pair. */
const start = (text: string, length: number) => text.slice(0, length).toWellFormed();

/**
 * Longest text of one file for the model, about 25,000 tokens. The conversation keeps what the
 * model reads, so one file of 1 MB would make every later turn fail too.
 */
const MAX_TEXT = 100_000;

const cut = (text: string) =>
  text.length <= MAX_TEXT
    ? text
    : `${start(text, MAX_TEXT)}\n\n[Cut: the first ${MAX_TEXT} of ${text.length} characters]`;

/**
 * The enabled skills of an organization and of one of its users, for `withSkills` of
 * `@tanstack/ai-skills`. A personal skill replaces an organization skill of the same name. `list`
 * reads no files, and nothing is kept between calls, so a skill that was disabled since the last
 * `list` no longer loads.
 */
export function skillSource(
  caps: Pick<Caps, "config">,
  { orgId, userId, logger = console }: SkillSourceInput,
): SkillSource {
  const { store, skillFiles } = caps.config;

  /** Reads Plugboard's data. The model reads the message of what this throws. */
  const own = <T>(work: () => Promise<T>): Promise<T> =>
    ServerFault.tag(work).catch((error: unknown) => {
      if (error instanceof ServerFault) {
        logger.error("[plugboard] could not read skills", { error: error.cause });
      }
      throw error;
    });

  /** Personal skills first, then the organization's that none of them overrides, each by name. */
  async function skills(): Promise<Skill[]> {
    const rows = await own(() => store.skills.list(orgId, userId || null)); // "" is not a user
    const enabled = rows.filter((skill) => skill.enabled).sort(byName);
    const personal = enabled.filter((skill) => skill.ownerUserId !== null);
    const taken = new Set(personal.map((skill) => skill.name));
    return [
      ...personal,
      ...enabled.filter((skill) => skill.ownerUserId === null && !taken.has(skill.name)),
    ];
  }

  async function find(name: string): Promise<SkillRef> {
    const skill = (await skills()).find((s) => s.name === name);
    if (!skill) throw new PlugboardError("not_found", `There is no skill named "${name}"`);
    return skillRef(skill);
  }

  return {
    async list() {
      // One line each, because the catalog of most models is a Markdown list.
      return (await skills()).map(({ name, description }) => ({
        name,
        description: description.replace(/\s+/g, " ").trim(),
      }));
    },

    async load(name) {
      const ref = await find(name);
      const content = await own(() => skillFiles.read(ref, SKILL_MD));
      if (content) return cut(new TextDecoder().decode(content));
      logger.error(`[plugboard] skill ${ref.id} has no ${SKILL_MD}`);
      throw new PlugboardError("not_found", `Skill "${name}" has no ${SKILL_MD}`);
    },

    async listResources(name) {
      const ref = await find(name);
      const files = await own(() => skillFiles.list(ref));
      return files
        .map((file) => file.path)
        .filter(isResource)
        .sort();
    },

    async readResource(name, path) {
      const ref = await find(name);
      // Checked before the read, because a host's `SkillFiles` may not expect any other path.
      const content =
        skillPathProblem(path) === null && isResource(path)
          ? await own(() => skillFiles.read(ref, path))
          : null;
      if (!content) {
        throw new PlugboardError("not_found", `Skill "${name}" has no resource "${path}"`);
      }
      const text = asText(content);
      if (text !== undefined) return cut(text);
      // ai-skills would hand it to the model as base64, which no model can use.
      throw new Error(`"${path}" of skill "${name}" is not a text file, so it cannot be read`);
    },
  };
}

/** The content as text, or undefined for a binary file: not UTF-8, or with a NUL. */
function asText(content: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}
