// Owner: the catalog check issue (#36). `pnpm catalog:check [id…]` checks curated catalog entries
// without credentials (catalog.md §1.1). It is a maintainer script, not part of the package build.

import {
  checkResourceAllowed,
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  extractWWWAuthenticateParams,
  type FetchLike,
  resourceUrlFromServerUrl,
} from "@modelcontextprotocol/client";
import { z } from "zod";
import { parseCurated } from "../src/core/catalog.ts";
import { strictCatalogEntrySchema } from "../src/core/catalog-entry.ts";
import { assertAllowedUrl, createCheckedFetch } from "../src/core/checked-fetch.ts";
import type { ResolvedConfig } from "../src/core/config.ts";
import { isPlugboardError } from "../src/core/errors.ts";
import { checkHeaders } from "../src/core/header-declarations.ts";
import type { CatalogEntry, CheckedFetch } from "../src/core/types.ts";
import { connectUpstream, isUnauthorized, toUpstreamError } from "../src/core/upstream.ts";

/** Longest the MCP handshake may take; the checked fetch does not time out `mcp` streams. */
const INITIALIZE_TIMEOUT_MS = 30_000;

/** Entries checked at the same time. */
const CONCURRENCY = 6;

export interface CheckOptions {
  /** Allow http and private addresses, for tests against local fixture servers (security.md §4). */
  allowPrivateNetwork?: boolean;
  /** Replaces the checked fetch built from `allowPrivateNetwork` (tests). */
  fetch?: CheckedFetch;
  /** How long the MCP handshake may take. Default 30 seconds. */
  initializeTimeoutMs?: number;
}

export interface EntryCheck {
  id: string;
  url: string;
  ok: boolean;
  /** What each step found, in order, for the PR and the maintainer. */
  lines: string[];
  /** Why the entry fails; empty when `ok`. */
  errors: string[];
}

/** The steps of catalog.md §1.1 for one entry. Never throws: every failure is in `errors`. */
export async function checkEntry(
  entry: CatalogEntry,
  options: CheckOptions = {},
): Promise<EntryCheck> {
  const allowPrivateNetwork = options.allowPrivateNetwork ?? false;
  const fetch = options.fetch ?? createCheckedFetch({ allowPrivateNetwork });
  const result: EntryCheck = { id: entry.id, url: entry.url, ok: false, lines: [], errors: [] };
  const fail = (message: string) => result.errors.push(message);

  // 1. https and the SSRF policy.
  try {
    assertAllowedUrl(entry.url, { allowPrivateNetwork });
  } catch (error) {
    fail(`url: ${describe(error)}`);
    return finish(result);
  }
  result.lines.push("url: allowed");
  checkHeaderDeclarations(entry, result);

  // 2. An MCP initialize with no credentials: 200 or 401.
  const timeoutMs = options.initializeTimeoutMs ?? INITIALIZE_TIMEOUT_MS;
  const outcome = await initialize(entry, fetch, timeoutMs);
  if (outcome.kind === "error") {
    fail(`initialize: ${outcome.message}`);
  } else if (outcome.kind === "ok") {
    result.lines.push(`initialize: 200 (${outcome.server})`);
    if (entry.auth !== "none") {
      fail(`initialize: answered without credentials, but auth is "${entry.auth}"`);
    }
  } else {
    // The scheme is not printed: GitHub Actions masks text after "Bearer" in its logs.
    result.lines.push(
      `initialize: 401${outcome.challenge ? " with a WWW-Authenticate challenge" : ""}`,
    );
    if (entry.auth === "none") fail('initialize: needs credentials, but auth is "none"');
    if (entry.auth === "oauth") await checkOAuth(entry, outcome.response, fetch, result);
    // 4. API-key headers must be declared.
    if (entry.auth === "headers") {
      if (entry.headers && entry.headers.length > 0) {
        result.lines.push(`headers: ${entry.headers.map((h) => h.name).join(", ")}`);
      } else {
        fail('headers: auth is "headers" but the entry declares no headers');
      }
    }
  }

  // 5. The icon answers 200 with an image content type.
  if (entry.iconUrl !== undefined) await checkIcon(entry.iconUrl, fetch, result);
  return finish(result);
}

type InitializeOutcome =
  | { kind: "ok"; server: string }
  | { kind: "unauthorized"; response: Response | undefined; challenge: boolean }
  | { kind: "error"; message: string };

async function initialize(
  entry: CatalogEntry,
  fetch: CheckedFetch,
  timeoutMs: number,
): Promise<InitializeOutcome> {
  let unauthorized: Response | undefined;
  const config = { appName: "plugboard-catalog-check" } as ResolvedConfig;
  try {
    const client = await connectUpstream(
      { config, fetch },
      entry,
      {},
      {
        signal: AbortSignal.timeout(timeoutMs),
        onResponse: (response) => {
          if (response.status === 401) unauthorized = response;
        },
      },
    );
    const info = client.getServerVersion();
    await client.close().catch(() => {});
    return { kind: "ok", server: info ? `${info.name} ${info.version}` : "no server info" };
  } catch (error) {
    if (isUnauthorized(error)) {
      const challenge = !!unauthorized?.headers.get("www-authenticate");
      return { kind: "unauthorized", response: unauthorized, challenge };
    }
    return { kind: "error", message: describe(toUpstreamError(error)) };
  }
}

