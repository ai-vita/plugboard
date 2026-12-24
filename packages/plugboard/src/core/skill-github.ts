// Skills from GitHub (skills.md §3, §5): the input forms, resolving a ref to a commit with one API
// request, and downloading that commit's tarball through the checked fetch.

import { PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import { invalidInput } from "./skill-archive.ts";
import { assertSkillPath } from "./skill-package.ts";

/** Longest ref accepted; git itself allows no more than a file name's 255 bytes per segment. */
const MAX_REF = 255;

/** The ref stored when the caller names none: it follows the default branch. */
export const DEFAULT_REF = "HEAD";

export interface GitHubTarget {
  /** `owner/name`. */
  repo: string;
  ref: string;
}

export interface GitHubSkillTarget extends GitHubTarget {
  /** Folder of the skill, "" for the repository root; absent when `skill` names it. */
  path: string;
  /** The skill's name, to look its folder up in the repository. */
  skill?: string;
}

export type GitHubInput =
  { repo: string; path?: string; skill?: string; ref?: string } | { url: string };

/** Parses both input forms of skills.md §3; every problem is a `validation` error. */
export function parseGitHubInput(input: GitHubInput): GitHubSkillTarget {
  if ("url" in input) return parseGitHubUrl(input.url);
  if (input.path !== undefined && input.skill !== undefined) {
    throw invalidInput("Give path or skill, not both", ["skill"]);
  }
  return {
    repo: checkRepo(input.repo, "repo"),
    ref: checkRef(input.ref ?? DEFAULT_REF, "ref"),
    path: checkPath(input.path ?? "", "path"),
    ...(input.skill !== undefined && { skill: input.skill }),
  };
}

/** `https://github.com/<owner>/<name>[/tree/<ref>[/<path>]]`; a query or fragment is ignored. */
function parseGitHubUrl(value: string): GitHubSkillTarget {
  const url = URL.parse(value);
  if (url?.origin !== "https://github.com" || url.username !== "" || url.password !== "") {
    throw invalidInput("The URL must start with https://github.com/", ["url"]);
  }
  let segments: string[];
  try {
    segments = url.pathname.replace(/\/$/, "").slice(1).split("/").map(decodeURIComponent);
  } catch {
    throw invalidInput("The URL has malformed percent-encoding", ["url"]);
  }
  const [owner = "", name = "", kind, ref, ...path] = segments;
  if (kind !== undefined && (kind !== "tree" || ref === undefined)) {
    throw invalidInput(
      "The URL must be https://github.com/<owner>/<name> or .../tree/<ref>/<folder>",
      ["url"],
    );
  }
  return {
    repo: checkRepo(`${owner}/${name.replace(/\.git$/, "")}`, "url"),
    ref: checkRef(ref ?? DEFAULT_REF, "url"),
    path: checkPath(path.join("/"), "url"),
  };
}

/** `owner/name`; "." and ".." match the character class but would climb out of the API path. */
export function isRepoName(repo: string): boolean {
  const parts = repo.split("/");
  return (
    parts.length === 2 &&
    parts.every((p) => /^[A-Za-z0-9_.-]{1,100}$/.test(p) && p !== "." && p !== "..")
  );
}

function checkRepo(repo: string, field: string): string {
  if (!isRepoName(repo)) throw invalidInput("The repository must be owner/name", [field]);
  return repo;
}

/** A branch, tag, commit or `HEAD`: the characters `git check-ref-format` allows. */
function checkRef(ref: string, field: string): string {
  const ok =
    ref.length > 0 &&
    ref.length <= MAX_REF &&
    ref.isWellFormed() &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point.
    !/[\u0000-\u0020\u007f~^:?*[\\]/.test(ref) &&
    ref.split("/").every((s) => s !== "" && !s.startsWith(".")) &&
    !ref.includes("..");
  if (!ok) throw invalidInput("The ref is not a valid branch, tag or commit", [field]);
  return ref;
}

/** "" is the repository root; one trailing slash is dropped. */
function checkPath(path: string, field: string): string {
  const dir = path.replace(/\/$/, "");
  if (dir !== "") assertSkillPath(dir, [field]);
  return dir;
}

/**
 * The commit a ref points at, with one API request (skills.md §3). `config.github.token` raises
 * the rate limit and goes to the API only, never to the download.
 */
export async function resolveCommit(
  deps: Pick<ModuleDeps, "fetch" | "config">,
  { repo, ref }: GitHubTarget,
): Promise<string> {
  const { apiUrl, token } = deps.config.github;
  const url = `${trimSlash(apiUrl)}/repos/${repo}/commits/${encodeURIComponent(ref)}`;
  const response = await request(deps, url, {
    purpose: "metadata",
    headers: {
      accept: "application/vnd.github.sha",
      "user-agent": "plugboard",
      ...(token && { authorization: `Bearer ${token}` }),
    },
  });
  // 409 is an empty repository, 422 a ref that does not exist.
  if ([404, 409, 422].includes(response.status)) {
    await response.body?.cancel();
    throw notFound(repo, ref);
  }
  if (!response.ok) {
    await response.body?.cancel();
    const limited = response.status === 403 || response.status === 429;
    throw githubError(
      limited
        ? `GitHub refused the request, most likely its rate limit${token ? "" : " (github.token raises it)"}`
        : `GitHub answered ${response.status}`,
      response.status,
    );
  }
  const commit = (await readText(response)).trim();
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) {
    throw githubError("GitHub did not answer with a commit", response.status);
  }
  return commit;
}

/**
 * Downloads a commit's tarball and hands the stream to `read`. No token is sent: it belongs to
 * the host, and with it any member could install files of the host's private repositories. A
 * failure names `ref` and not the commit, which may be one that only the token can see.
 */
export async function withTarball<T>(
  deps: Pick<ModuleDeps, "fetch" | "config">,
  { repo, ref }: GitHubTarget,
  commit: string,
  read: (tarball: ReadableStream<Uint8Array>) => Promise<T>,
): Promise<T> {
  const url = `${trimSlash(deps.config.github.codeloadUrl)}/${repo}/tar.gz/${commit}`;
  const response = await request(deps, url, {
    purpose: "download",
    headers: { "user-agent": "plugboard" },
  });
  if (response.status === 404) {
    await response.body?.cancel();
    throw notFound(repo, ref);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw githubError(`GitHub answered ${response.status}`, response.status);
  }
  try {
    return await read(response.body);
  } catch (error) {
    if (error instanceof PlugboardError) throw error;
    // Broken gzip or tar, or a connection that dropped.
    throw githubError(`The repository archive could not be read: ${messageOf(error)}`);
  }
}

async function request(
  deps: Pick<ModuleDeps, "fetch">,
  url: string,
  init: Parameters<ModuleDeps["fetch"]>[1],
): Promise<Response> {
  try {
    return await deps.fetch(url, init);
  } catch (error) {
    if (error instanceof PlugboardError) throw error;
    throw githubError(`GitHub could not be reached: ${messageOf(error)}`);
  }
}

async function readText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    if (error instanceof PlugboardError) throw error;
    throw githubError(`GitHub could not be reached: ${messageOf(error)}`);
  }
}

/** One answer for "does not exist" and "is private", so the token reveals no private repository. */
function notFound(repo: string, ref: string): PlugboardError<"not_found"> {
  return new PlugboardError("not_found", `No public GitHub repository or ref ${repo}@${ref}`);
}

function githubError(message: string, status?: number): PlugboardError<"upstream_error"> {
  return new PlugboardError("upstream_error", "GitHub failed", {
    ...(status !== undefined && { status }),
    message,
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}
