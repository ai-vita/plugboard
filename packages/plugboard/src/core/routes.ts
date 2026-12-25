// The typed route table of http-api.md §1. Modules implement these routes; the handler (#2)
// routes by it. Paths are relative to basePath, with :params and a trailing *wildcard.

import type { z } from "zod";
import type { Api } from "./api.ts";
import * as s from "./schemas.ts";
import type { Action } from "./types.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type RouteAuth = "context" | "public" | "token";

/** `connection.*.manage` and `skill.*.manage`: the org or personal action, by the target's scope. */
export type RouteAction = Action | "connection.*.manage" | "skill.*.manage";

/** What the request body is. Content types and limits follow security.md §3. */
export type RouteBody =
  | { type: "json"; schema: z.ZodType }
  | { type: "multipart"; schema: z.ZodType }
  | { type: "bytes" };

/** What a successful response is. */
export type RouteResponse =
  | { type: "json"; schema: z.ZodType }
  /** 204 with no body. */
  | { type: "empty" }
  /** File bytes, served as security.md §3 says. */
  | { type: "bytes" }
  /** 303 to `returnTo` (auth.md §1.1). */
  | { type: "redirect" }
  /** MCP Streamable HTTP (gateway.md). */
  | { type: "mcp" };

export interface RouteSpec {
  method: Method;
  path: string;
  auth: RouteAuth;
  action: RouteAction | null;
  /** The `caps.api` function (http-api.md §2), or null for routes it does not offer. */
  api: string | null;
  /** The module that implements the route (contracts.md §5). */
  module: ModuleName;
  params?: z.ZodType;
  query?: z.ZodType;
  body?: RouteBody;
  /**
   * The `caps.api` input key that holds the parsed body, for an api whose input wraps it
   * (`setPolicy`'s `policy`). Without it a JSON or multipart body's fields are spread into the
   * input; a `bytes` body is always `content`.
   */
  bodyKey?: string;
  response: RouteResponse;
}

export const MODULE_NAMES = [
  "catalog",
  "registry",
  "connectors",
  "connections",
  "oauth",
  "policy",
  "skills",
  "skill-sources",
  "tokens",
  "gateway",
] as const;
export type ModuleName = (typeof MODULE_NAMES)[number];

const json = (schema: z.ZodType) => ({ type: "json", schema }) as const;
const empty = { type: "empty" } as const;