/**
 * Declared headers are what make a 401 an API-key server at connect (catalog.md §2), so only an
 * `auth: "headers"` entry may declare them, and they must pass the checks of an install
 * (catalog.md §2.1).
 */
function checkHeaderDeclarations(entry: CatalogEntry, result: EntryCheck): void {
  if (!entry.headers || entry.headers.length === 0) return;
  if (entry.auth !== "headers") {
    result.errors.push(
      `headers: declared, but auth is "${entry.auth}"; a server that answers 401 would connect with API-key headers`,
    );
  }
  try {
    checkHeaders(entry.headers);
  } catch (error) {
    const issues = isPlugboardError(error)
      ? (error.details as { issues?: { path: unknown[]; message: string }[] } | undefined)?.issues
      : undefined;
    if (!issues) throw error;
    for (const issue of issues) {
      result.errors.push(`headers: ${issue.path.join(".")}: ${issue.message}`);
    }
  }
}

/** 3. Protected-resource metadata (RFC 9728) and authorization-server metadata (RFC 8414). */
async function checkOAuth(
  entry: CatalogEntry,
  challenge: Response | undefined,
  fetch: CheckedFetch,
  result: EntryCheck,
): Promise<void> {
  const fetchFn: FetchLike = (input, init) => fetch(input, { ...init, purpose: "discovery" });
  const fail = (message: string) => result.errors.push(message);
  const resourceMetadataUrl = challenge
    ? extractWWWAuthenticateParams(challenge).resourceMetadataUrl
    : undefined;

  let resource: Awaited<ReturnType<typeof discoverOAuthProtectedResourceMetadata>>;
  try {
    resource = await discoverOAuthProtectedResourceMetadata(
      entry.url,
      resourceMetadataUrl ? { resourceMetadataUrl } : {},
      fetchFn,
    );
  } catch (error) {
    fail(`oauth: protected-resource metadata did not resolve: ${describe(error)}`);
    return;
  }
  result.lines.push(
    `oauth: protected-resource metadata ${resourceMetadataUrl ? "from WWW-Authenticate" : "from the well-known URL"}`,
  );
  // The connect flow refuses metadata for another resource (RFC 9728 §3.3; the SDK's
  // selectResourceURL), so the check does too.
  if (
    !checkResourceAllowed({
      requestedResource: resourceUrlFromServerUrl(entry.url),
      configuredResource: resource.resource,
    })
  ) {
    fail(`oauth: the protected-resource metadata is for ${resource.resource}, not ${entry.url}`);
    return;
  }
  const authorizationServer = resource.authorization_servers?.[0];
  if (!authorizationServer) {
    fail("oauth: the protected-resource metadata lists no authorization server");
    return;
  }

  let metadata: Awaited<ReturnType<typeof discoverAuthorizationServerMetadata>>;
  try {
    metadata = await discoverAuthorizationServerMetadata(authorizationServer, { fetchFn });
  } catch (error) {
    fail(`oauth: authorization-server metadata did not resolve: ${describe(error)}`);
    return;
  }
  if (!metadata) {
    fail(`oauth: no authorization-server metadata for ${authorizationServer}`);
    return;
  }
  const cimd = metadata.client_id_metadata_document_supported === true;
  const dcr = typeof metadata.registration_endpoint === "string";
  result.lines.push(
    `oauth: issuer ${metadata.issuer}, CIMD ${cimd ? "yes" : "no"}, DCR ${dcr ? "yes" : "no"}`,
  );
  // What the SDK's startAuthorization needs before it builds an authorization URL.
  if (!metadata.response_types_supported.includes("code")) {
    fail("oauth: the authorization server does not support the authorization code response type");
  }
  const pkce = metadata.code_challenge_methods_supported;
  if (pkce && !pkce.includes("S256")) {
    fail("oauth: the authorization server does not support PKCE with S256");
  }
  if (!cimd && !dcr && entry.requiresPreregisteredClient !== true) {
    fail(
      "oauth: the authorization server supports neither CIMD nor DCR, so the entry must set requiresPreregisteredClient: true",
    );
  }
  if ((cimd || dcr) && entry.requiresPreregisteredClient === true) {
    result.lines.push(
      "oauth: note: requiresPreregisteredClient is set although CIMD or DCR is advertised",
    );
  }
}

async function checkIcon(iconUrl: string, fetch: CheckedFetch, result: EntryCheck): Promise<void> {
  try {
    const response = await fetch(iconUrl, { purpose: "metadata", headers: { Accept: "image/*" } });
    const type = response.headers.get("content-type") ?? "";
    await response.body?.cancel().catch(() => {});
    if (response.status === 200 && /^image\//i.test(type.trim())) {
      result.lines.push(`icon: 200 ${type}`);
    } else {
      result.errors.push(`icon: ${response.status} ${type || "no content type"}`);
    }
  } catch (error) {
    result.errors.push(`icon: ${describe(error)}`);
  }
}

