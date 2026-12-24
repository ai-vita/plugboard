import type { ConnectionScope, HeaderDecl } from "./types.ts";

/** Error codes, HTTP statuses and details of contracts.md §2. */
export const ERROR_STATUS = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  validation: 400,
  conflict: 409,
  blocked_url: 400,
  headers_required: 400,
  invalid_credentials: 400,
  client_registration_required: 409,
  auth_required: 401,
  upstream_error: 502,
  too_large: 413,
} as const satisfies Record<string, number>;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface AuthRequiredDetails {
  connectorId: string;
  connectorSlug: string;
  connectionId?: string;
  scope: ConnectionScope;
  reason: "not_connected" | "needs_reauth";
  connectUrl?: string;
}

/** The `details` each code carries; `undefined` where the table has none. */
export interface ErrorDetailsMap {
  unauthorized: undefined;
  forbidden: { action: string };
  not_found: undefined;
  method_not_allowed: { allow: string[] };
  validation: { issues: unknown[] };
  conflict: { field?: string } | undefined;
  blocked_url: { url: string };
  headers_required: { headers: HeaderDecl[] };
  invalid_credentials: undefined;
  client_registration_required: { issuer: string };
  auth_required: AuthRequiredDetails;
  upstream_error: { status?: number; message: string };
  too_large: { limit: number };
}

export interface ErrorBody<C extends ErrorCode = ErrorCode> {
  error: { code: C; message: string; details?: ErrorDetailsMap[C] };
}

type DetailsArg<C extends ErrorCode> = undefined extends ErrorDetailsMap[C]
  ? [details?: ErrorDetailsMap[C]]
  : [details: ErrorDetailsMap[C]];

/** Every error Plugboard raises on purpose. The handler serializes it with `toJSON()` and `status`. */
export class PlugboardError<C extends ErrorCode = ErrorCode> extends Error {
  override readonly name = "PlugboardError";
  readonly code: C;
  readonly status: (typeof ERROR_STATUS)[C];
  readonly details: ErrorDetailsMap[C];

  constructor(code: C, message: string, ...[details]: DetailsArg<C>) {
    super(message);
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details as ErrorDetailsMap[C];
  }

  /** `{ "error": { "code", "message", "details" } }`; `details` is left out when absent. */
  toJSON(): ErrorBody<C> {
    const error: ErrorBody<C>["error"] = { code: this.code, message: this.message };
    if (this.details !== undefined) error.details = this.details;
    return { error };
  }

  toResponse(init?: { headers?: HeadersInit }): Response {
    const headers = new Headers(init?.headers);
    headers.set("content-type", "application/json; charset=utf-8");
    return new Response(JSON.stringify(this.toJSON()), { status: this.status, headers });
  }

  /** Rebuilds an error from a body produced by `toJSON()`, or returns null for anything else. */
  static fromJSON(body: unknown): PlugboardError | null {
    if (typeof body !== "object" || body === null) return null;
    const error = (body as { error?: unknown }).error;
    if (typeof error !== "object" || error === null) return null;
    const { code, message, details } = error as Record<string, unknown>;
    if (
      typeof code !== "string" ||
      !Object.hasOwn(ERROR_STATUS, code) ||
      typeof message !== "string"
    ) {
      return null;
    }
    return new (PlugboardError as new (c: string, m: string, d?: unknown) => PlugboardError)(
      code,
      message,
      details,
    );
  }
}

export function isPlugboardError<C extends ErrorCode>(
  error: unknown,
  code?: C,
): error is PlugboardError<C> {
  return error instanceof PlugboardError && (code === undefined || error.code === code);
}

/**
 * A store or decryption failure inside code that the MCP SDK calls, such as the runtime auth
 * provider. The tag tells it from an upstream failure, so `toUpstreamError` rethrows the cause
 * instead of reporting it as the MCP server's (auth.md §1.4), and its own message gives nothing
 * away.
 */
export class ServerFault extends Error {
  override readonly name = "ServerFault";

  constructor(cause: unknown) {
    super("Plugboard could not read or write its own data", { cause });
  }

  /** Runs `work`; a failure that is not Plugboard's own error becomes a `ServerFault`. */
  static async tag<T>(work: () => T | Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw isPlugboardError(error) ? error : new ServerFault(error);
    }
  }
}

/** Tells adapters whether an error is `auth_required` (contracts.md §2). */
export function isAuthRequired(error: unknown): error is PlugboardError<"auth_required"> {
  return isPlugboardError(error, "auth_required");
}

/**
 * Codes the OAuth callback puts in its redirect as `plugboard=error&code=<code>` (contracts.md
 * §2). The authorization server's own `error` values pass through too, hence the string tail.
 */
export type OAuthCallbackErrorCode =
  | "state_mismatch"
  | "context_mismatch"
  | "issuer_mismatch"
  | "forbidden"
  | "not_found"
  | "access_denied"
  | "upstream_error"
  | (string & {});

/** Body of every stub that a later issue fills in (contracts.md §5). */
export function notImplemented(what: string): never {
  throw new Error(`${what} is not implemented yet`);
}
