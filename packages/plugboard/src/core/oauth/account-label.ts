// Owner: the OAuth connect issue (#6). The account label of auth.md §1.5.

/** Longest label kept; the column is varchar(255). */
const MAX_LABEL = 255;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, MAX_LABEL) : null;

/** The `id_token` claims, decoded without verification: for display only. */
function idTokenClaims(idToken: unknown): Record<string, unknown> | null {
  if (typeof idToken !== "string") return null;
  const payload = idToken.split(".")[1];
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return claims !== null && typeof claims === "object"
      ? (claims as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * "Connected as …" from the raw token response (the SDK strips fields it does not know, such as
 * `workspace_name`, so the callback reads the response itself). First match: the `email` or `name` claim of an `id_token`, a
 * `workspace_name` field (Notion), an `account` or `user` string field; otherwise null.
 */
export function accountLabel(fields: Record<string, unknown>): string | null {
  const claims = idTokenClaims(fields.id_token);
  return (
    text(claims?.email) ??
    text(claims?.name) ??
    text(fields.workspace_name) ??
    text(fields.account) ??
    text(fields.user) ??
    null
  );
}
