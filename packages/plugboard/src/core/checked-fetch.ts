// Owner: the checked-fetch issue (#5). SSRF-safe fetch and URL helpers (security.md §1–§3).
//
// The address rules come from Executor's vendored `safe-dns.ts` and `url-policy.ts`; this file is
// the wiring (security.md §2 reads Executor's `safe-fetch.ts` as the recipe, it is not copied).

import { Agent, type Dispatcher } from "undici";
import { type AddressLookup, safeLookup } from "../vendor/executor/safe-dns.ts";
import {
  httpsOnlyUrlPolicy,
  parseDestination,
  withoutUrlSecrets,
} from "../vendor/executor/url-policy.ts";
import { PlugboardError } from "./errors.ts";
import type { CheckedFetch, FetchPurpose } from "./types.ts";

/** Redirects followed before giving up (security.md §1). */
export const MAX_REDIRECTS = 5;

/** Time to open a TCP and TLS connection (security.md §1). */
export const CONNECT_TIMEOUT_MS = 10_000;

/**
 * Total time for one call, every redirect hop included (security.md §1). It covers reading the
 * body too, except for `mcp`, whose body is a stream: there it ends when the headers arrive.
 */
export const TOTAL_TIMEOUT_MS: Record<FetchPurpose, number> = {
  mcp: 60_000,
  discovery: 15_000,
  metadata: 15_000,
  download: 60_000,
};

/** Purposes whose response body is a long-lived stream, outside the total timeout. */
const STREAMED: ReadonlySet<FetchPurpose> = new Set(["mcp"]);

/**
 * Largest response body for purposes whose bodies are read into memory (security.md §1). `mcp`
 * bodies are streams and `download` bodies are limited by their reader while streaming.
 */
export const RESPONSE_LIMIT_BYTES: Record<FetchPurpose, number | undefined> = {
  mcp: undefined,
  discovery: 1_000_000,
  metadata: 1_000_000,
  download: undefined,
};

/**
 * Request headers that survive a redirect to another origin. Everything else, `Authorization`,
 * cookies and every connector header included, stays on the origin it was meant for.
 */
const CROSS_ORIGIN_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-language",
  "content-type",
  "mcp-protocol-version",
  "user-agent",
]);

/** Headers that describe a request body; they go when a redirect drops the body. */
const BODY_HEADERS = ["content-encoding", "content-language", "content-length", "content-type"];

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface CheckedFetchOptions {
  allowPrivateNetwork: boolean;
}

/**
 * Seams for tests; production code calls `createCheckedFetch`. `dispatcher` replaces the pinned
 * undici agent (so the address checks of the connection no longer apply), `resolve` replaces the
 * system resolver behind them, and `timeouts` overrides `TOTAL_TIMEOUT_MS`.
 */
export interface CheckedFetchDeps {
  dispatcher?: Dispatcher;
  resolve?: AddressLookup;
  timeouts?: Partial<Record<FetchPurpose, number>>;
}

export function createCheckedFetch(options: CheckedFetchOptions): CheckedFetch {
  return createCheckedFetchWith(options, {});
}

