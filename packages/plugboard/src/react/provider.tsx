// `PlugboardProvider` (client.md §1): one client, one query cache and one connect-return
// record per provider.

import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useRef } from "react";
import { QueryCache } from "./cache.ts";
import { createPlugboardClient, DEFAULT_BASE_PATH, type PlugboardClient } from "./client.ts";
import { ConnectReturnStore } from "./connect-return.ts";
import { loadKey } from "./skill-file.ts";

export interface PlugboardProviderProps {
  /** Where the host mounted the handler; default `/api/plugboard`. */
  basePath?: string;
  /** Replaces `globalThis.fetch`, for tests or a host's own fetch wrapper. */
  fetch?: typeof fetch;
  /**
   * Sends the browser to an authorization URL from `useConnect`; default
   * `window.location.assign`.
   */
  navigate?: (url: string) => void;
  children?: ReactNode;
}

export interface PlugboardContextValue {
  client: PlugboardClient;
  cache: QueryCache;
  connectReturn: ConnectReturnStore;
  navigate(url: string): void;
}

const PlugboardContext = createContext<PlugboardContextValue | null>(null);

export function PlugboardProvider({
  basePath = DEFAULT_BASE_PATH,
  fetch,
  navigate,
  children,
}: PlugboardProviderProps): ReactNode {
  // Read through refs so an inline function prop does not throw the cache away on every render.
  const fetchRef = useRef(fetch);
  const navigateRef = useRef(navigate);
  useLayoutEffect(() => {
    fetchRef.current = fetch;
    navigateRef.current = navigate;
  });

  const value = useMemo<PlugboardContextValue>(() => {
    const client = createPlugboardClient({
      basePath,
      fetch: (input, init) => (fetchRef.current ?? globalThis.fetch)(input, init),
    });
    return {
      client,
      cache: new QueryCache((key) => loadKey(client, key)),
      connectReturn: new ConnectReturnStore(),
      navigate: (url) => {
        if (navigateRef.current) navigateRef.current(url);
        else window.location.assign(url);
      },
    };
  }, [basePath]);

  return <PlugboardContext.Provider value={value}>{children}</PlugboardContext.Provider>;
}

export function usePlugboardContext(): PlugboardContextValue {
  const value = useContext(PlugboardContext);
  if (!value) throw new Error("Plugboard hooks must be used inside <PlugboardProvider>");
  return value;
}

/** The provider's fetch client, for calls the hooks do not cover. */
export function usePlugboardClient(): PlugboardClient {
  return usePlugboardContext().client;
}
