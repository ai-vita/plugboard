// The fetch client behind the hooks (client.md §1). It speaks the HTTP API of http-api.md §1
// and turns error bodies (contracts.md §2) into `PlugboardClientError`. Only types come from
// the core, so the browser bundle does not pull in server code.

import type { ErrorCode, ErrorDetailsMap } from "../core/errors.ts";

/**
 * Codes a client error can carry: the server's codes of contracts.md §2, `network_error` when
 * the request never got an answer, and `http_error` when the answer was not a Plugboard error
 * body (a proxy's 502 page, for example).
 */
export type PlugboardClientErrorCode = ErrorCode | "network_error" | "http_error";

export type PlugboardClientErrorDetails<C extends PlugboardClientErrorCode> = C extends ErrorCode
  ? ErrorDetailsMap[C]
  : undefined;

export class PlugboardClientError<
  C extends PlugboardClientErrorCode = PlugboardClientErrorCode,
> extends Error {
  override readonly name = "PlugboardClientError";
  readonly code: C;
  /** The HTTP status, or 0 when there was no response. */
  readonly status: number;
  readonly details: PlugboardClientErrorDetails<C>;

  constructor(
    code: C,
    message: string,
    status: number,
    details?: PlugboardClientErrorDetails<C>,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.code = code;
    this.status = status;
    this.details = details as PlugboardClientErrorDetails<C>;
  }
}

export function isPlugboardClientError<C extends PlugboardClientErrorCode>(
  error: unknown,
  code?: C,
): error is PlugboardClientError<C> {
  return error instanceof PlugboardClientError && (code === undefined || error.code === code);
}

/**
 * The error in one line for a person. The message of some errors only names what failed, and
 * their details say why: a validation error's issues, and what an upstream answered.
 */
export function describeError(error: PlugboardClientError): string {
  const reasons: unknown[] = [];
  if (isPlugboardClientError(error, "validation")) {
    reasons.push(
      ...(error.details?.issues ?? []).map((i) => (i as { message?: unknown })?.message),
    );
  } else if (isPlugboardClientError(error, "upstream_error")) {
    reasons.push(error.details?.message);
  }
  const added = [...new Set(reasons)].filter(
    (reason) => typeof reason === "string" && reason !== "" && !error.message.includes(reason),
  );
  return added.length > 0 ? `${error.message}: ${added.slice(0, 3).join("; ")}` : error.message;
}

export type Query = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  query?: Query;
  /**
   * Sent as JSON, except a `FormData`, which is sent as multipart, and a `Uint8Array`, which is
   * sent as it is (`application/octet-stream`).
   */
  body?: unknown;
  signal?: AbortSignal;
}

export interface PlugboardClient {
  readonly basePath: string;
  /**
   * Calls a route. `path` is relative to `basePath` and already has its parameters filled in
   * (use `routePath`). Resolves with the parsed JSON body, or `undefined` for 204.
   */
  request<T>(method: string, path: string, options?: RequestOptions): Promise<T>;
  /** Like `request`, for a route that answers bytes (a skill file). */
  requestBytes(method: string, path: string, options?: RequestOptions): Promise<Uint8Array>;
}

export interface PlugboardClientOptions {
  /** Default `/api/plugboard`, as on the server. */
  basePath?: string;
  /** Default `globalThis.fetch`. */
  fetch?: typeof fetch;
}

export const DEFAULT_BASE_PATH = "/api/plugboard";

/** `basePath` without a trailing slash; `/` becomes the empty string. */
export function normalizeBasePath(basePath: string): string {
  return basePath.replace(/\/+$/, "");
}

/**
 * Fills a route-table path: `routePath("/connectors/:id/tools", { id })`. Parameters are
 * percent-encoded, and `.` and `..` are refused because URL resolution would collapse them,
 * so a parameter can never add or remove a path segment.
 */
export function routePath(template: string, params: Record<string, string> = {}): string {
  return template.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined || value === "") throw new Error(`missing route parameter ${name}`);
    if (value === "." || value === "..") throw new Error(`invalid route parameter ${name}`);
    return encodeURIComponent(value);
  });
}

/** `?a=1&b=2` from the defined values of `query`, or the empty string. */
export function queryString(query: Query | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

export function createPlugboardClient(options: PlugboardClientOptions = {}): PlugboardClient {
  const basePath = normalizeBasePath(options.basePath ?? DEFAULT_BASE_PATH);
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  /** Resolves with an ok response; anything else is thrown as a `PlugboardClientError`. */
  async function send(method: string, path: string, opts: RequestOptions): Promise<Response> {
    const headers: Record<string, string> = { accept: "application/json" };
    const init: RequestInit = { method, headers, credentials: "same-origin" };
    if (opts.signal) init.signal = opts.signal;
    if (opts.body instanceof FormData) {
      init.body = opts.body; // fetch sets the content type, which holds the boundary
    } else if (ArrayBuffer.isView(opts.body)) {
      headers["content-type"] = "application/octet-stream";
      init.body = opts.body as Uint8Array<ArrayBuffer>;
    } else if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    let res: Response;
    try {
      res = await doFetch(`${basePath}${path}${queryString(opts.query)}`, init);
    } catch (cause) {
      if (opts.signal?.aborted) throw cause;
      throw new PlugboardClientError(
        "network_error",
        "The Plugboard API did not respond",
        0,
        undefined,
        {
          cause,
        },
      );
    }

    if (!res.ok) throw await errorFromResponse(res);
    return res;
  }

  async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await send(method, path, opts);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (text === "") return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (cause) {
      throw new PlugboardClientError(
        "http_error",
        `The Plugboard API answered ${res.status} with a body that is not JSON`,
        res.status,
        undefined,
        { cause },
      );
    }
  }

  async function requestBytes(
    method: string,
    path: string,
    opts: RequestOptions = {},
  ): Promise<Uint8Array> {
    return new Uint8Array(await (await send(method, path, opts)).arrayBuffer());
  }

  return { basePath, request, requestBytes };
}

async function errorFromResponse(res: Response): Promise<PlugboardClientError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const error =
    typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  if (typeof error === "object" && error !== null) {
    const { code, message, details } = error as Record<string, unknown>;
    if (typeof code === "string" && typeof message === "string") {
      // A server code this client does not know yet still comes through as itself.
      return new PlugboardClientError(
        code as ErrorCode,
        message,
        res.status,
        details as PlugboardClientErrorDetails<ErrorCode>,
      );
    }
  }
  return new PlugboardClientError(
    "http_error",
    `The Plugboard API answered ${res.status}`,
    res.status,
  );
}
