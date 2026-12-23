// Skill packages (skills.md §1, §4, §6): the SKILL.md frontmatter, the path and size rules, and
// storing a validated file set as a new skill. Owned by the skills storage issue (#19); the skill
// sources (#20) validate GitHub and zip installs with the same functions.

import { parseDocument } from "yaml";
import { z } from "zod";
import { PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import type { Context, Skill, SkillRef, SkillSource } from "./types.ts";
import type { SkillView } from "./views.ts";

const MB = 1024 * 1024;

/** skills.md §6. Sizes are uncompressed bytes; 1 MB = 1,048,576 bytes. */
export const SKILL_LIMITS = {
  totalBytes: 5 * MB,
  fileBytes: MB,
  files: 500,
  pathLength: 512,
} as const;

export const SKILL_MD = "SKILL.md";

/** Agent Skills names (skills.md §1): lowercase letters, digits and single inner hyphens. */
export const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type SkillScope = "org" | "personal";

export interface SkillFileInput {
  path: string;
  content: Uint8Array;
}

export interface SkillFrontmatter {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  "allowed-tools"?: string;
}

type IssuePath = (string | number)[];
interface Issue {
  code: "custom";
  path: IssuePath;
  message: string;
}

function invalid(message: string, issues: Issue[]): PlugboardError<"validation"> {
  return new PlugboardError("validation", message, { issues });
}

function tooLarge(message: string, limit: number): PlugboardError<"too_large"> {
  return new PlugboardError("too_large", message, { limit });
}

/** True when the string has a NUL or a lone UTF-16 surrogate, which neither database stores. */
function hasUnstorableChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 0) return true;
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/** C0 controls, DEL and C1 controls. */
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/**
 * Why a skill file path is not allowed (skills.md §6), or null when it is. Paths are relative with
 * `/` separators, at most 512 characters, without empty, `.` or `..` segments, backslashes,
 * control characters or lone surrogates.
 */
export function skillPathProblem(path: string): string | null {
  if (path.length === 0) return "Path is empty";
  if (path.length > SKILL_LIMITS.pathLength) {
    return `Path is longer than ${SKILL_LIMITS.pathLength} characters`;
  }
  if (path.startsWith("/")) return "Path must be relative";
  if (path.includes("\\")) return "Path must use / separators, not backslashes";
  if (hasControlChars(path) || hasUnstorableChars(path)) {
    return "Path has control characters or invalid Unicode";
  }
  for (const segment of path.split("/")) {
    if (segment === "") return "Path has an empty segment";
    if (segment === "." || segment === "..") return "Path has a . or .. segment";
  }
  return null;
}

/** Throws `validation` when the path breaks skills.md §6. */
export function assertSkillPath(path: string, issuePath: IssuePath = ["path"]): void {
  const problem = skillPathProblem(path);
  if (problem) throw invalid(problem, [{ code: "custom", path: issuePath, message: problem }]);
}

