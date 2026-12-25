// Skill hooks of client.md §1, over the `/skills` routes of http-api.md §1.

import { useMemo } from "react";
import type { z } from "zod";
import type * as s from "../core/schemas.ts";
import type { SkillView } from "../core/views.ts";
import { keyPath, keyPrefix } from "./cache.ts";
import { isPlugboardClientError, PlugboardClientError, queryString, routePath } from "./client.ts";
import { usePlugboardContext } from "./provider.tsx";
import { type MutationState, type QueryResult, useApiQuery, useMutationRunner } from "./query.ts";
import { type SkillFileContent, skillFileContent, skillFilePath } from "./skill-file.ts";

export type SkillScope = SkillView["scope"];
/** A skill with the paths and sizes of its files. */
export type SkillDetail = z.infer<typeof s.skillDetailOutput>;
export type SkillSearchResult = z.infer<typeof s.skillSearchOutput>["items"][number];
export type SkillUpdateCheck = z.infer<typeof s.skillUpdateCheckOutput>;
export type CreateSkillInput = z.infer<typeof s.createSkillBody>;
export type InstallSkillInput = z.infer<typeof s.installSkillBody>;
export interface UploadSkillInput {
  scope: SkillScope;
  /** The zip. */
  file: Blob;
}

/** The server answers shorter queries with an empty list (skills.md §3). */
const MIN_QUERY = 2;

const skillPath = (id: string) => routePath("/skills/:id", { id });

/** `GET /skills`: the organization's skills and the caller's personal ones, by name. */
export function useSkills(): QueryResult<SkillView[]> {
  const result = useApiQuery<{ items: SkillView[] }>("/skills");
  return { ...result, data: result.data?.items };
}

/** `GET /skills/:id`: a skill and its file list; a missing id disables the query. */
export function useSkill(id: string | null | undefined): QueryResult<SkillDetail> {
  return useApiQuery<SkillDetail>(id ? skillPath(id) : null);
}

/**
 * `GET /skills/:id/files/*path`: one file as text. It loads again each time a component starts to
 * show it, because an editor that starts from an old copy would undo another member's change. A
 * missing id or path disables the query.
 */
export function useSkillFile(
  id: string | null | undefined,
  path: string | null | undefined,
): QueryResult<SkillFileContent> {
  return useApiQuery<SkillFileContent>(id && path ? skillFilePath(id, path) : null, {
    reload: true,
  });
}

/**
 * `GET /skills/search`: skills on skills.sh. Null, or fewer than two characters, searches nothing.
 * The query goes to a third party, so pass what the user submitted and not every key press.
 */
export function useSkillSearch(q: string | null): QueryResult<SkillSearchResult[]> {
  const query = q?.trim() ?? "";
  const result = useApiQuery<{ items: SkillSearchResult[] }>(
    query.length < MIN_QUERY ? null : `/skills/search${queryString({ q: query })}`,
  );
  return { ...result, data: result.data?.items };
}

export interface WriteSkillFileOptions {
  /**
   * The text that the edit started from, or null when the file did not exist. When the file is
   * not that any more, nothing is written: the call rejects with `conflict` (status 0) and
   * `useSkillFile` has the new text. The file is read again first, and the server writes only if
   * the skill did not change since; when it did, but not in this file, the call tries again.
   *
   * Without it the last write to arrive wins, and one that had to wait for another change arrives
   * later: await each call before the next one of the same file.
   */
  base?: string | null;
}

/** Tries of a file change while others change the skill, and the first pause; about 1.5 s. */
const CHANGE_TRIES = 5;
const CHANGE_PAUSE_MS = 100;

/** The server's `conflict` for a change that lost to another one; a taken name has a `field`. */
function lostToAnotherChange(error: unknown): boolean {
  return (
    isPlugboardClientError(error, "conflict") &&
    error.status !== 0 &&
    (error.details as { field?: string } | undefined)?.field === undefined
  );
}

/** A skill takes one change at a time (skills.md §4), so a refused one is tried again. */
async function whenFree(change: () => Promise<void>): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await change();
    } catch (error) {
      if (tries === CHANGE_TRIES || !lostToAnotherChange(error)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, CHANGE_PAUSE_MS * 2 ** (tries - 1)));
  }
}

function conflictMessage(path: string, base: string | null, current: unknown): string {
  if (base === null) return `${path} already exists`;
  return current ? `${path} changed since the edit began` : `${path} was deleted`;
}

