// The result of a connect flow, kept per provider so every `useConnect` sees the same one.
// The OAuth callback sends the browser back to `returnTo` with `plugboard=connected&connector=<id>`
// or `plugboard=error&code=<code>[&connector=<id>]` (auth.md §1.1); the first `useConnect` to
// mount reads those parameters, removes them from the address bar and records the result here.

import type { OAuthCallbackErrorCode } from "../core/errors.ts";

export type ConnectResult =
  | { status: "connected"; connectorId: string | null }
  | { status: "error"; code: OAuthCallbackErrorCode; connectorId: string | null };

const CONNECT_ERRORS: Record<string, string> = {
  access_denied: "The sign-in was cancelled, or access was not allowed.",
  state_mismatch: "The sign-in took too long or was started in another browser. Connect again.",
  context_mismatch:
    "Your account or organization changed during the sign-in. Go back to the one you started with, and connect again.",
  issuer_mismatch:
    "The answer did not come from the authorization server that was asked, so it was refused.",
  forbidden: "You are not allowed to connect this connector.",
  not_found: "The connector was deleted during the sign-in.",
  upstream_error: "The server could not complete the sign-in. Try again.",
};

/**
 * A failed connect flow in one line for a person, from the `code` of a `ConnectResult`. The code
 * is read from the address, which anyone can write into a link, so an unknown one is shown only
 * when it looks like an OAuth error code (auth.md §1.1).
 */
export function describeConnectError(code: OAuthCallbackErrorCode): string {
  if (Object.hasOwn(CONNECT_ERRORS, code)) return CONNECT_ERRORS[code] as string;
  return /^[A-Za-z0-9_.-]{1,64}$/.test(code)
    ? `The authorization server answered with the error "${code}".`
    : "The sign-in failed.";
}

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