// biome-ignore format: one route per line, in the order of http-api.md §1
export const routeTable = [
  { method: "GET", path: "/catalog", auth: "context", action: "catalog.read", api: "catalog.list", module: "catalog", query: s.catalogListQuery, response: json(s.catalogListOutput) },
  { method: "GET", path: "/registry/search", auth: "context", action: "catalog.read", api: "registry.search", module: "registry", query: s.registrySearchQuery, response: json(s.registrySearchOutput) },
  { method: "GET", path: "/connectors", auth: "context", action: "connector.read", api: "connectors.list", module: "connectors", response: json(s.connectorListOutput) },
  { method: "POST", path: "/connectors", auth: "context", action: "connector.manage", api: "connectors.create", module: "connectors", body: json(s.createConnectorBody), response: json(s.connectorViewSchema) },
  { method: "GET", path: "/connectors/:id", auth: "context", action: "connector.read", api: "connectors.get", module: "connectors", params: s.idParams, response: json(s.connectorViewSchema) },
  { method: "PATCH", path: "/connectors/:id", auth: "context", action: "connector.manage", api: "connectors.update", module: "connectors", params: s.idParams, body: json(s.updateConnectorBody), response: json(s.connectorViewSchema) },
  { method: "DELETE", path: "/connectors/:id", auth: "context", action: "connector.manage", api: "connectors.delete", module: "connectors", params: s.idParams, response: empty },
  { method: "PUT", path: "/connectors/:id/client", auth: "context", action: "connector.manage", api: "connectors.setClient", module: "connectors", params: s.idParams, body: json(s.setClientBody), response: empty },
  { method: "DELETE", path: "/connectors/:id/client", auth: "context", action: "connector.manage", api: "connectors.deleteClient", module: "connectors", params: s.idParams, response: empty },
  { method: "PUT", path: "/connectors/:id/policy", auth: "context", action: "connector.manage", api: "connectors.setPolicy", module: "policy", params: s.idParams, body: json(s.policySchema), bodyKey: "policy", response: json(s.policySchema) },
  { method: "GET", path: "/connectors/:id/tools", auth: "context", action: "connector.read", api: "connections.tools", module: "connections", params: s.idParams, query: s.toolsQuery, response: json(s.toolsOutput) },
  { method: "POST", path: "/connectors/:id/connect", auth: "context", action: "connection.*.manage", api: "connections.connect", module: "oauth", params: s.idParams, body: json(s.connectBody), response: json(s.connectOutput) },
  { method: "PATCH", path: "/connectors/:id/connection", auth: "context", action: "connection.*.manage", api: "connections.update", module: "connections", params: s.idParams, body: json(s.updateConnectionBody), response: json(s.connectionViewSchema) },
  { method: "DELETE", path: "/connectors/:id/connection", auth: "context", action: "connection.*.manage", api: "connections.delete", module: "connections", params: s.idParams, query: s.deleteConnectionQuery, response: empty },
  { method: "GET", path: "/oauth/callback", auth: "public", action: null, api: null, module: "oauth", query: s.oauthCallbackQuery, response: { type: "redirect" } },
  { method: "GET", path: "/oauth/client.json", auth: "public", action: null, api: null, module: "oauth", response: json(s.clientMetadataDocument) },
  { method: "GET", path: "/skills", auth: "context", action: "skill.read", api: "skills.list", module: "skills", response: json(s.skillListOutput) },
  { method: "GET", path: "/skills/search", auth: "context", action: "skill.read", api: "skills.search", module: "skill-sources", query: s.skillSearchQuery, response: json(s.skillSearchOutput) },
  { method: "POST", path: "/skills", auth: "context", action: "skill.*.manage", api: "skills.create", module: "skills", body: json(s.createSkillBody), response: json(s.skillViewSchema) },
  { method: "POST", path: "/skills/install", auth: "context", action: "skill.*.manage", api: "skills.install", module: "skill-sources", body: json(s.installSkillBody), response: json(s.skillViewSchema) },
  { method: "POST", path: "/skills/upload", auth: "context", action: "skill.*.manage", api: "skills.upload", module: "skill-sources", body: { type: "multipart", schema: s.uploadSkillInput }, response: json(s.skillViewSchema) },
  { method: "GET", path: "/skills/:id", auth: "context", action: "skill.read", api: "skills.get", module: "skills", params: s.idParams, response: json(s.skillDetailOutput) },
  { method: "GET", path: "/skills/:id/files/*path", auth: "context", action: "skill.read", api: "skills.readFile", module: "skills", params: s.fileParams, response: { type: "bytes" } },
  { method: "PUT", path: "/skills/:id/files/*path", auth: "context", action: "skill.*.manage", api: "skills.writeFile", module: "skills", params: s.fileParams, query: s.writeSkillFileQuery, body: { type: "bytes" }, response: empty },
  { method: "DELETE", path: "/skills/:id/files/*path", auth: "context", action: "skill.*.manage", api: "skills.deleteFile", module: "skills", params: s.fileParams, response: empty },
  { method: "PATCH", path: "/skills/:id", auth: "context", action: "skill.*.manage", api: "skills.update", module: "skills", params: s.idParams, body: json(s.updateSkillBody), response: json(s.skillViewSchema) },
  { method: "DELETE", path: "/skills/:id", auth: "context", action: "skill.*.manage", api: "skills.delete", module: "skills", params: s.idParams, response: empty },
  { method: "GET", path: "/skills/:id/update", auth: "context", action: "skill.read", api: "skills.checkUpdate", module: "skill-sources", params: s.idParams, response: json(s.skillUpdateCheckOutput) },
  { method: "POST", path: "/skills/:id/update", auth: "context", action: "skill.*.manage", api: "skills.applyUpdate", module: "skill-sources", params: s.idParams, response: json(s.skillViewSchema) },
  { method: "GET", path: "/tokens", auth: "context", action: "token.manage", api: "tokens.list", module: "tokens", response: json(s.tokenListOutput) },
  { method: "POST", path: "/tokens", auth: "context", action: "token.manage", api: "tokens.create", module: "tokens", body: json(s.createTokenBody), response: json(s.createTokenOutput) },
  { method: "DELETE", path: "/tokens/:id", auth: "context", action: "token.manage", api: "tokens.delete", module: "tokens", params: s.idParams, response: empty },
  { method: "POST", path: "/mcp", auth: "token", action: null, api: null, module: "gateway", response: { type: "mcp" } },
] as const satisfies readonly RouteSpec[];

export type RouteTable = typeof routeTable;
export type ApiName = Extract<RouteTable[number]["api"], string>;

/** The route of a method and table path, for modules that build a Route from the table. */
export function routeSpec(method: Method, path: string): RouteSpec {
  const spec = routeTable.find((r) => r.method === method && r.path === path);
  if (!spec) throw new Error(`no route ${method} ${path} in the route table`);
  return spec;
}

// Compile-time check that the table's `api` names are exactly the functions of `Api`.
type ApiFunctionName = {
  [N in Exclude<keyof Api, "purge">]: `${N}.${Extract<keyof Api[N], string>}`;
}[Exclude<keyof Api, "purge">];
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const apiNamesMatch: Same<ApiName, ApiFunctionName> = true;
void apiNamesMatch;