export interface SkillMutations extends MutationState {
  /** Creates a skill from files written in the UI. */
  create(input: CreateSkillInput): Promise<SkillView>;
  /** Installs a skill from GitHub: by URL, folder, or the name that search returned. */
  install(input: InstallSkillInput): Promise<SkillView>;
  upload(input: UploadSkillInput): Promise<SkillView>;
  /** Turns a skill on or off. */
  update(id: string, patch: z.infer<typeof s.updateSkillBody>): Promise<SkillView>;
  /** Deletes the skill and its files. */
  delete(id: string): Promise<void>;
  /** Creates or replaces one file. Rewriting `SKILL.md` can rename the skill. */
  writeFile(
    id: string,
    path: string,
    content: string | Uint8Array,
    options?: WriteSkillFileOptions,
  ): Promise<void>;
  deleteFile(id: string, path: string): Promise<void>;
  /** Asks GitHub for the latest commit. A call and not a query, because GitHub limits them. */
  checkUpdate(id: string): Promise<SkillUpdateCheck>;
  /** Installs the latest commit of a GitHub skill in place. */
  applyUpdate(id: string): Promise<SkillView>;
}

/**
 * Changes to skills and their files. Each change reloads the skill list and, for an existing
 * skill, the skill; also when it fails, because the usual reason is that someone else changed or
 * deleted the skill.
 */
export function useSkillMutations(): SkillMutations {
  const { cache, client } = usePlugboardContext();
  const { run, ...state } = useMutationRunner();

  const calls = useMemo<Omit<SkillMutations, keyof MutationState>>(() => {
    const add = (path: string, body: unknown) =>
      run(async () => {
        const skill = await client.request<SkillView>("POST", path, { body });
        cache.invalidate(keyPath("/skills"));
        return skill;
      });
    /** `files` when the call can change file contents that a component shows. */
    const change = <T>(id: string, fn: () => Promise<T>, { files = false } = {}): Promise<T> =>
      run(async () => {
        try {
          return await fn();
        } finally {
          cache.invalidate(keyPath("/skills"));
          cache.invalidate(files ? keyPrefix(skillPath(id)) : keyPath(skillPath(id)));
        }
      });

    /** The file as the server has it now, or null. */
    async function readIfExists(key: string): Promise<SkillFileContent | null> {
      try {
        return skillFileContent(await client.requestBytes("GET", key));
      } catch (error) {
        if (isPlugboardClientError(error, "not_found")) return null;
        throw error;
      }
    }

    /** Writes the file while it still is `base`. */
    async function writeOver(id: string, path: string, body: Uint8Array, base: string | null) {
      const key = skillFilePath(id, path);
      // The revision before the file: a change between the two makes the PUT fail.
      const { revision } = await client.request<SkillDetail>("GET", skillPath(id));
      const current = await readIfExists(key);
      if (current ? current.text !== base || base === null : base !== null) {
        if (current) cache.set(key, current);
        throw new PlugboardClientError("conflict", conflictMessage(path, base, current), 0);
      }
      await client.request<void>("PUT", `${key}${queryString({ revision })}`, { body });
    }

    return {
      create: (input) => add("/skills", input),
      install: (input) => add("/skills/install", input),
      upload: ({ scope, file }) => {
        const form = new FormData();
        form.set("scope", scope);
        form.set("file", file);
        return add("/skills/upload", form);
      },
      update: (id, body) =>
        change(id, () => client.request<SkillView>("PATCH", skillPath(id), { body })),
      delete: (id) => change(id, () => client.request<void>("DELETE", skillPath(id))),
      writeFile: (id, path, content, { base } = {}) =>
        change(id, async () => {
          const body = typeof content === "string" ? new TextEncoder().encode(content) : content;
          const key = skillFilePath(id, path);
          await whenFree(() =>
            base === undefined
              ? client.request<void>("PUT", key, { body })
              : writeOver(id, path, body, base),
          );
          cache.set(key, skillFileContent(body));
        }),
      deleteFile: (id, path) =>
        change(id, () => whenFree(() => client.request<void>("DELETE", skillFilePath(id, path)))),
      checkUpdate: (id) =>
        run(() => client.request<SkillUpdateCheck>("GET", routePath("/skills/:id/update", { id }))),
      applyUpdate: (id) =>
        change(
          id,
          () => client.request<SkillView>("POST", routePath("/skills/:id/update", { id })),
          { files: true },
        ),
    };
  }, [cache, client, run]);
  return { ...state, ...calls };
}
