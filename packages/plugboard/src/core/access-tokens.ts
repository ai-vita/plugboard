// Personal access tokens for the gateway (gateway.md §2, data-model.md §5): the token format,
// its hash and its view. Shared by the tokens module and resolveGatewayContext.

import { createHash, randomBytes } from "node:crypto";
import type { AccessToken } from "./types.ts";
import type { TokenView } from "./views.ts";

export const ACCESS_TOKEN_PREFIX = "pbat_";

/** `pbat_` + 32 random bytes in base64url (43 characters, no padding). */
const ACCESS_TOKEN_FORMAT = /^pbat_[A-Za-z0-9_-]{43}$/;

/** Characters of the token kept in `token_prefix` and shown in the UI. */
export const ACCESS_TOKEN_DISPLAY_LENGTH = 12;

export function generateAccessToken(): string {
  return ACCESS_TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

/** True when `value` has the shape of a token this package issues. */
export function isAccessTokenFormat(value: string): boolean {
  return ACCESS_TOKEN_FORMAT.test(value);
}

/** SHA-256 hex, the only form of a token that is stored (`token_hash`). */
export function hashAccessToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function accessTokenDisplayPrefix(token: string): string {
  return token.slice(0, ACCESS_TOKEN_DISPLAY_LENGTH);
}

/**
 * The bearer token of an `Authorization` header, or null when the header is missing or not a
 * single bearer credential. The scheme is case-insensitive (RFC 9110 §11.1).
 */
export function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer[ \t]+([^\s,]+)[ \t]*$/i.exec(header);
  return match?.[1] ?? null;
}

export function toTokenView(row: AccessToken): TokenView {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
