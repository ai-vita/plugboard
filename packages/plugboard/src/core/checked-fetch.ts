// Owner: the checked-fetch issue (#5). SSRF-safe fetch and URL helpers (security.md §1–§3).

import { notImplemented } from "./errors.ts";
import type { CheckedFetch } from "./types.ts";

export function createCheckedFetch(_options: { allowPrivateNetwork: boolean }): CheckedFetch {
  return notImplemented("createCheckedFetch");
}

/** Returns the parsed URL, or throws `blocked_url` when the URL breaks the policy of security.md §1. */
export function assertAllowedUrl(_url: string, _options: { allowPrivateNetwork: boolean }): URL {
  return notImplemented("assertAllowedUrl");
}

/** Returns `path` when it is a same-site relative path (security.md §3), else throws `validation`. */
export function validateReturnTo(_path: string): string {
  return notImplemented("validateReturnTo");
}

/** Removes query parameters and userinfo, for logs and errors (auth.md §3.1). */
export function redact(_url: string): string {
  return notImplemented("redact");
}
