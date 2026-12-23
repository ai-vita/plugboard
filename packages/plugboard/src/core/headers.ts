// Owner: #15 (API-key header authentication at connect). `connectWithHeaders` is auth.md §2:
// render the connector's declared headers from the request's `headerValues`, verify them by
// connecting with them, and save the rendered values. `modules/oauth.ts` calls it from the
// connect route when the unauthenticated probe answers 401 and the connector declares headers.
// Runtime header injection is #9; it reads the values this file saves.

import { aad, encryptJson } from "./encrypted.ts";
import { isPlugboardError, PlugboardError } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";
import { toolRefresh } from "./oauth/limits.ts";
import { updateToolCache } from "./tool-cache.ts";
import type {
  Connection,
  ConnectionPatch,
  ConnectionSecrets,
  Connector,
  HeaderDecl,
  McpClient,
} from "./types.ts";
import { connectUpstream, listToolDefs, toUpstreamError, upstreamStatus } from "./upstream.ts";

/** Attempts at a compare-and-swap write before giving up; each loss means another write won. */
const MAX_CAS_ATTEMPTS = 10;

/** An HTTP field name (RFC 9110 §5.1): a token. */
const FIELD_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** A `{variable}` in a header's value template. */
const TEMPLATE_VARIABLE = /\{([^{}\s]+)\}/g;

/** Characters a header value can never hold (Fetch: no NUL, CR or LF). */
const FORBIDDEN_VALUE_CHARS = /[\r\n\0]/;

/**
 * Header names a connector may not declare: they belong to the HTTP connection or to the MCP
 * transport, and setting them would break or hijack the request (auth.md §2).
 */
const RESERVED_NAMES = new Set([
  "accept",
  "accept-encoding",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "expect",
  "host",
  "keep-alive",
  "last-event-id",
  "mcp-protocol-version",
  "mcp-session-id",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const isReservedName = (name: string): boolean => {
  const lower = name.toLowerCase();
  return RESERVED_NAMES.has(lower) || lower.startsWith("proxy-") || lower.startsWith("sec-");
};

interface Issue {
  path: (string | number)[];
  message: string;
}

/** The variable names a value template references, in order, without repeats. */
export function templateVariables(template: string): string[] {
  return [...new Set(Array.from(template.matchAll(TEMPLATE_VARIABLE), (m) => m[1] as string))];
}

/** A value from `headerValues`, trimmed; undefined when absent or blank. */
function given(values: Record<string, string>, key: string): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const value = values[key]?.trim();
  return value ? value : undefined;
}

/**
 * Renders the connector's declared headers from the request's `headerValues` (auth.md §2 steps 1
 * and 2). Returns header name → value, ready to send.
 *
 * - No `headerValues`, or a required header or variable missing or blank: `headers_required`
 *   with the declarations, so the UI can build its form.
 * - A value with CR, LF or NUL, or a declaration that cannot be sent (an invalid, reserved or
 *   repeated header name): `validation`. Issues name the key, never the value.
 *
 * With a `value` template, each `{variable}` is replaced in one pass by `headerValues[variable]`,
 * else the variable's `default`, else, for a variable declared with `isRequired: false`, the empty
 * string; a variable the declaration does not list is required. Without one, the whole value is
 * `headerValues[name]`. An optional header (`isRequired: false`) is left out when the request
 * gives none of its values. Every value is trimmed, and a header that renders blank counts as
 * missing.
 */
export function renderHeaders(
  decls: readonly HeaderDecl[],
  headerValues: Record<string, string> | undefined,
): Record<string, string> {
  const issues: Issue[] = [];
  const seen = new Set<string>();
  decls.forEach((decl, index) => {
    const lower = decl.name.toLowerCase();
    let message: string | undefined;
    if (!FIELD_NAME.test(decl.name)) message = "Not a valid HTTP header name";
    else if (isReservedName(decl.name)) message = "This header cannot be set by a connector";
    else if (seen.has(lower)) message = "This header is declared twice";
    if (message) issues.push({ path: ["connector", "headers", index, "name"], message });
    seen.add(lower);
  });
  if (issues.length > 0) {
    throw new PlugboardError("validation", "The connector declares headers that cannot be sent", {
      issues,
    });
  }

  const required = () =>
    new PlugboardError("headers_required", "This server needs API-key headers", {
      headers: [...decls],
    });
  if (headerValues === undefined) throw required();
  const values = headerValues;

  // Values are checked before they are used, so an issue names the request key that holds them.
  for (const key of Object.keys(values)) {
    if (FORBIDDEN_VALUE_CHARS.test(values[key] ?? "")) {
      issues.push({
        path: ["body", "headerValues", key],
        message: "A header value cannot contain line breaks or NUL",
      });
    }
  }
  if (issues.length > 0)
    throw new PlugboardError("validation", "Invalid header values", { issues });

  const rendered: Record<string, string> = {};
  let missing = false;
  decls.forEach((decl, index) => {
    const isRequired = decl.isRequired !== false;
    let value: string;
    if (decl.value === undefined) {
      const own = given(values, decl.name);
      if (own === undefined) {
        if (isRequired) missing = true;
        return;
      }
      value = own;
    } else {
      const names = templateVariables(decl.value);
      if (!isRequired && names.length > 0 && names.every((n) => given(values, n) === undefined)) {
        return;
      }
      const resolved = new Map<string, string>();
      for (const name of names) {
        const variable =
          decl.variables && Object.hasOwn(decl.variables, name) ? decl.variables[name] : undefined;
        const fromRequest = given(values, name);
        if (fromRequest !== undefined) resolved.set(name, fromRequest);
        else if (variable?.default !== undefined) resolved.set(name, variable.default.trim());
        else if (variable?.isRequired === false) resolved.set(name, "");
        else missing = true;
      }
      if (resolved.size < names.length) return;
      value = decl.value.replace(TEMPLATE_VARIABLE, (_m, name: string) => resolved.get(name) ?? "");
      value = value.trim();
    }
    if (FORBIDDEN_VALUE_CHARS.test(value)) {
      issues.push({
        path: ["connector", "headers", index, "value"],
        message: "The header's template or defaults contain line breaks or NUL",
      });
      return;
    }
    if (!value) {
      if (isRequired) missing = true;
      return;
    }
    rendered[decl.name] = value;
  });
  if (issues.length > 0) {
    throw new PlugboardError("validation", "The connector declares headers that cannot be sent", {
      issues,
    });
  }
  if (missing) throw required();
  return rendered;
}

/** Replaces every header value in an upstream error's message, so no API ever returns one. */
function redactValues(error: PlugboardError, headers: Record<string, string>): PlugboardError {
  if (!isPlugboardError(error, "upstream_error")) return error;
  let message = error.details.message;
  const secrets = Object.values(headers)
    .filter((v) => v.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) message = message.split(secret).join("[redacted]");
  if (message === error.details.message) return error;
  const { status } = error.details;
  return new PlugboardError("upstream_error", error.message, {
    ...(status !== undefined && { status }),
    message,
  });
}

/** A compare-and-swap update that re-reads and retries when another write won. */
async function casUpdate(
  deps: ModuleDeps,
  orgId: string,
  id: string,
  patch: (row: Connection) => ConnectionPatch,
): Promise<Connection | null> {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const row = await deps.store.connections.get(orgId, id);
    if (!row) return null;
    let written: Connection | null;
    try {
      written = await deps.store.connections.update(orgId, id, patch(row), row.version);
    } catch (error) {
      if (isPlugboardError(error, "not_found")) return null;
      throw error;
    }
    if (written) return written;
  }
  throw new PlugboardError("conflict", "The connection kept changing; try again");
}

