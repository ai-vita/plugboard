// The two building blocks every hook uses: a cached GET and a mutation runner. Skill hooks
// (#22) and token hooks (#33) build on these too.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { IDLE, type QueryState, toClientError } from "./cache.ts";
import type { PlugboardClientError } from "./client.ts";
import { usePlugboardContext } from "./provider.tsx";

export interface QueryResult<T> extends QueryState<T> {
  /** Loads the data again now. Never rejects: a failure lands in `error`. */
  refetch(): Promise<void>;
}

/**
 * Reads `key` (a GET path with its query string, relative to `basePath`) from the provider's
 * cache and loads it when needed. A null key disables the query. With `reload`, a component that
 * starts to show the key loads it again even when the cache has it.
 */
export function useApiQuery<T>(
  key: string | null,
  { reload = false }: { reload?: boolean } = {},
): QueryResult<T> {
  const { cache } = usePlugboardContext();
  const subscribe = useCallback(
    (listener: () => void) => (key === null ? () => {} : cache.subscribe(key, listener)),
    [cache, key],
  );
  const getSnapshot = useCallback(
    (): QueryState<T> => (key === null ? IDLE : cache.getSnapshot<T>(key)),
    [cache, key],
  );
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (key !== null) void (reload ? cache.refetch(key) : cache.ensure(key));
  }, [cache, key, reload]);

  const refetch = useCallback(
    () => (key === null ? Promise.resolve() : cache.refetch(key)),
    [cache, key],
  );
  return { ...state, refetch };
}

export interface MutationState {
  /** At least one call of this hook is running. */
  isPending: boolean;
  /** The error of the last call that failed, cleared when the next call starts. */
  error: PlugboardClientError | undefined;
  /** Clears `error`. */
  reset(): void;
}

/**
 * Tracks the calls of a mutation hook. `run` resolves or rejects like the call it wraps, and
 * records whether calls are pending and the last error for components that render them.
 */
export function useMutationRunner(): MutationState & {
  run<T>(fn: () => Promise<T>): Promise<T>;
} {
  const [state, setState] = useState<{ pending: number; error: PlugboardClientError | undefined }>({
    pending: 0,
    error: undefined,
  });
  const run = useCallback(async <T>(fn: () => Promise<T>): Promise<T> => {
    setState((s) => ({ pending: s.pending + 1, error: undefined }));
    try {
      const result = await fn();
      setState((s) => ({ ...s, pending: s.pending - 1 }));
      return result;
    } catch (error) {
      setState((s) => ({ pending: s.pending - 1, error: toClientError(error) }));
      throw error;
    }
  }, []);
  const reset = useCallback(() => setState((s) => ({ ...s, error: undefined })), []);
  return { isPending: state.pending > 0, error: state.error, reset, run };
}
