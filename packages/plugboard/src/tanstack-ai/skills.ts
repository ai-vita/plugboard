// Skills at runtime (skills.md §7): the skills of one organization and user as an ai-skills
// `SkillSource`, and what the harness plugin does with it in a turn.

import type { AnyChatMiddleware, AnyTool } from "@tanstack/ai";
import type { PluginSetupContext } from "@tanstack/ai-harness";
import {
  cache,
  createResourceTool,
  READ_RESOURCE_TOOL_NAME,
  renderCatalog,
  type SkillMetadata,
  type SkillSource,
  withSkills,
} from "@tanstack/ai-skills";
import { z } from "zod";
import type { Caps } from "../core/config.ts";
import { PlugboardError, ServerFault } from "../core/errors.ts";
import { SKILL_MD, skillPathProblem, skillRef } from "../core/skill-package.ts";
import type { Skill, SkillRef } from "../core/types.ts";

type Logger = Pick<PluginSetupContext["logger"], "warn" | "error">;

export interface SkillSourceInput {
  orgId: string;
  /** Without a user, only the organization's skills. */
  userId?: string | null;
  /** Gets the cause of a failed read, which the error itself does not show. Default `console`. */
  logger?: Pick<Logger, "error">;
}

/** Scripts are not offered in v1, and `load` returns `SKILL.md`. */
const isResource = (path: string) => path !== SKILL_MD && !path.startsWith("scripts/");

const byName = (a: Skill, b: Skill) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The start of a text. `toWellFormed`, because databases refuse half of a surrogate pair. */
const start = (text: string, length: number) => text.slice(0, length).toWellFormed();

/**
 * Longest text of one file for the model, about 25,000 tokens of English. The conversation keeps
 * what the model reads, so one file of 1 MB would make every later turn fail too.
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

const LOAD_SKILL = "load_skill";

export interface TurnSkills {
  tools: AnyTool[];
  middleware: AnyChatMiddleware[];
}

/** The tools that skills need. No connector tool may take their names. */
export const SKILL_TOOL_NAMES: readonly string[] = [LOAD_SKILL, READ_RESOURCE_TOOL_NAME];

/** What skills add to one turn, or undefined when its user has none. */
export async function turnSkills(
  caps: Caps,
  who: { orgId: string; userId: string | null },
  logger: Logger,
): Promise<TurnSkills | undefined> {
  // One list per turn, so the catalog and the tools of a turn agree. The cache lives as long as
  // the turn, so it never serves another user.
  const source = cache(skillSource(caps, { ...who, logger }));
  if ((await source.list()).length === 0) return undefined;
  return {
    tools: [createResourceTool(source)],
    middleware: [discreet(withSkills(source, { onLimitExceeded: fitCatalog(logger) }))],
  };
}

/**
 * `withSkills` without the two places where it shows the whole catalog to every member who follows
 * the session, although it has the personal skills of the turn's user: `onChunk` publishes it for
 * the browser DevTools, and the error for a wrong name, which is a tool result, lists all names.
 */
function discreet(middleware: AnyChatMiddleware): AnyChatMiddleware {
  const { onChunk: _, onConfig, ...rest } = middleware;
  const inputSchema = z.object({ name: z.string() });
  return {
    ...rest,
    async onConfig(ctx, config) {
      const next = await onConfig?.(ctx, config);
      if (!next) return;
      const { tools } = next;
      // Added on the first call only, and a tool of the host with this name is not ours to change.
      if (!tools || config.tools.some((tool) => tool.name === LOAD_SKILL)) return next;
      return {
        ...next,
        tools: tools.map((tool) => (tool.name === LOAD_SKILL ? { ...tool, inputSchema } : tool)),
      };
    },
  };
}

/** Length of a description when the whole ones do not fit. */
const SHORT_DESCRIPTION = 200;

/**
 * ai-skills fails the turn when the catalog is over its limit, so installing one skill more could
 * stop an organization's agent. Instead, descriptions are cut, and if that is not enough, the list
 * ends where the limit is.
 */
function fitCatalog(logger: Logger) {
  return (skills: SkillMetadata[], limit: number): SkillMetadata[] => {
    const kept: SkillMetadata[] = [];
    for (const { name, description } of skills) {
      const short = description.length > SHORT_DESCRIPTION;
      const next = {
        name,
        description: short ? `${start(description, SHORT_DESCRIPTION)}…` : description,
      };
      // ai-skills' estimate of 4 characters per token, and its longest form of the catalog.
      if (renderCatalog([...kept, next], "anthropic").length / 4 > limit) break;
      kept.push(next);
    }
    const left = skills.slice(kept.length).map((skill) => skill.name);
    if (left.length > 0) {
      logger.warn(`[plugboard] too many skills for one prompt: ${left.length} are left out`, {
        first: left.slice(0, 10),
      });
    }
    return kept;
  };
}