/** The directories a path lives in: `a/b/c.md` → `a`, `a/b`. */
function parentDirs(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/**
 * The first path of `existing` that `path` cannot sit beside because one is a directory of the
 * other (`a` and `a/b.md`), or null. Archives and file stores such as a drive cannot hold both.
 */
export function pathClash(path: string, existing: Iterable<string>): string | null {
  const dirs = new Set(parentDirs(path));
  const prefix = `${path}/`;
  for (const other of existing) {
    if (other === path) continue;
    if (dirs.has(other) || other.startsWith(prefix)) return other;
  }
  return null;
}

const frontmatterString = (field: string) =>
  z
    .string({
      error: (issue) => (issue.code === "invalid_type" ? `${field} must be a string` : undefined),
    })
    .refine((s) => !hasUnstorableChars(s), {
      message: `${field} has a NUL character or invalid Unicode`,
    });

const frontmatterSchema = z.strictObject({
  name: frontmatterString("name").min(1).max(64).regex(SKILL_NAME_RE, {
    message: "name must be lowercase letters, digits and single inner hyphens (Agent Skills spec)",
  }),
  description: frontmatterString("description").min(1).max(1024),
  license: frontmatterString("license").optional(),
  compatibility: frontmatterString("compatibility").max(500).optional(),
  metadata: z
    .record(z.string(), frontmatterString("metadata value"), {
      error: "metadata must be a map of strings to strings",
    })
    .optional(),
  "allowed-tools": frontmatterString("allowed-tools").optional(),
});

const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Parses and validates `SKILL.md` (skills.md §1): UTF-8 text that starts with a `---` YAML
 * frontmatter block. YAML 1.2 core schema, so `name: yes` stays a string and dates are not parsed;
 * unknown fields fail. Issues are reported under `issuePath`.
 */
export function parseSkillMd(
  content: Uint8Array | string,
  issuePath: IssuePath = ["content"],
): SkillFrontmatter {
  const fail = (message: string, path: IssuePath = []): never => {
    throw invalid(`Invalid ${SKILL_MD}: ${message}`, [
      { code: "custom", path: [...issuePath, ...path], message },
    ]);
  };

  let text: string;
  if (typeof content === "string") {
    text = content;
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(content);
    } catch {
      return fail("not UTF-8 text");
    }
  }
  text = text.replace(/^\uFEFF/, "");

  const match = FRONTMATTER_RE.exec(text);
  if (!match) return fail("must start with a --- frontmatter block closed by a --- line");

  const doc = parseDocument(match[1] ?? "", { version: "1.2", schema: "core", uniqueKeys: true });
  const yamlError = doc.errors[0];
  if (yamlError) return fail(`frontmatter is not valid YAML: ${yamlError.message.split("\n")[0]}`);
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 10 });
  } catch (error) {
    return fail(`frontmatter is not valid YAML: ${(error as Error).message}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return fail("frontmatter must be a YAML mapping");
  }

  const parsed = frontmatterSchema.safeParse(data);
  if (!parsed.success) {
    throw invalid(
      `Invalid ${SKILL_MD} frontmatter`,
      parsed.error.issues.map((issue) => ({
        code: "custom",
        path: [...issuePath, ...(issue.path as IssuePath)],
        message:
          issue.code === "unrecognized_keys"
            ? `Unknown frontmatter fields: ${issue.keys.join(", ")}`
            : issue.message,
      })),
    );
  }
  return parsed.data;
}

/**
 * Checks a whole file set before anything is written: paths, duplicates, file/directory clashes,
 * the limits of skills.md §6, and a valid `SKILL.md` at the root. Returns the frontmatter and the
 * total size. `issuePathOf(i)` locates file `i` in the caller's input for validation issues.
 */
export function checkSkillFiles(
  files: readonly SkillFileInput[],
  issuePathOf: (index: number) => IssuePath = (i) => ["files", i],
): { frontmatter: SkillFrontmatter; sizeBytes: number } {
  if (files.length > SKILL_LIMITS.files) {
    throw tooLarge(`A skill has at most ${SKILL_LIMITS.files} files`, SKILL_LIMITS.files);
  }
  const seen = new Set<string>();
  let sizeBytes = 0;
  let skillMd: { index: number; content: Uint8Array } | undefined;

  files.forEach((file, i) => {
    assertSkillPath(file.path, [...issuePathOf(i), "path"]);
    if (seen.has(file.path)) {
      const message = `Duplicate path ${file.path}`;
      throw invalid(message, [{ code: "custom", path: [...issuePathOf(i), "path"], message }]);
    }
    seen.add(file.path);
    if (file.content.byteLength > SKILL_LIMITS.fileBytes) {
      throw tooLarge(`${file.path} is larger than 1 MB`, SKILL_LIMITS.fileBytes);
    }
    sizeBytes += file.content.byteLength;
    if (sizeBytes > SKILL_LIMITS.totalBytes) {
      throw tooLarge("A skill is at most 5 MB in total", SKILL_LIMITS.totalBytes);
    }
    if (file.path === SKILL_MD) skillMd = { index: i, content: file.content };
  });

  files.forEach((file, i) => {
    const clash = pathClash(file.path, seen);
    if (clash) {
      const message = `${file.path} and ${clash} cannot both exist: one is a directory of the other`;
      throw invalid(message, [{ code: "custom", path: [...issuePathOf(i), "path"], message }]);
    }
  });

  if (!skillMd) {
    const message = `A skill needs a ${SKILL_MD} at its root`;
    throw invalid(message, [{ code: "custom", path: ["files"], message }]);
  }
  const frontmatter = parseSkillMd(skillMd.content, [...issuePathOf(skillMd.index), "content"]);
  return { frontmatter, sizeBytes };
}

export function skillRef(skill: Skill): SkillRef {
  return { id: skill.id, orgId: skill.orgId, ownerUserId: skill.ownerUserId, name: skill.name };
}

export function skillScope(skill: Pick<Skill, "ownerUserId">): SkillScope {
  return skill.ownerUserId === null ? "org" : "personal";
}

export function skillManageAction(scope: SkillScope): "skill.org.manage" | "skill.personal.manage" {
  return scope === "org" ? "skill.org.manage" : "skill.personal.manage";
}

export function toSkillView(skill: Skill): SkillView {
  return {
    id: skill.id,
    scope: skillScope(skill),
    name: skill.name,
    description: skill.description,
    source: skill.source,
    revision: skill.revision,
    sizeBytes: skill.sizeBytes,
    enabled: skill.enabled,
    updatedAt: skill.updatedAt.toISOString(),
  };
}

/**
 * Creates a skill from a file set (skills.md §3: validate first, write after). Authorizes the
 * scope's manage action, checks every file, creates the `pb_skill` row (a taken name in the scope
 * is `conflict`), then writes the files through `config.skillFiles`. If a write fails, the files
 * and the row are removed again, so a failed install leaves nothing behind.
 */
export async function createSkillFromFiles(
  deps: Pick<ModuleDeps, "store" | "config" | "authorize">,
  ctx: Context,
  input: {
    scope: SkillScope;
    files: readonly SkillFileInput[];
    source: SkillSource;
    issuePathOf?: (index: number) => IssuePath;
  },
): Promise<Skill> {
  await deps.authorize(ctx, skillManageAction(input.scope));
  const { frontmatter, sizeBytes } = checkSkillFiles(input.files, input.issuePathOf);

  const skill = await deps.store.skills.create({
    orgId: ctx.orgId,
    ownerUserId: input.scope === "org" ? null : ctx.userId,
    name: frontmatter.name,
    description: frontmatter.description,
    source: input.source,
    revision: 1,
    sizeBytes,
    enabled: true,
    createdBy: ctx.userId,
  });

  const ref = skillRef(skill);
  try {
    for (const file of input.files) {
      await deps.config.skillFiles.write(ref, file.path, file.content);
    }
  } catch (error) {
    await deps.config.skillFiles.delete(ref).catch(() => {});
    await deps.store.skills.delete(skill.orgId, skill.id).catch(() => {});
    throw error;
  }
  return skill;
}
