// Owner: the access-token issue (#23). The one place gateway tokens are resolved (gateway.md §2, §7).

import { bearerToken, hashAccessToken, isAccessTokenFormat } from "./access-tokens.ts";
import { PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import type { Store } from "./store.ts";

export interface GatewayContext {
  orgId: string;
  userId: string;
  tokenId: string;
}

/** `last_used_at` is written at most this often per token (gateway.md §2). */
export const TOUCH_INTERVAL_MS = 60_000;

/** Entries kept per store before the in-process throttle forgets them all. */
const MAX_REMEMBERED = 10_000;

/**
 * When this process last wrote `last_used_at`, per store and token. The row's own value already
 * throttles across processes; this also stops concurrent requests in one process, which all read
 * the same old row, from writing it once each.
 */
const lastTouched = new WeakMap<Store, Map<string, number>>();

function touchedFor(store: Store): Map<string, number> {
  let map = lastTouched.get(store);
  if (!map) {
    map = new Map();
    lastTouched.set(store, map);
  }
  return map;
}

/** The caller of a gateway request, or null when the token is missing, unknown or expired. */
export async function resolveGatewayContext(
  req: Request,
  deps: ModuleDeps,
): Promise<GatewayContext | null> {
  const token = bearerToken(req);
  // A bearer value without the pbat_ format is not looked up as a personal access token.
  if (token === null || !isAccessTokenFormat(token)) return null;

  const row = await deps.store.tokens.findByHash(hashAccessToken(token));
  if (!row) return null;

  const now = Date.now();
  if (row.expiresAt !== null && row.expiresAt.getTime() <= now) return null;

  const touched = touchedFor(deps.store);
  const last = Math.max(row.lastUsedAt?.getTime() ?? -Infinity, touched.get(row.id) ?? -Infinity);
  if (now - last >= TOUCH_INTERVAL_MS) {
    // After a clear, the stored value still throttles every token used within the last minute.
    if (touched.size >= MAX_REMEMBERED) touched.clear();
    touched.set(row.id, now);
    try {
      // Awaited, because a serverless platform may stop work left running after the response.
      await deps.store.tokens.touch(row.id, new Date(now));
    } catch {
      // Best effort: a failed write must not fail a request with a valid token. Forget it so the
      // next request tries again.
      touched.delete(row.id);
    }
  }

  return { orgId: row.orgId, userId: row.userId, tokenId: row.id };
}

/**
 * The 401 a `token` route answers when `resolveGatewayContext` returns null: the usual
 * `unauthorized` error body with `WWW-Authenticate: Bearer` (gateway.md §2, RFC 6750 §3).
 */
export function gatewayUnauthorized(): Response {
  return new PlugboardError("unauthorized", "A valid personal access token is required").toResponse(
    { headers: { "www-authenticate": "Bearer" } },
  );
}
