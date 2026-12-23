// Owner: the OAuth connect issue (#6). The flow state cookie of auth.md §1.3: pending OAuth state
// lives in an encrypted cookie bound to the browser that started the flow, not in a table.

import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { ResolvedConfig } from "../config.ts";
import { aad } from "../encrypted.ts";
import { PlugboardError } from "../errors.ts";
import type { Cipher, ConnectionSecrets } from "../types.ts";

/** Lifetime of a flow, in seconds (auth.md §1.3). */
export const FLOW_TTL_SECONDS = 600;

/** Largest cookie value Plugboard sets; browsers drop cookies near 4 KB (auth.md §1.3). */
export const MAX_COOKIE_VALUE_BYTES = 3800;

/** `state` is 32 random bytes, base64url without padding. */
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type FlowClient = NonNullable<ConnectionSecrets["client"]>;

const flowSchema = z.object({
  v: z.literal(1),
  verifier: z.string(),
  discovery: z.object({
    authorizationServerUrl: z.string(),
    resourceMetadataUrl: z.string().optional(),
  }),
  client: z.object({
    kind: z.enum(["preregistered", "cimd", "dcr"]),
    issuer: z.string(),
    client_id: z.string(),
    client_secret: z.string().optional(),
    token_endpoint_auth_method: z.string().optional(),
  }),
  connectorId: z.string(),
  connectionId: z.string(),
  orgId: z.string(),
  userId: z.string(),
  scope: z.enum(["shared", "personal"]),
  returnTo: z.string().nullable(),
  issuer: z.string(),
  /** Expiry, in milliseconds since the epoch. */
  exp: z.number(),
});

export type FlowState = z.infer<typeof flowSchema>;

export function newState(): string {
  return randomBytes(32).toString("base64url");
}

export const cookieName = (state: string) => `pb_oauth_${state}`;

const cookiePath = (config: ResolvedConfig) => `${config.basePath}/oauth`;
const secure = (config: ResolvedConfig) => new URL(config.baseURL).protocol === "https:";

/**
 * Encrypts the flow (AAD `oauth-flow:<state>`) and returns the `Set-Cookie` header value. Fails
 * with `upstream_error` when the value would pass the size limit, rather than set a cookie that
 * browsers drop.
 */
export function sealFlowCookie(
  config: ResolvedConfig,
  crypto: Cipher,
  state: string,
  flow: FlowState,
): string {
  const value = crypto.encrypt(JSON.stringify(flow), aad.oauthFlow(state));
  if (Buffer.byteLength(value) > MAX_COOKIE_VALUE_BYTES) {
    throw new PlugboardError("upstream_error", "The OAuth flow state is too large for a cookie", {
      message: `the flow cookie would be ${Buffer.byteLength(value)} bytes; the limit is ${MAX_COOKIE_VALUE_BYTES}`,
    });
  }
  return [
    `${cookieName(state)}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    `Path=${cookiePath(config)}`,
    `Max-Age=${FLOW_TTL_SECONDS}`,
    ...(secure(config) ? ["Secure"] : []),
  ].join("; ");
}

/** The `Set-Cookie` header value that deletes the flow cookie. */
export function clearFlowCookie(config: ResolvedConfig, state: string): string {
  return [
    `${cookieName(state)}=`,
    "HttpOnly",
    "SameSite=Lax",
    `Path=${cookiePath(config)}`,
    "Max-Age=0",
    ...(secure(config) ? ["Secure"] : []),
  ].join("; ");
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * Reads the flow named by `state`. Returns null when the state is malformed, or the cookie is
 * missing, undecryptable, malformed or expired: every one of these is `state_mismatch`.
 */
export function openFlowCookie(
  crypto: Cipher,
  req: Request,
  state: string | undefined,
  now = Date.now(),
): FlowState | null {
  if (!state || !STATE_PATTERN.test(state)) return null;
  const value = readCookie(req, cookieName(state));
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(crypto.decrypt(value, aad.oauthFlow(state)));
  } catch {
    return null;
  }
  const flow = flowSchema.safeParse(parsed);
  if (!flow.success || flow.data.exp <= now) return null;
  return flow.data;
}
