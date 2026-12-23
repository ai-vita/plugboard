// Token hook of client.md §1, over the `/tokens` routes of http-api.md §1: the caller's own
// personal access tokens for the MCP gateway (gateway.md §2).

import { useCallback, useMemo } from "react";
import type { z } from "zod";
import type * as s from "../core/schemas.ts";
import type { TokenView } from "../core/views.ts";
import { keyPath } from "./cache.ts";
import { routePath } from "./client.ts";
import { usePlugboardContext } from "./provider.tsx";
import { type MutationState, type QueryResult, useApiQuery, useMutationRunner } from "./query.ts";

export type CreateAccessTokenInput = z.infer<typeof s.createTokenBody>;
/** A new token with its plaintext `token`, which the server returns only this once. */
export type CreatedAccessToken = z.infer<typeof s.createTokenOutput>;

export interface AccessTokens extends QueryResult<TokenView[]> {
  /**
   * Creates a token. The plaintext is in the result and nowhere else: the list never shows it
   * again, so keep it only as long as the user needs to copy it.
   */
  create(input: CreateAccessTokenInput): Promise<CreatedAccessToken>;
  /** Deletes one of the caller's tokens; clients using it stop working at once. */
  delete(id: string): Promise<void>;
  /** State of the `create` and `delete` calls; the query's own state is on the result. */
  mutation: MutationState;
}

/**
 * `GET /tokens`: the caller's own tokens, newest first, with create and delete. Each call,
 * successful or not, invalidates the list.
 */
export function useAccessTokens(): AccessTokens {
  const { cache, client } = usePlugboardContext();
  const result = useApiQuery<{ items: TokenView[] }>("/tokens");
  const { run, ...mutation } = useMutationRunner();

  const call = useCallback(
    <T>(fn: () => Promise<T>): Promise<T> =>
      run(async () => {
        try {
          return await fn();
        } finally {
          // A failure reloads the list too: a delete answered not_found means another tab or
          // device already removed the token, and the list should stop showing it.
          cache.invalidate(keyPath("/tokens"));
        }
      }),
    [cache, run],
  );

  const create = useCallback(
    (input: CreateAccessTokenInput) =>
      call(() => client.request<CreatedAccessToken>("POST", "/tokens", { body: input })),
    [call, client],
  );
  const remove = useCallback(
    (id: string) => call(() => client.request<void>("DELETE", routePath("/tokens/:id", { id }))),
    [call, client],
  );

  const { isPending, error, reset } = mutation;
  const mutationState = useMemo<MutationState>(
    () => ({ isPending, error, reset }),
    [isPending, error, reset],
  );
  return { ...result, data: result.data?.items, create, delete: remove, mutation: mutationState };
}