export function createCheckedFetchWith(
  options: CheckedFetchOptions,
  deps: CheckedFetchDeps,
): CheckedFetch {
  const dispatcher = deps.dispatcher ?? createAgent(options, deps.resolve);
  const timeouts = { ...TOTAL_TIMEOUT_MS, ...deps.timeouts };

  return async (input, init) => {
    const {
      purpose,
      method: initMethod,
      headers: initHeaders,
      body: initBody,
      signal,
      ...rest
    } = init;
    const timeoutMs = timeouts[purpose];
    if (timeoutMs === undefined) {
      throw new TypeError(`unknown checked fetch purpose: ${String(purpose)}`);
    }
    // The caller cannot pick another dispatcher or let fetch follow redirects unchecked.
    const passThrough: RequestInit & { dispatcher?: unknown } = { ...rest };
    delete passThrough.redirect;
    delete passThrough.dispatcher;

    let url = assertAllowedUrl(String(input), options);
    let method = (initMethod ?? "GET").toUpperCase();
    let headers = new Headers(initHeaders);
    let body = initBody ?? null;

    const timer = new AbortController();
    const handle = setTimeout(
      () => timer.abort(new DOMException("checked fetch timed out", "TimeoutError")),
      timeoutMs,
    );
    const stopTimer = () => clearTimeout(handle);
    const timedOut = () =>
      new PlugboardError("upstream_error", `no response within ${timeoutMs / 1000} s`, {
        message: `${redact(url.href)} did not answer within ${timeoutMs / 1000} s`,
      });
    const combined = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;

    try {
      for (let hop = 0; ; hop++) {
        let response: Response;
        try {
          response = await fetch(url, {
            ...passThrough,
            method,
            headers,
            body,
            redirect: "manual",
            signal: combined,
            dispatcher,
          } as RequestInit);
        } catch (error) {
          throw translateError(error, url, timer.signal.aborted ? timedOut : undefined);
        }

        const location = response.headers.get("location");
        if (!REDIRECT_STATUSES.has(response.status) || location === null) {
          if (STREAMED.has(purpose)) {
            stopTimer();
            return response;
          }
          return wrapBody(response, {
            limit: RESPONSE_LIMIT_BYTES[purpose],
            settle: stopTimer,
            failure: (error) => (timer.signal.aborted ? timedOut() : error),
          });
        }
        await response.body?.cancel();

        if (hop === MAX_REDIRECTS) {
          throw new PlugboardError("upstream_error", `more than ${MAX_REDIRECTS} redirects`, {
            status: response.status,
            message: `more than ${MAX_REDIRECTS} redirects from ${redact(url.href)}`,
          });
        }

        const next = nextHop(location, url, options);
        const nextMethod = redirectMethod(response.status, method);
        if (nextMethod !== method) {
          method = nextMethod;
          body = null;
          for (const name of BODY_HEADERS) headers.delete(name);
        } else if (body !== null) {
          if (!isReplayable(body)) {
            throw new PlugboardError("upstream_error", "cannot resend a streamed body", {
              status: response.status,
              message: `a ${response.status} redirect needs the request body again, which was a stream`,
            });
          }
          // The body can hold credentials (a token request's client_secret, a refresh token).
          if (next.origin !== url.origin) {
            throw new PlugboardError("upstream_error", "redirect would send the body elsewhere", {
              status: response.status,
              message: `a ${response.status} redirect from ${redact(url.href)} would resend the request body to ${redact(next.href)}`,
            });
          }
        }
        if (next.origin !== url.origin) headers = crossOriginHeaders(headers);
        url = next;
      }
    } catch (error) {
      stopTimer();
      throw error;
    }
  };
}

/** Returns the parsed URL, or throws `blocked_url` when the URL breaks the policy of security.md §1. */
export function assertAllowedUrl(url: string, options: { allowPrivateNetwork: boolean }): URL {
  const parsed = options.allowPrivateNetwork
    ? parseAnyHttpUrl(url)
    : parseDestination(url, httpsOnlyUrlPolicy);
  if (parsed === undefined) {
    throw new PlugboardError("blocked_url", "this URL is not allowed", { url: redact(url) });
  }
  return parsed;
}

/** Returns `path` when it is a same-site relative path (security.md §3), else throws `validation`. */
export function validateReturnTo(path: string): string {
  const base = "https://return-to.invalid";
  const ok =
    path.startsWith("/") &&
    !path.startsWith("//") &&
    !path.startsWith("/\\") &&
    // Browsers drop tabs and newlines from URLs, so "/\t/evil" would become "//evil".
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point.
    !/[\u0000-\u001f\u007f]/u.test(path) &&
    URL.parse(path, base)?.origin === base;
  if (!ok) {
    throw new PlugboardError("validation", "returnTo must be a relative path on this site", {
      issues: [{ path: ["returnTo"], message: "must start with a single / and stay on this site" }],
    });
  }
  return path;
}