/** Lists tools through the verified client and refreshes the cache; never fails the caller. */
async function refreshToolCache(deps: ModuleDeps, connector: Connector, client: McpClient) {
  try {
    const tools = await listToolDefs(client, AbortSignal.timeout(toolRefresh.timeoutMs));
    await updateToolCache(deps.store, connector.orgId, connector.id, tools);
  } catch (error) {
    const detail = isPlugboardError(error) ? `${error.code}: ${error.message}` : String(error);
    console.warn(
      `[plugboard] could not refresh the tool cache of connector ${connector.id}: ${detail}`,
    );
  }
}

/**
 * auth.md §2: renders the headers, connects with them through `connectUpstream` (catalog.md §2)
 * and, on success, saves them encrypted in `secrets.headers` with `status: active`,
 * `auth_type: headers` and `credentials_version` incremented. A 401 or 403 is
 * `invalid_credentials` and saves nothing. The connection row exists already (connect step 2).
 */
export async function connectWithHeaders(
  deps: ModuleDeps,
  connector: Connector,
  connection: Connection,
  headerValues: Record<string, string> | undefined,
): Promise<{ status: "connected" }> {
  const headers = renderHeaders(connector.headers ?? [], headerValues);

  let client: McpClient;
  try {
    client = await connectUpstream(deps, connector, { headers });
  } catch (error) {
    const status = upstreamStatus(error);
    if (status === 401 || status === 403) {
      throw new PlugboardError("invalid_credentials", "The server rejected these headers");
    }
    throw redactValues(toUpstreamError(error), headers);
  }

  try {
    const written = await casUpdate(deps, connection.orgId, connection.id, (row) => ({
      secrets: encryptJson<ConnectionSecrets>(
        deps.crypto,
        { headers },
        aad.connectionSecrets(row.id),
      ),
      status: "active",
      authType: "headers",
      expiresAt: null,
      // A label belongs to the credentials it came with; a switch from OAuth drops it.
      accountLabel: row.authType === "headers" ? row.accountLabel : null,
      credentialsVersion: row.credentialsVersion + 1,
    }));
    if (!written) {
      throw new PlugboardError("conflict", "The connection was deleted while connecting");
    }
    await refreshToolCache(deps, connector, client);
  } finally {
    await client.close().catch(() => {});
  }
  return { status: "connected" };
}