function finish(result: EntryCheck): EntryCheck {
  result.ok = result.errors.length === 0;
  return result;
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const details = (error as { details?: { message?: unknown } }).details;
    const extra = typeof details?.message === "string" ? `: ${details.message}` : "";
    return `${error.message}${extra}`;
  }
  return String(error);
}

/** Checks entries a few at a time and returns the results in the entries' order. */
export async function checkEntries(
  entries: readonly CatalogEntry[],
  options: CheckOptions = {},
): Promise<EntryCheck[]> {
  // One checked fetch, and so one connection pool, for every entry.
  const shared: CheckOptions = {
    ...options,
    fetch:
      options.fetch ??
      createCheckedFetch({ allowPrivateNetwork: options.allowPrivateNetwork ?? false }),
  };
  const results: EntryCheck[] = new Array(entries.length);
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const i = next++;
      results[i] = await checkEntry(entries[i] as CatalogEntry, shared);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, entries.length) }, worker));
  return results;
}

/** One block of output per entry: a mark, the id and URL, then the findings and errors. */
export function formatCheck(check: EntryCheck): string {
  const lines = [`${check.ok ? "ok  " : "FAIL"} ${check.id}  ${check.url}`];
  for (const line of check.lines) lines.push(`       ${line}`);
  for (const error of check.errors) lines.push(`     ✗ ${error}`);
  return lines.join("\n");
}

/**
 * Parses a catalog file. Without the private-network flag it is exactly the startup check of
 * catalog.json (`parseCurated`); with it, http URLs are allowed so fixture servers can be listed.
 */
export function parseEntries(
  input: unknown,
  { allowHttp }: { allowHttp: boolean },
): CatalogEntry[] {
  if (!allowHttp) return parseCurated(input);
  const parsed = z.array(strictCatalogEntrySchema).safeParse(input);
  if (!parsed.success) throw new Error(`Invalid catalog:\n${z.prettifyError(parsed.error)}`);
  const seen = new Set<string>();
  for (const entry of parsed.data) {
    if (seen.has(entry.id)) throw new Error(`Invalid catalog: duplicate catalog id "${entry.id}"`);
    seen.add(entry.id);
  }
  return parsed.data;
}

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** Reads a catalog file given with `--catalog`. */
  readFile(path: string): Promise<string>;
  /** The bundled catalog.json, when no `--catalog` is given. */
  bundled(): Promise<unknown>;
}

const USAGE =
  "usage: pnpm catalog:check [--catalog <file>] [--dangerously-allow-private-network] [--] [id…]";

/**
 * The command: checks every entry, or only the given ids, and returns the exit code (0 when
 * every checked entry passes, 1 when one fails, 2 for a usage or catalog error).
 */
export async function main(
  argv: readonly string[],
  io: CliIo,
  options: CheckOptions = {},
): Promise<number> {
  const ids: string[] = [];
  let catalogPath: string | undefined;
  let allowPrivateNetwork = options.allowPrivateNetwork ?? false;
  let optionsEnded = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (optionsEnded) {
      ids.push(arg);
    } else if (arg === "--") {
      optionsEnded = true;
    } else if (arg === "--catalog") {
      catalogPath = argv[++i];
      if (catalogPath === undefined || catalogPath.startsWith("-")) {
        io.err(USAGE);
        return 2;
      }
    } else if (arg === "--dangerously-allow-private-network") {
      allowPrivateNetwork = true;
    } else if (arg === "--help" || arg === "-h") {
      io.out(USAGE);
      return 0;
    } else if (arg.startsWith("-")) {
      io.err(`unknown option ${arg}\n${USAGE}`);
      return 2;
    } else {
      ids.push(arg);
    }
  }

  let entries: CatalogEntry[];
  try {
    const raw =
      catalogPath === undefined ? await io.bundled() : JSON.parse(await io.readFile(catalogPath));
    entries = parseEntries(raw, { allowHttp: allowPrivateNetwork });
  } catch (error) {
    io.err(describe(error));
    return 2;
  }

  const unknown = ids.filter((id) => !entries.some((e) => e.id === id));
  if (unknown.length > 0) {
    io.err(`unknown catalog id: ${unknown.join(", ")}`);
    return 2;
  }
  const selected = ids.length === 0 ? entries : entries.filter((e) => ids.includes(e.id));
  if (selected.length === 0) {
    io.err("the catalog has no entries to check");
    return 2;
  }

  const results = await checkEntries(selected, { ...options, allowPrivateNetwork });
  for (const result of results) io.out(formatCheck(result));
  const failed = results.filter((r) => !r.ok);
  io.out(
    failed.length === 0
      ? `\n${results.length} checked, all passed`
      : `\n${results.length} checked, ${failed.length} failed: ${failed.map((r) => r.id).join(", ")}`,
  );
  return failed.length === 0 ? 0 : 1;
}