/** Removes query parameters and userinfo, for logs and errors (auth.md §3.1). */
export function redact(url: string): string {
  // Parse first: WHATWG accepts spellings without "//" (`https:user:pw@host`), which Executor's
  // text scan, written for free text, does not see.
  const parsed = URL.parse(url);
  if (parsed !== null) {
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  }
  return withoutUrlSecrets(url)
    .replace(/[?#].*$/su, "")
    .replace(/^([a-z][a-z0-9+.-]*:[/\\]*)[^/\\]*@/iu, "$1");
}

function createAgent(options: CheckedFetchOptions, resolve?: AddressLookup): Agent {
  return new Agent({
    // The total timeout bounds every purpose but `mcp`, whose quiet SSE streams must not be cut;
    // the MCP SDK times out its own requests.
    bodyTimeout: 0,
    connect: options.allowPrivateNetwork
      ? { timeout: CONNECT_TIMEOUT_MS }
      : // One resolution per connection, checked and then used to connect (DNS rebinding).
        { timeout: CONNECT_TIMEOUT_MS, lookup: safeLookup(httpsOnlyUrlPolicy, resolve) },
  });
}

/** With the private-network flag (security.md §4): any http(s) URL without userinfo or fragment. */
function parseAnyHttpUrl(value: string): URL | undefined {
  const url = URL.parse(value);
  if (url === null || url.username || url.password || url.href.includes("#")) return undefined;
  return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
}

function nextHop(location: string, from: URL, options: CheckedFetchOptions): URL {
  const resolved = URL.parse(location, from);
  if (resolved === null) {
    throw new PlugboardError("blocked_url", "the redirect target is not a URL", {
      url: redact(location),
    });
  }
  // A fragment is never sent; Executor's policy refuses URLs that carry one.
  resolved.hash = "";
  return assertAllowedUrl(resolved.href, options);
}

function crossOriginHeaders(headers: Headers): Headers {
  const kept = new Headers();
  for (const [name, value] of headers) {
    if (CROSS_ORIGIN_HEADERS.has(name)) kept.set(name, value);
  }
  return kept;
}

function translateError(
  error: unknown,
  url: URL,
  timedOut: (() => PlugboardError) | undefined,
): unknown {
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if (cause.name === "DestinationRefused") {
      return new PlugboardError(
        "blocked_url",
        "the host resolves to an address that is not allowed",
        {
          url: redact(url.href),
        },
      );
    }
  }
  return timedOut ? timedOut() : error;
}

/** 301 and 302 turn POST into GET, 303 turns everything but HEAD into GET (Fetch §4.4). */
function redirectMethod(status: number, method: string): string {
  if (status === 303 && method !== "HEAD") return "GET";
  if ((status === 301 || status === 302) && method === "POST") return "GET";
  return method;
}

/** Bodies fetch can send a second time; a stream or async iterable is used up by the first send. */
function isReplayable(body: BodyInit): boolean {
  return (
    typeof body === "string" ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof Blob ||
    body instanceof URLSearchParams ||
    body instanceof FormData
  );
}

/**
 * Rebuilds the response around a body that stops at `limit` bytes (`upstream_error`), reports a
 * failure through `failure` (so the total timeout reads as `upstream_error`), and calls `settle`
 * once the body is done, failed or cancelled.
 */
function wrapBody(
  response: Response,
  hooks: { limit: number | undefined; settle: () => void; failure: (error: unknown) => unknown },
): Response {
  const { limit, settle, failure } = hooks;
  const source = response.body;
  if (source === null) {
    settle();
    return response;
  }
  const tooLarge = () =>
    new PlugboardError("upstream_error", "response body too large", {
      status: response.status,
      message: `the response from ${redact(response.url)} is larger than ${limit} bytes`,
    });

  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (limit !== undefined && Number.isFinite(declared) && declared > limit) {
    settle();
    void source.cancel();
    throw tooLarge();
  }

  const reader = source.getReader();
  let seen = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        settle();
        controller.error(failure(error));
        return;
      }
      if (chunk.done) {
        settle();
        controller.close();
        return;
      }
      seen += chunk.value.byteLength;
      if (limit !== undefined && seen > limit) {
        settle();
        void reader.cancel();
        controller.error(tooLarge());
        return;
      }
      controller.enqueue(chunk.value);
    },
    cancel(reason) {
      settle();
      return reader.cancel(reason);
    },
  });
  const wrapped = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  // A constructed Response has no URL; callers (the MCP SDK among them) may read it. Its `type`
  // reads "default" and `redirected` false, which no caller relies on.
  Object.defineProperty(wrapped, "url", { value: response.url });
  return wrapped;
}
