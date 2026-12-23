// The result of a connect flow, kept per provider so every `useConnect` sees the same one.
// The OAuth callback sends the browser back to `returnTo` with `plugboard=connected&connector=<id>`
// or `plugboard=error&code=<code>[&connector=<id>]` (auth.md §1.1); the first `useConnect` to
// mount reads those parameters, removes them from the address bar and records the result here.

import type { OAuthCallbackErrorCode } from "../core/errors.ts";

export type ConnectResult =
  | { status: "connected"; connectorId: string | null }
  | { status: "error"; code: OAuthCallbackErrorCode; connectorId: string | null };

/** The query parameters the callback adds (auth.md §1.1). */
export const RETURN_PARAMS = ["plugboard", "connector", "code"] as const;

/**
 * Reads the callback's parameters from `href`. Returns the result and the address without them,
 * or null when `href` is not a return from the callback.
 */
export function parseConnectReturn(
  href: string,
): { result: ConnectResult; cleanUrl: string } | null {
  const url = new URL(href);
  const status = url.searchParams.get("plugboard");
  if (status !== "connected" && status !== "error") return null;
  const connectorId = url.searchParams.get("connector") || null;
  const result: ConnectResult =
    status === "connected"
      ? { status, connectorId }
      : { status, code: url.searchParams.get("code") || "unknown", connectorId };
  for (const name of RETURN_PARAMS) url.searchParams.delete(name);
  return { result, cleanUrl: `${url.pathname}${url.search}${url.hash}` };
}

export class ConnectReturnStore {
  private result: ConnectResult | null = null;
  private consumed = false;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ConnectResult | null => this.result;

  set(result: ConnectResult | null): void {
    this.result = result;
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * On the first call in a page with the callback's parameters: records the result and removes
   * the parameters with `history.replaceState`, so a reload does not report it again. Returns
   * the result it recorded, or null.
   */
  consumeLocation(): ConnectResult | null {
    if (this.consumed || typeof window === "undefined") return null;
    this.consumed = true;
    const parsed = parseConnectReturn(window.location.href);
    if (!parsed) return null;
    window.history.replaceState(window.history.state, "", parsed.cleanUrl);
    this.set(parsed.result);
    return parsed.result;
  }
}
