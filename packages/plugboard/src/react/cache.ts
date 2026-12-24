// The query cache of client.md §1: no data-fetching dependency, a small store read through
// `useSyncExternalStore`. Entries are keyed by route, that is the GET path with its query
// string relative to `basePath` (`/connectors/con_1/tools`), so the key alone says what to
// load. Mutations invalidate keys; invalidated entries that a component shows load again, and
// the others load again the next time a component asks for them. An entry no component has
// shown for `gcTime` is dropped, so a search box does not keep every result it ever loaded.

import { PlugboardClientError } from "./client.ts";

export interface QueryState<T> {
  data: T | undefined;
  error: PlugboardClientError | undefined;
  /** No data yet and waiting for the first answer. */
  isLoading: boolean;
  /** A request for this key is running, including a reload of data already shown. */
  isFetching: boolean;
}

/** The state of a key nothing has loaded yet: the hook's effect is about to load it. */
export const PENDING: QueryState<never> = Object.freeze({
  data: undefined,
  error: undefined,
  isLoading: true,
  isFetching: false,
});

/** The state of a disabled query (a hook called without its id). */
export const IDLE: QueryState<never> = Object.freeze({
  data: undefined,
  error: undefined,
  isLoading: false,
  isFetching: false,
});

interface Entry {
  state: QueryState<unknown>;
  listeners: Set<() => void>;
  /** Bumped by every load and invalidation, so an answer that arrives late is dropped. */
  generation: number;
  inFlight: Promise<void> | null;
  /** Loaded successfully and not invalidated since. */
  fresh: boolean;
  /** Drops the entry once nothing has shown it for `gcTime`. */
  gcTimer: ReturnType<typeof setTimeout> | null;
}

/** How long an entry nothing shows is kept: five minutes, as in common query libraries. */
export const DEFAULT_GC_TIME = 5 * 60_000;

export type KeyMatcher = (key: string) => boolean;

/** Matches `path` itself and every key below it (`/connectors/x` matches `/connectors/x/tools`). */
export function keyPrefix(path: string): KeyMatcher {
  return (key) => key === path || key.startsWith(`${path}/`) || key.startsWith(`${path}?`);
}

/** Matches `path` with any query string, but nothing below it. */
export function keyPath(path: string): KeyMatcher {
  return (key) => key === path || key.startsWith(`${path}?`);
}

export class QueryCache {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly load: (key: string) => Promise<unknown>,
    private readonly gcTime = DEFAULT_GC_TIME,
  ) {}

  private entry(key: string): Entry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        state: PENDING,
        listeners: new Set(),
        generation: 0,
        inFlight: null,
        fresh: false,
        gcTimer: null,
      };
      this.entries.set(key, entry);
    }
    if (entry.gcTimer !== null) {
      clearTimeout(entry.gcTimer);
      entry.gcTimer = null;
    }
    return entry;
  }

  private scheduleGc(key: string, entry: Entry): void {
    if (entry.listeners.size > 0 || entry.gcTimer !== null) return;
    entry.gcTimer = setTimeout(() => {
      entry.gcTimer = null;
      if (entry.listeners.size > 0 || this.entries.get(key) !== entry) return;
      if (entry.inFlight) this.scheduleGc(key, entry);
      else this.entries.delete(key);
    }, this.gcTime);
  }

  /** How many keys the cache holds, for tests. */
  get size(): number {
    return this.entries.size;
  }

  private setState(entry: Entry, state: QueryState<unknown>): void {
    entry.state = state;
    for (const listener of [...entry.listeners]) listener();
  }

  subscribe(key: string, listener: () => void): () => void {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      this.scheduleGc(key, entry);
    };
  }

  getSnapshot<T>(key: string): QueryState<T> {
    return (this.entries.get(key)?.state ?? PENDING) as QueryState<T>;
  }

  /** Loads `key` unless it is fresh or already loading. */
  ensure(key: string): Promise<void> {
    const entry = this.entry(key);
    if (entry.inFlight) return entry.inFlight;
    if (entry.fresh) return Promise.resolve();
    return this.run(entry, () => this.load(key));
  }

  /** Loads `key` again now, with `loader` instead of the default GET when given. */
  refetch(key: string, loader?: () => Promise<unknown>): Promise<void> {
    return this.run(this.entry(key), loader ?? (() => this.load(key)));
  }

  /**
   * Gives a key that is in the cache the data a mutation just wrote, as if it had been loaded,
   * so nothing shows the old data until a reload.
   */
  set(key: string, data: unknown): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.generation++;
    entry.inFlight = null;
    entry.fresh = true;
    this.setState(entry, { data, error: undefined, isLoading: false, isFetching: false });
  }

  /**
   * Marks matching keys stale. Keys a component shows load again at once; a request already
   * running for them is superseded, so its answer, which may predate the change, is dropped.
   */
  invalidate(match: KeyMatcher): void {
    for (const [key, entry] of this.entries) {
      if (!match(key)) continue;
      entry.fresh = false;
      entry.generation++;
      entry.inFlight = null;
      if (entry.listeners.size > 0) void this.run(entry, () => this.load(key));
      else if (entry.state.isFetching) this.setState(entry, { ...entry.state, isFetching: false });
    }
  }

  private run(entry: Entry, loader: () => Promise<unknown>): Promise<void> {
    const generation = ++entry.generation;
    this.setState(entry, {
      ...entry.state,
      isLoading: entry.state.data === undefined,
      isFetching: true,
    });
    const promise = (async () => {
      let next: QueryState<unknown>;
      try {
        const data = await loader();
        next = { data, error: undefined, isLoading: false, isFetching: false };
      } catch (cause) {
        next = { ...entry.state, error: toClientError(cause), isLoading: false, isFetching: false };
      }
      if (entry.generation !== generation) return;
      entry.inFlight = null;
      // A failure stays stale, so the next component that asks for the key tries again.
      entry.fresh = next.error === undefined;
      this.setState(entry, next);
    })();
    entry.inFlight = promise;
    return promise;
  }
}

export function toClientError(cause: unknown): PlugboardClientError {
  if (cause instanceof PlugboardClientError) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  return new PlugboardClientError("http_error", message, 0, undefined, { cause });
}
