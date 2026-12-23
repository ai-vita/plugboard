// Maps a server of the official MCP registry (server.schema.json) to a `RegistryResult`
// (catalog.md §1.2). The registry is written by any publisher, so everything in it is untrusted:
// each field is copied only when it has the right type, and a server that cannot become a valid
// result is skipped (null), because the handler parses results with the view schema before
// sending them.

import { assertAllowedUrl } from "./checked-fetch.ts";
import { isReservedHeaderName } from "./headers.ts";
import type { HeaderDecl } from "./types.ts";
import type { RegistryResult } from "./views.ts";

type HeaderVariables = NonNullable<HeaderDecl["variables"]>;
type JsonObject = Record<string, unknown>;

/** An HTTP field name (RFC 9110 §5.1), the rule the connectors module installs with. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** A `{variable}` in a value template, as the connectors module reads it at install. */
const TEMPLATE_VARIABLE = /\{([^{}]*)\}/g;

/**
 * Maps one registry `server` (server.schema.json) to a `RegistryResult`, or null when it has no
 * usable Streamable HTTP remote or cannot be shown: servers without remotes, stdio-only servers,
 * SSE-only servers, templated or refused URLs, and malformed header declarations are skipped.
 */
export function toRegistryResult(
  server: unknown,
  allowPrivateNetwork: boolean,
): RegistryResult | null {
  if (!isObject(server) || !nonEmptyString(server.name)) return null;
  const remotes = Array.isArray(server.remotes) ? server.remotes : [];
  // The first Streamable HTTP remote that maps, so a templated first remote does not hide a
  // usable second one.
  for (const remote of remotes) {
    if (!isObject(remote) || remote.type !== "streamable-http") continue;
    const url = usableUrl(remote.url, allowPrivateNetwork);
    if (url === null) continue;
    const headers = toHeaderDecls(remote.headers);
    if (headers === undefined) continue;
    return result(server, server.name, url, headers);
  }
  return null;
}

function result(
  server: JsonObject,
  name: string,
  url: string,
  headers: HeaderDecl[] | null,
): RegistryResult {
  return {
    name,
    title: nonEmptyString(server.title) ? server.title : null,
    description: typeof server.description === "string" ? server.description : null,
    url,
    headers,
    repositoryUrl: isObject(server.repository) ? webUrl(server.repository.url) : null,
    verified: false,
  };
}

/**
 * A remote URL Plugboard can install: an http(s) URL the SSRF policy accepts by its form (the
 * checked fetch still resolves and checks the address on every request). A URL template such as
 * `https://{tenant}.example.com/mcp` needs values a registry result cannot carry, so it is skipped.
 */
function usableUrl(value: unknown, allowPrivateNetwork: boolean): string | null {
  if (typeof value !== "string" || /[{}]/.test(value)) return null;
  try {
    return assertAllowedUrl(value, { allowPrivateNetwork }).href;
  } catch {
    return null;
  }
}

/** A repository link the UI can show: http(s) only, so a `javascript:` URL never becomes a link. */
function webUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = URL.parse(value);
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : null;
}

/**
 * Maps `remotes[].headers` (KeyValueInput) to `HeaderDecl[]` field by field: `name`,
 * `description`, `isRequired`, `isSecret`, `value` and `variables` (each with `description`,
 * `isRequired`, `isSecret`, `default`). Fields `HeaderDecl` lacks (`format`, `choices`, a
 * header-level `default`) are dropped. Returns null for no headers, and undefined when a
 * declaration cannot be installed, so the caller skips the server: no name, a name that is not
 * an HTTP field name, is reserved (auth.md §2) or repeats, or a template variable that cannot be
 * declared (an empty `{}` or `{__proto__}`).
 *
 * The defaults differ: the registry's `isRequired` and `isSecret` default to false, `HeaderDecl`'s
 * to true. `isRequired` is therefore always written, so an optional header stays optional;
 * `isSecret` is copied only when given, so a header the publisher did not mark stays secret (a
 * masked field is the safe mistake for an API key). A template variable the publisher used in
 * `value` but did not declare (common in registry data) is declared with the header's own
 * `isRequired` and `isSecret`, so the result can be installed.
 */
function toHeaderDecls(value: unknown): HeaderDecl[] | null | undefined {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return undefined;
  if (value.length === 0) return null;
  const decls: HeaderDecl[] = [];
  const seen = new Set<string>();
  for (const header of value) {
    if (!isObject(header) || typeof header.name !== "string") return undefined;
    const lower = header.name.toLowerCase();
    if (!HEADER_NAME.test(header.name) || isReservedHeaderName(header.name) || seen.has(lower)) {
      return undefined;
    }
    seen.add(lower);
    const decl: HeaderDecl = { name: header.name };
    if (typeof header.description === "string") decl.description = header.description;
    decl.isRequired = header.isRequired === true;
    if (typeof header.isSecret === "boolean") decl.isSecret = header.isSecret;
    if (typeof header.value === "string") decl.value = header.value;
    const variables = withTemplateVariables(decl, toVariables(header.variables));
    if (variables) decl.variables = variables;
    if (templateVariables(decl).some((name) => !variables || !Object.hasOwn(variables, name))) {
      return undefined;
    }
    decls.push(decl);
  }
  return decls;
}

function toVariables(value: unknown): HeaderVariables | undefined {
  if (!isObject(value)) return undefined;
  const variables: HeaderVariables = {};
  for (const [name, input] of Object.entries(value)) {
    // JSON.parse makes "__proto__" an own key; assigning it would set the prototype instead.
    if (name === "__proto__" || !isObject(input)) continue;
    const variable: HeaderVariables[string] = {};
    if (typeof input.description === "string") variable.description = input.description;
    variable.isRequired = input.isRequired === true;
    if (typeof input.isSecret === "boolean") variable.isSecret = input.isSecret;
    if (typeof input.default === "string") variable.default = input.default;
    variables[name] = variable;
  }
  return variables;
}

/** Declares each `{name}` of the header's template that `variables` lacks. */
function withTemplateVariables(
  decl: HeaderDecl,
  variables: HeaderVariables | undefined,
): HeaderVariables | undefined {
  let result = variables;
  for (const name of templateVariables(decl)) {
    if (!name || name === "__proto__" || (result && Object.hasOwn(result, name))) continue;
    result ??= {};
    result[name] = {
      isRequired: decl.isRequired === true,
      ...(decl.isSecret !== undefined && { isSecret: decl.isSecret }),
    };
  }
  return result;
}

function templateVariables(decl: HeaderDecl): string[] {
  return Array.from((decl.value ?? "").matchAll(TEMPLATE_VARIABLE), (m) => m[1] as string);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
