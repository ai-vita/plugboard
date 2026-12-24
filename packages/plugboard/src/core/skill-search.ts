// Skill search on skills.sh (skills.md §3). Search only: a result is installed from GitHub.
//
// The endpoint is the one the official `skills` CLI calls without a key (checked in version
// 1.12.2). It is not documented, so the response is read defensively and a failure stays inside
// search.

import type { z } from "zod";
import { redact } from "./checked-fetch.ts";
import { PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import type { skillSearchOutput } from "./schemas.ts";
import { isRepoName } from "./skill-github.ts";

type SkillSearchResult = z.infer<typeof skillSearchOutput>["items"][number];

/** Results asked of skills.sh, and the most returned. */
const SEARCH_LIMIT = 30;

/** skills.sh refuses shorter queries; the CLI and its site do not send them either. */
const MIN_QUERY = 2;

/** Longest skill id and name passed on; both are short labels. */
const MAX_LABEL = 200;

export async function searchSkills(
  deps: Pick<ModuleDeps, "fetch" | "config">,
  q: string,
): Promise<SkillSearchResult[]> {
  const query = q.trim();
  if (query.length < MIN_QUERY) return [];
  const url = new URL(deps.config.skillSearch.url);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/search`;
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(SEARCH_LIMIT));

  let response: Response;
  let body: unknown;
  try {
    response = await deps.fetch(url.href, {
      purpose: "metadata",
      headers: { accept: "application/json" },
    });
    body = await response.json().catch((error: unknown) => {
      if (error instanceof PlugboardError) throw error;
      return undefined; // Not JSON: reported below with the status.
    });
  } catch (error) {
    if (error instanceof PlugboardError) throw error;
    throw searchError(error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) {
    throw searchError(`${redact(url.href)} answered ${response.status}`, response.status);
  }
  const skills = (body as { skills?: unknown } | null | undefined)?.skills;
  if (!Array.isArray(skills)) {
    throw searchError("skills.sh answered without a list of skills", response.status);
  }
  return skills
    .map(toResult)
    .filter((item) => item !== null)
    .slice(0, SEARCH_LIMIT);
}

/** Null for an entry that cannot be installed from GitHub, such as one from another site. */
function toResult(entry: unknown): SkillSearchResult | null {
  if (typeof entry !== "object" || entry === null) return null;
  const { id, skillId, name, source, installs } = entry as Record<string, unknown>;
  // `id` is `<owner>/<name>/<skill>`; older responses leave out `skillId`.
  const skill = isLabel(skillId) ? skillId : isLabel(id) ? id.split("/").at(-1) : undefined;
  if (!skill || typeof source !== "string" || !isRepoName(source)) return null;
  return {
    name: isLabel(name) ? name : skill,
    repo: source,
    skill,
    ...(typeof installs === "number" && Number.isFinite(installs) && { installs }),
  };
}

function isLabel(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.length <= MAX_LABEL;
}

function searchError(message: string, status?: number): PlugboardError<"upstream_error"> {
  return new PlugboardError("upstream_error", "Skill search failed", {
    ...(status !== undefined && { status }),
    message,
  });
}
