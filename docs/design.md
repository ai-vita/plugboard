# Plugboard design

**Status:** v1 design, 2026-12-23. This document is the single source of truth for Plugboard. Every issue cites the sections it implements. When an implementation finds the design wrong or incomplete, the same pull request fixes this document and says so in its description.

**Conventions:** "must" is a requirement that an issue's tests check. "Should" is the default that an implementer may change with a reason in the PR. Section numbers are stable; add new sections at the end of a chapter instead of renumbering.

## Contents

1. [Summary](#1-summary)
2. [Goals and non-goals](#2-goals-and-non-goals)
3. [Landscape](#3-landscape)
4. [Package shape and quickstart](#4-package-shape-and-quickstart)
5. [Host integration](#5-host-integration)
6. [Shared contracts](#6-shared-contracts)
7. [Data model](#7-data-model)
8. [Connectors](#8-connectors)
9. [Runtime](#9-runtime)
10. [MCP gateway](#10-mcp-gateway)
11. [Skills](#11-skills)
12. [HTTP API](#12-http-api)
13. [Client: hooks and UI registry](#13-client-hooks-and-ui-registry)
14. [Example app](#14-example-app)
15. [Testing](#15-testing)
16. [Repository and tooling](#16-repository-and-tooling)
17. [Hosted edition: Vita](#17-hosted-edition-vita)
18. [Later](#18-later)
19. [Risks](#19-risks)
20. [Decisions](#20-decisions)
21. [References and licensing](#21-references-and-licensing)

## 1. Summary

Plugboard is an open-source npm package that a web application embeds to manage two kinds of agent capability:

- **Connectors:** remote MCP servers (Notion, Linear, Atlassian, …) that an organization installs, with OAuth or API-key authentication, encrypted credential storage and per-tool policy.
- **Skills:** [Agent Skills](https://agentskills.io) packages (a `SKILL.md` plus files) installed from GitHub, uploaded as a zip or written in the UI.

It works like Better Auth: one package with subpath exports, about fifteen lines of host code, the host's own users and organizations, and tables in the host's own database. Credentials never leave the host.

Plugboard is the **management plane**: catalog, connections, OAuth, credential custody, tool policy, skill management and UI. The **runtime plane** reuses existing libraries:

- The official MCP TypeScript SDK v2 (`@modelcontextprotocol/client`, `@modelcontextprotocol/server`) for the protocol, OAuth discovery, PKCE, token exchange and refresh, and for the gateway server.
- TanStack AI (`@tanstack/ai-mcp`, `@tanstack/ai-skills`, `@tanstack/ai-harness`) to give tools and skills to an agent.

Two entry points share one core:

- A **TanStack harness plugin** gives each agent run the connectors and skills of that run's organization and user.
- An **aggregated MCP gateway** gives external clients (Claude Code, Cursor) one URL with every connector the user can use.

Scope limits: remote Streamable HTTP MCP servers only; no local stdio servers; no OpenAPI, GraphQL or prebuilt actions.

The open-source edition is the package, a shadcn UI registry and a Next.js example. The hosted edition is Vita, which embeds the package (§17).

## 2. Goals and non-goals

### 2.1 Goals (v1)

- **Catalog:** a curated list of about 30 official remote MCP servers, live search of the official MCP registry (marked unverified), and custom URLs.
- **Connections:** organization-shared and personal connections; authentication by none, API-key headers or OAuth; encrypted storage; disconnect.
- **Tool policy:** each tool is Allow, Ask (needs human approval before each call) or Block.
- **Skills:** install from GitHub (skills.sh is used for search only), upload a zip, write and edit in the UI; organization and personal scopes.
- **Runtime:** the harness plugin and the MCP gateway, authenticated with personal access tokens.
- **Example:** a Next.js app where a user signs up, creates an organization, connects a server, installs a skill, uses both in a chat, and connects Claude Code through the gateway.

### 2.2 Non-goals (v1)

- Local stdio MCP servers, MCP servers running in a sandbox, OpenAPI/GraphQL/Composio-style connectors.
- User accounts, organizations and sign-in: these belong to the host.
- The agent loop (TanStack AI's job) and the approval UI (the host's job; the example app shows one).
- An OAuth 2.1 authorization server for the gateway, needed by OAuth-only clients such as claude.ai and ChatGPT (§10.7 keeps room for it).
- Storing tool-call audit records: Plugboard calls an `onToolCall` hook and the host stores what it wants.
- Edge runtimes: the SSRF protection needs Node's DNS and undici, so Plugboard supports the Node runtime only.

## 3. Landscape

Read on 2026-12-23. Plugboard's position: no MIT-licensed, embeddable, multi-tenant layer with UI exists for remote MCP connectors and skills. The closest projects are standalone gateways or platforms, or client libraries that manage one connection.

| Project | License | Shape | Difference from Plugboard |
|---|---|---|---|
| Kortix CompanyOS | Elastic 2.0 | Whole platform (sessions, sandboxes, channels, connectors) | Connectors are a part of the platform, mixed with Composio and OpenAPI. The license forbids offering it as a hosted service. Design reference only; never copy code. |
| Metorial | FSL-1.1 (Apache after two years) | Standalone MCP gateway with identity layer and skills | Closest competitor, but a separate service with its own SSO and RBAC. FSL is not OSI open source. |
| Executor | MIT | Standalone product with its own identity, database and UI | Packages are private and built on Effect/workerd. Four small files are worth vendoring (§8.9). |
| MCPHub, ContextForge, Obot, MCPJungle, ToolHive, MetaMCP | Apache/MIT/MPL | Self-hosted gateways | Separate services, mostly Go or Python, for companies controlling employees' MCP use, not for embedding in a product. |
| TanStack `@tanstack/ai-mcp` | MIT | Runtime MCP client with browser OAuth and pluggable token storage | Handles one connection. No CIMD, `state` check, issuer-bound pre-registered clients or race-safe invalidation; no organizations, catalog, policy or UI. Plugboard uses it and contributes general fixes upstream (§20, D3). |
| mcp-use, Mastra MCPClient, AI SDK MCP, Cloudflare Agents SDK | MIT/Apache | Client libraries | Manage connections, not multi-tenant custody. |
| Composio, Smithery Connect, Pipedream Connect, Arcade, Klavis | Closed, hosted | Integration platforms | Credentials are held by a third party. |
| LibreChat | MIT | Chat app with per-user MCP OAuth | Not a competitor; the best reference code to read. |
| Open Connector (OOMOL) | Modified Apache 2.0 (no hosted connector service); ≤ v1.9.4 plain Apache | Standalone gateway with an embeddable headless runtime | Most similar architecture (MCP gateway with an OAuth server, encrypted credentials, scoped tenants). Its core is 1,800+ prebuilt actions; remote MCP is a side feature without CIMD; it has its own storage and tenancy and no skills. Reference only. |
| Coral | Apache 2.0 core; `ee/` is commercial | Rust standalone gateway (desktop app or team server) | Gives a team's coding agents one MCP URL, with code-mode custom tools and Allow/Ask/Block policy. One organization per deployment, so it cannot be embedded in a multi-tenant product. Stronger than our gateway for "one URL for a team"; our gateway stays a by-product entry. |

What Plugboard borrows:

- From Coral: three-tier tool policy; tools of an unconnected personal connection stay listed and the call asks the user to connect.
- From Open Connector: the tenant is fixed when an authorization starts and the callback cannot change it; later, a discovery-tool surface for gateways with many tools (§18).
- From Executor: SSRF helpers, the `WWW-Authenticate` parser and tool-name suggestions (§8.9).

Main risk: TanStack AI moving into this layer. Answer: complement it (Plugboard owns organizations, catalog, policy, skill management and UI) and contribute general OAuth fixes upstream.

## 4. Package shape and quickstart

### 4.1 Exports

One npm package, `plugboard`, with four subpath exports:

| Export | Contents | Depends on |
|---|---|---|
| `plugboard` | Server core: config, HTTP handler `(Request) => Promise<Response>`, `caps.api.*`, `caps.runtime`, OAuth provider, encryption, curated catalog, MCP gateway | MCP SDK v2, undici, ipaddr.js, zod |
| `plugboard/drizzle` | Drizzle table definitions for Postgres and MySQL and the `Store` implementation | drizzle-orm (peer) |
| `plugboard/react` | React hooks over the HTTP API | react (peer) |
| `plugboard/tanstack-ai` | TanStack harness plugin | `@tanstack/ai-mcp`, `@tanstack/ai-skills`, `@tanstack/ai-harness` (peers) |

The core must not import TanStack, React or Drizzle. UI components are not in the package; they ship as a shadcn registry (§13.2), copied into the host with `npx shadcn add`, like Better Auth UI.

### 4.2 Quickstart

```ts
// lib/plugboard.ts
import { plugboard } from "plugboard";
import { drizzleStore } from "plugboard/drizzle";
import { db } from "./db";
import { auth } from "./auth";

export const caps = plugboard({
  baseURL: process.env.APP_URL!,               // e.g. https://app.example.com
  secret: process.env.PLUGBOARD_SECRET!,       // ≥ 32 random bytes
  store: drizzleStore(db, { dialect: "pg" }),
  async getContext(req) {                      // users, orgs and roles come from the host
    const s = await auth.api.getSession({ headers: req.headers });
    const orgId = s?.session.activeOrganizationId;
    if (!s || !orgId) return null;
    const member = await auth.api.getActiveMember({ headers: req.headers });
    return { userId: s.user.id, orgId, role: member?.role === "member" ? "member" : "admin" };
  },
});

// app/api/plugboard/[...all]/route.ts
import { caps } from "@/lib/plugboard";
export const runtime = "nodejs";
export const { GET, POST, PUT, PATCH, DELETE } = caps.handlers;

// the agent
import { plugboardPlugin } from "plugboard/tanstack-ai";
harness({ plugins: () => [plugboardPlugin(caps)] /* … */ });
```

The gateway is served by the same handler at `${baseURL}/api/plugboard/mcp` (§10).

### 4.3 Configuration

```ts
interface PlugboardConfig {
  baseURL: string;                    // origin of the host app, no trailing slash
  basePath?: string;                  // default "/api/plugboard"
  secret: string | string[];          // first = current key; the rest = previous keys still accepted for decryption (§8.6.1)
  store: Store;                       // §6.4
  getContext(req: Request): Promise<Context | null>;
  authorize?(ctx: Context, action: Action, resource?: ResourceRef): boolean | Promise<boolean>; // overrides §5.2
  appName?: string;                   // CIMD client_name and MCP client name; default "Plugboard"
  connectUrl?(connector: { id: string; slug: string }): string; // host page where a user connects; used in auth-required errors
  catalog?: {
    add?: CatalogEntry[];             // host's own entries
    override?: Record<string, Partial<CatalogEntry>>;
    disable?: string[];               // curated entry ids to hide
  };
  clients?: Record<string /* issuer */, { clientId: string; clientSecret?: string }>; // pre-registered OAuth clients
  connectionModes?: { shared?: boolean; personal?: boolean };  // default both true; Vita sets personal: false
  registry?: { enabled?: boolean; url?: string };              // default enabled, https://registry.modelcontextprotocol.io
  skillFiles?: SkillFiles;            // default: database implementation (§11.4)
  github?: { token?: string };        // optional, raises GitHub API limits for skill installs
  onToolCall?(event: ToolCallEvent): void | Promise<void>;     // §9.4
  dangerouslyAllowPrivateNetwork?: boolean; // tests only; plugboard() throws if true and NODE_ENV === "production" (§8.9)
}
```

`plugboard(config)` validates the config with zod and throws on invalid input. It returns `caps`:

```ts
interface Caps {
  handler(req: Request): Promise<Response>;
  handlers: { GET; POST; PUT; PATCH; DELETE };  // all equal to handler, for Next.js route exports
  api: Api;                                     // §12.2
  runtime(input: { orgId: string; userId?: string }): Promise<Runtime>; // §9.1
  connect(conn: RuntimeConnection): Promise<McpClient>;                // §9.1
  config: ResolvedConfig;                       // for adapters
}
```

## 5. Host integration

### 5.1 Context

Plugboard stores only the host's `userId` and `orgId` strings. It has no user or organization table. `getContext(req)` resolves the caller:

```ts
type Role = "admin" | "member";
interface Context { userId: string; orgId: string; role: Role }
```

`null` means not signed in or no active organization: the handler answers `401 unauthorized`. A host without organizations sets `orgId` to the user id and `role` to `"admin"`.

### 5.2 Permissions

Every operation names an action. The default rules:

| Action | Default | Resource |
|---|---|---|
| `catalog.read` | admin, member | – |
| `connector.read` | admin, member | connector |
| `connector.manage` (create, update, delete, set client, set policy) | admin | connector |
| `connection.shared.manage` (connect, disconnect) | admin | connector |
| `connection.personal.manage` | admin, member; own connections only | connector |
| `skill.read` | admin, member; org skills and own personal skills | skill |
| `skill.org.manage` | admin | skill |
| `skill.personal.manage` | admin, member; own skills only | skill |
| `token.manage` | admin, member; own tokens only | token |

"Own only" is enforced by Plugboard whatever `authorize` returns: a member can never act on another user's personal connection, personal skill or token. `authorize(ctx, action, resource)`, when given, replaces the role check for everything else.

### 5.3 Storage

v1 ships Drizzle in two dialects: Postgres (most new projects) and MySQL/TiDB (Vita). Tables are fixed (§7) and exported so the host adds them to its own drizzle-kit migrations. A CLI that generates tables, other ORMs and SQLite come later (§18).

### 5.4 Purge

Plugboard's tables have no foreign keys to host tables, so the host must call purge when it deletes data. Purge deletes rows and stored files only; it does not call upstream revocation endpoints.

| Call | Deletes |
|---|---|
| `caps.api.purge({ orgId })` | everything of the organization: connectors, connections, skills and their files, access tokens |
| `caps.api.purge({ userId })` | everything owned by the user in every organization: personal connections, personal skills and their files, access tokens |
| `caps.api.purge({ orgId, userId })` | the same, limited to one organization (a member leaves an organization) |

Shared connectors and shared connections created by a purged user stay. Purge runs `store.purge` in one transaction, then deletes the files of the deleted skills through `SkillFiles` (§11.4), so a host's own file storage is purged too.

### 5.5 Deployment

A long-running Node process (Fly, a VM, a container) is the best fit: upstream MCP clients are cached and reused. Serverless works, but each request may repeat the MCP handshake and tool listing. CIMD needs the host on https (§8.3.2). Key management is the host's responsibility (§8.6.1).

## 6. Shared contracts

These types, interfaces and rules are shared by every module. They are implemented once, in the contracts issue, before parallel work starts. Changing one needs a change to this section in the same PR.

### 6.1 Domain types

```ts
type Tier = "allow" | "ask" | "block";
type Sharing = "shared" | "personal" | "both";
type ConnectionScope = "shared" | "personal";
type ConnectionStatus = "pending" | "active" | "needs_reauth";
type AuthType = "none" | "headers" | "oauth";

interface Policy {
  default?: Tier;                     // connector-wide default; absent = use the hint rule (§8.8)
  tools?: Record<string, Tier>;       // keyed by the server's own tool name
  gatewayAsk?: "list" | "hide";       // default "list" (§10.4)
}

// Based on the MCP registry's KeyValueInput, so registry entries map directly.
interface HeaderDecl {
  name: string;                       // e.g. "Authorization"
  description?: string;
  isRequired?: boolean;               // default true
  isSecret?: boolean;                 // default true
  value?: string;                     // template, e.g. "Bearer {api_key}"; absent = the user enters the whole value
  variables?: Record<string, { description?: string; isRequired?: boolean; isSecret?: boolean; default?: string }>;
}

interface CatalogEntry {
  id: string;                         // ^[a-z0-9-]{1,24}$, unique; becomes the default connector slug
  title: string;
  description: string;
  url: string;                        // https Streamable HTTP endpoint
  iconUrl?: string;
  homepage?: string;
  auth: AuthType;                     // what the curated entry was verified with
  headers?: HeaderDecl[];             // when auth = "headers"
  requiresPreregisteredClient?: boolean; // the authorization server supports neither CIMD nor open DCR
  sharing?: Sharing;                  // suggested default, "both" when absent
  tags?: string[];
}

interface ToolDef {                   // MCP tool definition as listed by the server
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string };
}
```

Row types `Connector`, `Connection`, `Skill`, `SkillFileEntry` and `AccessToken` mirror the tables in §7 with camelCase fields and decrypted secrets typed as below:

```ts
interface ConnectionSecrets {
  tokens?: { access_token: string; refresh_token?: string; token_type: string; expires_in?: number; scope?: string; id_token?: string };
  client?: { issuer: string; client_id: string; client_secret?: string; registered: "dcr" }; // DCR result for this connection
  headers?: Record<string, string>;   // rendered header values (§8.4)
}
interface ConnectorClient { issuer: string; clientId: string; clientSecret?: string } // admin-entered pre-registered client
```

### 6.2 Errors

All errors are `PlugboardError` instances with a stable `code`. The HTTP handler serializes them as `{ "error": { "code": "...", "message": "...", "details": {...} } }` with the status below.

| Code | Status | When | Details |
|---|---|---|---|
| `unauthorized` | 401 | no context, or bad gateway token | – |
| `forbidden` | 403 | action not allowed | `{ action }` |
| `not_found` | 404 | resource missing or not visible to the caller | – |
| `validation` | 400 | invalid input (zod issues) | `{ issues }` |
| `conflict` | 409 | unique key taken (connector slug, skill name), or a concurrent update lost | `{ field? }` |
| `blocked_url` | 400 | SSRF policy rejected a URL (§8.9) | `{ url }` (secrets redacted) |
| `headers_required` | 400 | the server needs API-key headers and none or not all were given | `{ headers: HeaderDecl[] }` |
| `invalid_credentials` | 400 | the server rejected the given headers | – |
| `client_registration_required` | 409 | no OAuth client identity is possible (§8.3.2) | `{ issuer }` |
| `auth_required` | 401 | a runtime call needs a connection the user has not made, or one that needs re-authorization | `AuthRequiredDetails` |
| `upstream_error` | 502 | the MCP server or its authorization server failed | `{ status?, message }` |
| `too_large` | 413 | skill or file size limit (§11.6) | `{ limit }` |

```ts
interface AuthRequiredDetails {
  connectorId: string;
  connectorSlug: string;
  connectionId?: string;
  scope: ConnectionScope;
  reason: "not_connected" | "needs_reauth";
  connectUrl?: string;                // from config.connectUrl
}
```

`isAuthRequired(e)` tells adapters whether an error is `auth_required`. The core never throws TanStack's `AuthRequiredError`; the harness plugin maps it (§9.2).

### 6.3 Tool names

The name a model or gateway client sees is `exposedName(slug, serverToolName)`:

1. Replace every character of the server tool name outside `[A-Za-z0-9_-]` with `_`.
2. Join as `${slug}_${sanitized}`.
3. If the result is longer than 64 characters, keep the first 57 characters and append `_` plus the first 6 hex characters of the SHA-256 of the unsanitized `${slug}/${serverToolName}`.
4. If two tools of one runtime end with the same name, apply step 3's hash suffix to both.

The runtime keeps a lookup table from exposed name to `{ connectorId, serverToolName }`. Code must never recover a tool by splitting an exposed name on `_`.

Connector slugs match `^[a-z][a-z0-9-]{0,23}$` and are unique per organization. The default is the catalog id, or the title lowercased with other characters replaced by `-` and trimmed; on a clash, append `-2`, `-3`, ….

### 6.4 Store interface

The core talks to storage only through `Store`. `plugboard/drizzle` implements it; the contracts issue also ships an in-memory implementation for unit tests. All methods are scoped by `orgId` where the table has one, so a bug cannot read another organization's rows.

```ts
interface Store {
  connectors: {
    list(orgId: string): Promise<Connector[]>;
    get(orgId: string, id: string): Promise<Connector | null>;
    create(row: NewConnector): Promise<Connector>;                 // conflict on (orgId, slug)
    update(orgId: string, id: string, patch: Partial<Connector>): Promise<Connector>;
    delete(orgId: string, id: string): Promise<void>;              // also deletes its connections
  };
  connections: {
    listByConnector(orgId: string, connectorId: string): Promise<Connection[]>;
    listForUser(orgId: string, userId: string | null): Promise<Connection[]>; // shared + this user's personal
    get(orgId: string, id: string): Promise<Connection | null>;
    find(orgId: string, connectorId: string, ownerUserId: string | null): Promise<Connection | null>;
    upsertPending(row: NewConnection): Promise<Connection>;        // keeps an existing row's status and secrets
    update(orgId: string, id: string, patch: Partial<Connection>, expectedVersion?: number): Promise<Connection | null>; // null = version mismatch; success increments version
    delete(orgId: string, id: string): Promise<void>;
  };
  skills: {
    list(orgId: string, userId: string | null): Promise<Skill[]>;  // org skills + this user's personal skills
    get(orgId: string, id: string): Promise<Skill | null>;
    create(row: NewSkill): Promise<Skill>;                         // conflict on (orgId, ownerKey, name)
    update(orgId: string, id: string, patch: Partial<Skill>): Promise<Skill>;
    delete(orgId: string, id: string): Promise<void>;
  };
  skillFiles: {                                                    // backs the default SkillFiles (§11.4)
    list(skillId: string): Promise<{ path: string; size: number }[]>;
    read(skillId: string, path: string): Promise<Uint8Array | null>;
    write(skillId: string, path: string, content: Uint8Array): Promise<void>;
    delete(skillId: string, path?: string): Promise<void>;         // no path = all files of the skill
  };
  tokens: {
    list(orgId: string, userId: string): Promise<AccessToken[]>;
    create(row: NewAccessToken): Promise<AccessToken>;
    findByHash(hash: string): Promise<AccessToken | null>;
    touch(id: string, at: Date): Promise<void>;                    // last_used_at
    delete(orgId: string, userId: string, id: string): Promise<void>;
  };
  purge(target: { orgId?: string; userId?: string }): Promise<{ skillIds: string[] }>; // returns deleted skill ids so SkillFiles can be purged
  transaction<T>(fn: (store: Store) => Promise<T>): Promise<T>;
}
```

### 6.5 Modules and routes

The handler composes route modules so that parallel work never edits one router file. Each feature module exports:

```ts
interface Module {
  routes: Route[];
}
interface Route {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;                       // relative to basePath, with :params and a trailing *wildcard
  auth: "context" | "public" | "token";  // token = gateway personal access token (§10.2)
  handle(input: { req: Request; params: Record<string, string>; ctx: Context | null; deps: ModuleDeps }): Promise<Response>;
}
```

`ModuleDeps` gives a module the resolved config, store, crypto, checked fetch, catalog and `authorize` helper. The full route list is in §12.1; the contracts issue writes it as a typed table (method, path, auth, request and response zod schemas) that modules implement.

### 6.6 Utility contracts

- `checkedFetch(input, init): Promise<Response>`: the only `fetch` that touches a user- or server-supplied URL (§8.9).
- `encrypt(plaintext, aad) / decrypt(envelope, aad)` (§8.6.1).
- `newId(prefix)`: ids are `${prefix}_${26 chars Crockford base32}` from 16 random bytes; prefixes `con` (connector), `cnx` (connection), `skl` (skill), `pat` (access token).

## 7. Data model

Five tables, defined once per dialect in `plugboard/drizzle`. Column types: ids `varchar(32)`; host ids (`org_id`, user ids) `varchar(255)`; timestamps with milliseconds (`timestamp(3)`, `timestamptz(3)` on Postgres); JSON as `jsonb` on Postgres and `json` on MySQL; encrypted envelopes as `text` on Postgres and `mediumtext` on MySQL; binary as `bytea` on Postgres and `mediumblob` on MySQL. Every table has `created_at` and `updated_at`.

MySQL unique indexes allow many `NULL`s, so tables that need "one shared row" use a non-null `owner_key` column: the owner's user id, or `""` for shared or organization rows.

### 7.1 `pb_connector`

An MCP server installed in an organization.

| Column | Type | Notes |
|---|---|---|
| `id` | varchar(32) PK | `con_…` |
| `org_id` | varchar(255) | indexed |
| `slug` | varchar(24) | unique with `org_id` (§6.3) |
| `title` | varchar(255) | |
| `description` | text, null | |
| `icon_url` | text, null | |
| `catalog_id` | varchar(64), null | null for custom and registry connectors |
| `source` | enum `curated` \| `registry` \| `custom` | registry and custom are shown as unverified |
| `url` | text | https endpoint |
| `sharing` | enum `shared` \| `personal` \| `both` | §8.5 |
| `headers` | json, null | `HeaderDecl[]` |
| `policy` | json | `Policy`, default `{}` |
| `client` | encrypted, null | `ConnectorClient` (admin-entered pre-registered client, bound to its issuer) |
| `tools` | json, null | `{ tools: ToolDef[], fetchedAt: string }`, the tool cache (§8.7) |
| `enabled` | boolean | default true |
| `created_by` | varchar(255) | user id |

### 7.2 `pb_connection`

One set of credentials for a connector: the organization's shared connection, or one member's personal connection.

| Column | Type | Notes |
|---|---|---|
| `id` | varchar(32) PK | `cnx_…` |
| `org_id` | varchar(255) | indexed; copied from the connector for scoping and purge |
| `connector_id` | varchar(32) | indexed |
| `owner_user_id` | varchar(255), null | null for the shared connection |
| `owner_key` | varchar(255) | `owner_user_id` or `""`; unique with `connector_id` |
| `status` | enum `pending` \| `active` \| `needs_reauth` | |
| `auth_type` | enum `none` \| `headers` \| `oauth`, null | set when connected |
| `secrets` | encrypted, null | `ConnectionSecrets` |
| `expires_at` | timestamp, null | access-token expiry, for display |
| `account_label` | varchar(255), null | §8.3.5 |
| `version` | int | default 0; incremented by every update; compare-and-swap for tokens (§8.6.3) |
| `created_by` | varchar(255) | |

### 7.3 `pb_skill`

| Column | Type | Notes |
|---|---|---|
| `id` | varchar(32) PK | `skl_…` |
| `org_id` | varchar(255) | indexed |
| `owner_user_id` | varchar(255), null | null for organization skills |
| `owner_key` | varchar(255) | `owner_user_id` or `""`; unique with `org_id` and `name` |
| `name` | varchar(64) | from `SKILL.md` frontmatter |
| `description` | varchar(1024) | from frontmatter |
| `source` | json | `{ type: "github", repo: "owner/name", path: string, ref: string, commit: string } \| { type: "upload" } \| { type: "authored" }` |
| `revision` | int | starts at 1; incremented on every content change |
| `size_bytes` | int | total of all files |
| `enabled` | boolean | default true; an admin can disable an organization skill |
| `created_by` | varchar(255) | |

### 7.4 `pb_skill_file`

Used only by the default database `SkillFiles` (§11.4).

| Column | Type | Notes |
|---|---|---|
| `skill_id` | varchar(32) | primary key with `path` |
| `path` | varchar(512) | relative path, `/` separators (§11.6) |
| `content` | binary | at most 1 MB |
| `size` | int | |

### 7.5 `pb_access_token`

Personal access tokens for the gateway (§10.2).

| Column | Type | Notes |
|---|---|---|
| `id` | varchar(32) PK | `pat_…` |
| `org_id` | varchar(255) | |
| `user_id` | varchar(255) | indexed with `org_id` |
| `name` | varchar(255) | e.g. "Claude Code on laptop" |
| `token_prefix` | varchar(16) | first 12 characters, shown in the UI |
| `token_hash` | char(64) | SHA-256 hex, unique |
| `expires_at` | timestamp, null | null = never |
| `last_used_at` | timestamp, null | |

## 8. Connectors

### 8.1 Catalog

Three sources, shown together in the UI:

- **Curated:** `catalog.json`, bundled in the core and maintained by hand: about 30 official remote Streamable HTTP servers (for example Notion, Linear, Atlassian, Asana, Sentry, Stripe, HubSpot, GitHub). Each entry is a `CatalogEntry` (§6.1). An entry is added only after `pnpm catalog:check` passes for it (§8.1.1). Do not copy catalog data from Kortix or Open Connector; check every server yourself (§21.2).
- **Registry search:** live search of the official MCP registry, results marked unverified. The registry is too noisy to list wholesale: on 2026-12-23 it had more than 20,000 latest entries (counting stopped at 20,000), led by bulk publishers (apick.app 626, a2awire.com 235, smithery.ai 213), and the first result for "notion" was a proxy that needs a Smithery API key.
- **Custom URL:** an admin enters any https URL.

The host can add, override or disable curated entries (`config.catalog`).

#### 8.1.1 Catalog check script

`pnpm catalog:check [id…]` checks each entry without credentials and fails on any error:

1. The URL is https and passes the SSRF policy.
2. An MCP `initialize` with no credentials returns 200 (`auth: "none"`), or 401.
3. On 401 with `auth: "oauth"`: protected-resource metadata (RFC 9728, from `WWW-Authenticate` or the well-known URL) and authorization-server metadata resolve. Record whether the server advertises `client_id_metadata_document_supported` or a `registration_endpoint`; if neither, the entry must set `requiresPreregisteredClient: true`.
4. On 401 with `auth: "headers"`: the entry declares `headers`.
5. `iconUrl`, when set, answers 200 with an image content type.

A real sign-in to each vendor is a manual owner check (§15.4).

#### 8.1.2 Registry search

`GET /registry/search?q=&cursor=` calls `${registry.url}/v0.1/servers?search=<q>&version=latest&limit=30&cursor=<cursor>` through the checked fetch and maps each server:

- Keep only servers with a `remotes[]` entry of `type: "streamable-http"`; use the first such remote.
- Map `remotes[].headers` (KeyValueInput) to `HeaderDecl[]` field by field.
- Return `{ items: RegistryResult[], nextCursor }`, where a result has `name`, `title`, `description`, `url`, `headers`, `repositoryUrl` and `verified: false`.

Results are not cached. Installing one creates a connector with `source: "registry"`.

### 8.2 Installing a connector and detecting auth

An admin installs a connector from a curated entry, a registry result or a custom URL (`POST /connectors`). Installing stores the row only; it does not contact the server.

The auth type is detected when someone connects (§8.3.1), not ahead of time:

1. Send MCP `initialize` with no credentials through the checked fetch. 200 → `auth_type = none`, the connection is active.
2. 401 and the connector declares `headers` → API-key headers (§8.4).
3. 401 otherwise → OAuth (§8.3).
4. Any other status or a network failure → `upstream_error`.

Detection uses the core helper `connectUpstream`, the one place that builds an MCP SDK `Client` for a connector (used again by tool listing and the gateway).

### 8.3 OAuth

The MCP TypeScript SDK v2 (`@modelcontextprotocol/client` 2.6.0) does the protocol: protected-resource and authorization-server discovery, PKCE, the `resource` parameter, code exchange, refresh, and refresh on 401. Plugboard implements the SDK's `OAuthClientProvider` over its store. Plugboard does not reimplement any of these steps.

#### 8.3.1 Connect flow

`POST /connectors/:id/connect` with `{ scope: "shared" | "personal", returnTo?: string, headerValues?: Record<string, string> }`:

1. Check the action (`connection.shared.manage` or `connection.personal.manage`) and that the connector's `sharing` and `config.connectionModes` allow the scope. Validate `returnTo` (§8.9).
2. `store.connections.upsertPending`: create the row with `status: pending` if none exists. An existing row keeps its status and secrets until the new flow succeeds, so re-connecting never breaks a working connection.
3. Detect auth (§8.2). For `none`: set `status: active`, `auth_type: none`; respond `{ status: "connected" }`. For headers: §8.4.
4. For OAuth: run discovery with the SDK's helpers to learn the authorization server's `issuer` and capabilities, choose the client identity (§8.3.2), then call the SDK's `auth()` with a provider in **connect mode**. The provider's `redirectToAuthorization(url)` records the URL instead of redirecting.
5. Set the flow cookie (§8.3.3) and respond `{ status: "redirect", url }`. The client navigates the browser to `url`.

`GET /oauth/callback?code&state` (public route, the browser arrives from the authorization server):

1. Read and decrypt the cookie named after `state`. Missing, undecryptable or expired → redirect with `error=state_mismatch`.
2. Call `getContext(req)` again. Reject with `error=context_mismatch` unless `userId` and `orgId` equal the cookie's: the tenant is fixed when the flow starts and the callback cannot change it.
3. Call the SDK's `auth()` with the authorization code and the cookie's PKCE verifier.
4. Save tokens (§8.6), set `status: active`, `auth_type: oauth`, `expires_at`, `account_label` (§8.3.5).
5. List tools and update the tool cache (§8.7); a failure here is logged and does not fail the callback.
6. Delete the cookie and redirect (303) to `returnTo` (default `/`) with `plugboard=connected&connector=<id>`, or `plugboard=error&code=<code>&connector=<id>` on failure.

#### 8.3.2 Client identity

The provider chooses the OAuth client in the order of MCP spec 2026-07-28:

1. **Pre-registered client:** `config.clients[issuer]`, else the connector's `client` when its `issuer` equals the discovered issuer. Required by Google and GitHub, and by vendors that publish a registration endpoint but accept only approved clients (Kortix records Figma).
2. **CIMD (client ID metadata document):** when `baseURL` is https and the authorization server advertises `client_id_metadata_document_supported`. The provider sets the SDK's `clientMetadataUrl` to `${baseURL}${basePath}/oauth/client.json`; nothing is registered or stored.
3. **Dynamic client registration** (deprecated by the spec): when the server has a `registration_endpoint`. Register with `application_type: "web"`. The SDK calls `saveClientInformation`; store the result with its issuer in this connection's `secrets.client`, never shared across connections or organizations, so one revoked client cannot break every organization.
4. **None possible:** fail with `client_registration_required { issuer }`. The UI asks the admin for a client ID and secret and calls `PUT /connectors/:id/client` with `{ issuer, clientId, clientSecret? }`, which stores them encrypted in `pb_connector.client`.

`GET /oauth/client.json` (public) serves:

```json
{
  "client_id": "${baseURL}${basePath}/oauth/client.json",
  "client_name": "${appName}",
  "client_uri": "${baseURL}",
  "redirect_uris": ["${baseURL}${basePath}/oauth/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}
```

with `Content-Type: application/json` and `Cache-Control: public, max-age=3600`.

#### 8.3.3 Flow state cookie

Pending flow state lives in a cookie, not a table, so multiple instances and serverless work without shared state, and the flow is bound to the browser that started it: someone who obtains the authorization URL cannot attach their own account.

- Name: `pb_oauth_<state>`, where `state` is 32 random bytes, base64url. The provider's `state()` returns it.
- Value: encrypted (§8.6.1, AAD `oauth-flow`) JSON `{ v: 1, verifier, connectorId, connectionId, orgId, userId, scope, returnTo, issuer, exp }`.
- Attributes: `HttpOnly; SameSite=Lax; Path=${basePath}/oauth; Max-Age=600`, plus `Secure` when `baseURL` is https.

#### 8.3.4 Provider modes

| | Connect mode (connect route, callback) | Runtime mode (`caps.runtime`, gateway) |
|---|---|---|
| `tokens()` | – | latest tokens from the store |
| `saveTokens()` | compare-and-swap write (§8.6.3) | same |
| `redirectToAuthorization()` | records the URL | throws `auth_required { reason: needs_reauth }` |
| `saveClientInformation()` | stores DCR result | must not be reached: runtime never registers a client |
| `invalidateCredentials()` | – | re-read rule (§8.6.3) |

#### 8.3.5 Account label

Shown next to a connection ("Connected as …"). Taken from the token response, first match: the `email` or `name` claim of an `id_token` (decoded without verification, display only), a `workspace_name` field (Notion), an `account` or `user` string field. Otherwise null. A user can rename the label (`PATCH /connectors/:id/connection`).

### 8.4 API-key headers

A connector declares the headers it needs in `pb_connector.headers` (from the curated entry, the registry result or the admin). On connect:

1. If the request has no `headerValues`, or misses a required header or variable, fail with `headers_required { headers }`. The UI shows a form built from the declarations.
2. Render each header: with a `value` template, substitute `{variable}` from `headerValues` keyed by variable name; without one, the user's value is the whole header value. Values are trimmed; a CR or LF fails validation.
3. Send `initialize` with the rendered headers. 200 → save them in `secrets.headers`, `status: active`, `auth_type: headers`. 401 or 403 → `invalid_credentials`, nothing saved.

At runtime the checked fetch adds the headers to every upstream request. Header values are never returned by any API.

### 8.5 Shared and personal connections

- **Shared:** an admin connects once. Every member and every run without a user (schedules, automations) uses it. This is the default for Vita.
- **Personal:** a member connects their own account. It is used only in runs of that member.

A connector's `sharing` (`shared`, `personal`, `both`) limits which scopes may exist; `config.connectionModes` can turn a scope off for the whole host. Both apply: a scope is allowed only if both allow it.

**Resolution** for a run of `{ orgId, userId? }`, per enabled connector:

1. If `userId` is set and the personal scope is allowed, and the user's personal connection is `active` → use it.
2. Else, if the shared scope is allowed and the shared connection is `active` → use it.
3. Else, if `userId` is set, the personal scope is allowed and the tool cache is not empty → list the cached tools; every call fails with `auth_required` (`needs_reauth` if the user's personal row exists, else `not_connected`; scope `personal`).
4. Else, if the shared connection exists with `needs_reauth` and the tool cache is not empty → list the cached tools; every call fails with `auth_required` (`needs_reauth`, scope `shared`).
5. Else the connector contributes nothing.

### 8.6 Credentials

#### 8.6.1 Encryption

- AES-256-GCM. The key for each configured secret is HKDF-SHA256(secret, salt `"plugboard"`, info `"plugboard:v1"`), 32 bytes.
- Envelope: `pb1.<kid>.<iv>.<ciphertext>.<tag>` with base64url parts, 12-byte random IV, and `kid` = first 8 hex characters of SHA-256 of the derived key.
- Every call passes an AAD naming the purpose (`connection-secrets`, `connector-client`, `oauth-flow`) so an envelope cannot be moved between purposes.
- `config.secret` as an array: the first secret encrypts; all secrets decrypt, chosen by `kid`. Rotation: put the new secret first, keep the old one until every row has been rewritten (any update re-encrypts), then drop it. A rotation script is later work.
- Same envelope idea as Vita's `@vita/integrations/encryption.ts` (versioned AES-256-GCM), but keys are derived, not raw.
- Logs and errors never contain decrypted values. `redact(url)` removes query parameters and userinfo from URLs before they are logged or returned.

#### 8.6.2 Refresh

The SDK refreshes when a token has expired or the server answers 401, and calls `saveTokens`. Plugboard does no proactive refresh.

#### 8.6.3 Concurrency

Many vendors rotate single-use refresh tokens; two processes refreshing the same connection at once can lose the newer token.

- `saveTokens` writes with compare-and-swap: `UPDATE … SET secrets = ?, version = version + 1 WHERE id = ? AND version = ?`, using the version the provider read. On a mismatch, re-read; if the stored tokens are newer, keep them and drop ours.
- Within one process, at most one refresh per connection runs at a time; other requests for that connection wait for it and read the result.
- `invalidateCredentials("tokens" | "all")` never deletes. It re-reads the row: if the version changed, another process already refreshed and the caller retries once with the new tokens; if not, it sets `status: needs_reauth` and the call fails with `auth_required { reason: needs_reauth }`.

A test with two processes refreshing one connection at the same time against a server with rotating refresh tokens must leave the connection active (§15).

### 8.7 Tool listing and cache

`pb_connector.tools` caches the connector's tool list: `{ tools: ToolDef[], fetchedAt }`. It is a listing cache, not schema pinning (§18).

- Every successful `tools/list` through any connection of the connector replaces it: after connect, in runtime discovery, in the gateway and in `GET /connectors/:id/tools?refresh=1`.
- It is read when the caller has no usable connection (§8.5 steps 3 and 4) and by the policy UI.
- `GET /connectors/:id/tools` returns the cache with each tool's effective tier (§8.8). With `refresh=1`, it lists live through the caller's resolved connection first.

### 8.8 Tool policy

Each tool's tier is resolved by `resolveTier(policy, tool)`:

1. `policy.tools[tool.name]` if set;
2. else `policy.default` if set;
3. else `allow` if `tool.annotations.readOnlyHint === true`, otherwise `ask`.

Admins set the policy with `PUT /connectors/:id/policy`. Unknown tool names in `policy.tools` are kept, so a tool that disappears and comes back keeps its tier. `readOnlyHint` is declared by the server, not verified; it only sets the default and an admin can override it.

### 8.9 Security

- **Checked fetch.** Every request to a URL from a catalog entry, registry result, admin input or OAuth metadata goes through `checkedFetch`:
  - Only `https:` (and `http:` only when `dangerouslyAllowPrivateNetwork` is on).
  - Hostnames are resolved once with `safe-dns`; loopback, private, link-local, unique-local, CGNAT, multicast and metadata addresses are refused.
  - The connection uses the checked IP through undici's `connect.lookup`, so DNS rebinding cannot swap the address.
  - Redirects are followed manually (at most 5), and every hop is checked again.
  - Timeouts: 10 s to connect, 60 s total for MCP requests, 15 s for discovery and token requests.
- **Vendored files.** From Executor (https://github.com/UsefulSoftwareCo/executor at `ae95dcc`, MIT, © 2026 Rhys Sullivan), copied into `packages/plugboard/src/vendor/executor/` with the license notice and a header naming the source path, commit and changes:
  - `packages/utils/src/safe-dns.ts` (adapt imports);
  - the pure functions of `packages/utils/src/url-policy.ts` (drop Effect `Schema` and `Config`; keep `ipaddr.js`);
  - `packages/sdk/src/implementation/oauth-challenge.ts` (RFC 7235 `WWW-Authenticate` parser, verbatim);
  - `packages/mcp/src/implementation/suggestions.ts` (nearest tool name, verbatim; used by the gateway, §10.5).
  - `packages/utils/src/safe-fetch.ts` is read as the wiring recipe and rewritten, not copied.
- **Return paths.** `returnTo` must be a same-site relative path: it starts with `/`, not `//` or `/\`, and has no scheme or control characters.
- **Tests and the private network.** `dangerouslyAllowPrivateNetwork: true` turns off the address checks so tests can use local fixture servers; `plugboard()` throws if it is set while `NODE_ENV === "production"`.
- **Credentials** are only used in the host's server process. They never reach the model context, a sandbox, the browser or a log.

## 9. Runtime

### 9.1 `caps.runtime`

The core function that both entry points use. It has no TanStack dependency, so the gateway and future adapters (AI SDK, Mastra) need no architectural change.

```ts
interface Runtime {
  orgId: string;
  userId: string | null;
  connections: RuntimeConnection[];   // one per contributing connector, §8.5
  lookup(exposedName: string): { connection: RuntimeConnection; serverToolName: string } | undefined;
}

interface RuntimeConnection {
  connector: { id: string; slug: string; title: string };
  connectionId: string | null;
  state: "ready" | "auth_required";
  authRequired?: AuthRequiredDetails; // when state = "auth_required"
  transport?: {                       // when state = "ready"
    url: string;
    fetch: typeof fetch;              // checked fetch, adds API-key headers when auth_type = headers
    authProvider?: OAuthClientProvider; // runtime-mode provider (§8.3.4) when auth_type = oauth
  };
  cachedTools: ToolDef[];             // from §8.7
  tier(tool: ToolDef): Tier;          // resolveTier with this connector's policy
  exposedName(serverToolName: string): string; // §6.3
  noteTools(tools: ToolDef[]): Promise<void>;  // updates the tool cache after a live listing
}
```

`caps.connect(conn)` returns a connected MCP SDK `Client` for a ready connection (`connectUpstream`, §8.2). Clients are cached per process by connection id for 10 minutes after last use, closed on expiry, and dropped when the connection is updated, disconnected or deleted.

`caps.runtime` makes two store reads (the organization's connectors and the caller's connections), so it is cheap to call every turn.

### 9.2 Harness plugin

`plugboardPlugin(caps, options?)` from `plugboard/tanstack-ai`, built on `@tanstack/ai-harness` 0.9.0 and `@tanstack/ai-mcp` 1.5.0.

The harness creates plugins once per session, with no arguments, and one session can be advanced by different members (a Vita task thread). So the plugin resolves everything per turn, never per session:

- In `discoverTools(turn)`: `orgId = turn.run.tenantId` (no tenant → no tools), `userId = turn.run.user?.id`. Call `caps.runtime({ orgId, userId })`.
- For each **ready** connection, create (or reuse from a per-process cache keyed by connection id and policy) an `@tanstack/ai-mcp` client: `createMCPClient({ transport: { type: "http", url, fetch, authProvider }, toolName: (t) => conn.exposedName(t.name), toolFilter: (t) => conn.tier(t) !== "block", needsApproval: (t) => conn.tier(t) === "ask", name: appName })`. These options exist in ai-mcp 1.5.0, so Plugboard does not need a fork of TanStack AI.
- For each **auth_required** connection, build tools from `cachedTools` with the same naming, filter and approval rules, whose execution throws the harness `AuthRequiredError(slug, connectUrl)`.
- Wrap every tool's execution: map a core `auth_required` error to `AuthRequiredError(slug, connectUrl)` (the harness then publishes `harness.auth_required` and the host can pause the run until the user reconnects), and call `onToolCall` (§9.4).
- Skills: when `options.skills !== false`, give the turn `withSkills(...)` from `@tanstack/ai-skills` 1.0.8 with the skill source for `{ orgId, userId }` (§11.7).

A test must show two turns of one session by two users getting each user's own personal connection.

### 9.3 Approvals

Ask-tier tools use TanStack's `needsApproval`. Showing the approval and resuming the run is the host's job; the example app implements an approve/deny UI (§14).

### 9.4 `onToolCall`

Called after every tool call through the harness plugin or the gateway, with:

```ts
interface ToolCallEvent {
  orgId: string;
  userId: string | null;
  connectorId: string;
  connectionId: string | null;
  tool: string;                       // server tool name
  exposedName: string;
  via: "harness" | "gateway";
  input: unknown;                     // the arguments; the host decides what to store
  ok: boolean;
  error?: { code: string; message: string };
  durationMs: number;
}
```

A throwing hook is caught and logged; it never fails the tool call.

## 10. MCP gateway

### 10.1 Purpose

External clients such as Claude Code and Cursor get one URL with every connector the user can use in the host, without configuring and authorizing each server in each client. It is a thin entry over `caps.runtime`, served by the same handler. It is a by-product for the host's users, not a standalone gateway product (§3).

### 10.2 Endpoint and authentication

- `POST ${baseURL}${basePath}/mcp`: Streamable HTTP, stateless (no session id), using the MCP SDK v2 server (`@modelcontextprotocol/server`). A new server and transport are created per request. `GET` and `DELETE` answer 405.
- Authentication (v1): `Authorization: Bearer pbat_…`, a personal access token.
  - Format: `pbat_` + 32 random bytes in base64url. Shown once at creation.
  - Stored as SHA-256 hex in `pb_access_token.token_hash`; lookup by hash.
  - Missing, unknown or expired → 401 with `WWW-Authenticate: Bearer`.
  - `last_used_at` is updated at most once a minute per token.
  - The context is `{ orgId, userId }` from the token row. The role does not matter here: the gateway only uses connections.
- Members create, list and delete their own tokens (`/tokens` routes, §12.1).

### 10.3 Tools

- `tools/list`: `caps.runtime({ orgId, userId })`. For each ready connection, list live through `caps.connect` (10 s timeout; on failure use the cache and log), and call `noteTools`. For auth-required connections, use the cache. Names follow §6.3. Prefix each description with `[<connector title>] `.
- `tools/call`: `runtime.lookup(name)`. Forward to the upstream client and return its result unchanged.

### 10.4 Policy

- Block tools are not listed and calls to them fail as unknown tools.
- The gateway cannot pause for approval, so Ask tools are listed with `annotations.destructiveHint: true` and the client confirms (Claude Code and Cursor ask before tool calls by default). With `policy.gatewayAsk: "hide"`, Ask tools of that connector are not offered through the gateway.

### 10.5 Errors

- Unknown tool name: a tool error (`isError: true`) naming up to three closest exposed names (vendored `suggestions.ts`).
- `auth_required`: a tool error with text "Connect your <title> account to use this tool: <connectUrl>" (URL omitted when not configured).
- Upstream failure: a tool error with the redacted upstream message.
- Every call goes to `onToolCall` with `via: "gateway"`.

### 10.6 Deployment

Stateless, so it runs on serverless platforms too; in a long-running process, upstream clients are reused (§9.1).

### 10.7 Later: OAuth authorization server

claude.ai and ChatGPT custom connectors accept only OAuth. A later OAuth 2.1 authorization server will reuse the host's session (`getContext`) for sign-in and consent. With Better Auth, the host can use its OAuth provider plugin; otherwise evaluate an existing implementation such as `@cloudflare/workers-oauth-provider` (MIT). Both token kinds resolve to the same `{ orgId, userId }`, so nothing behind authentication changes. Gateway tokens therefore must be looked up through one function, `resolveGatewayContext(req)`, which later gains the OAuth branch.

## 11. Skills

### 11.1 Format and validation

[Agent Skills](https://agentskills.io/specification): a directory with `SKILL.md` (YAML frontmatter plus Markdown) and optional `references/`, `assets/`, `scripts/`. Frontmatter rules (the same as Vita's `@vita/skills`):

| Field | Rule |
|---|---|
| `name` | required, 1–64 characters, `^[a-zA-Z0-9-]+$` |
| `description` | required, 1–1024 characters |
| `license` | optional string |
| `compatibility` | optional string, at most 500 characters |
| `metadata` | optional map of string to string |
| `allowed-tools` | optional string |

Unknown fields fail validation. `name` and `description` are copied to `pb_skill`.

### 11.2 Scopes

- **Organization skills** are installed and managed by admins and available to every run in the organization. An admin can disable one (`enabled: false`).
- **Personal skills** are installed by a member and available only in that member's runs.
- A skill name is unique within its scope (`conflict` otherwise). When a personal skill and an organization skill share a name, the personal one wins in that member's runs.
- A member turning off an organization skill for themselves is later work (§18).

### 11.3 Sources

- **GitHub:** input `owner/repo` with optional `path` and `ref`, or a URL `https://github.com/<owner>/<repo>/tree/<ref>/<path>`.
  1. Resolve `ref` (default: the default branch) to a commit with one request: `GET https://api.github.com/repos/<owner>/<repo>/commits/<ref>` with `Accept: application/vnd.github.sha`, adding `config.github.token` when set.
  2. Download one tarball: `https://codeload.github.com/<owner>/<repo>/tar.gz/<commit>`. Do not call the contents API per file: anonymous calls are limited to 60 per hour per server.
  3. Stream-extract with the limits of §11.6, strip the top-level directory, keep only entries under `path`, and require `SKILL.md` at the root of `path`.
  4. Store `source = { type: "github", repo, path, ref, commit }`.
- **Search:** skills.sh is used for search only (`GET /skills/search?q=`); a result is installed through GitHub. The implementer must confirm skills.sh's public search endpoint and its response shape first; if there is none, drop search and say so in the PR.
- **Upload:** a zip (multipart field `file`), same limits; a single top-level directory is stripped.
- **Authored:** created and edited in the UI. `POST /skills` takes `{ scope, files: { path, content }[] }` with a `SKILL.md`.

Every install validates first and writes after, so a failed install leaves nothing behind. Installing a name that exists in the same scope fails with `conflict`; updating is a separate action.

### 11.4 Storage

Metadata lives in `pb_skill`. File contents go through a small interface so hosts can use their own storage:

```ts
interface SkillRef { id: string; orgId: string; ownerUserId: string | null; name: string }
interface SkillFiles {
  list(skill: SkillRef): Promise<{ path: string; size: number }[]>;
  read(skill: SkillRef, path: string): Promise<Uint8Array | null>;
  write(skill: SkillRef, path: string, content: Uint8Array): Promise<void>;
  delete(skill: SkillRef, path?: string): Promise<void>;   // no path = every file of the skill
}
```

The default implementation stores files in `pb_skill_file` through `store.skillFiles`; the example uses it. Vita will implement `SkillFiles` on its team drive (§17).

### 11.5 Updates

For a GitHub skill, `GET /skills/:id/update` resolves the stored `ref` to its current commit and answers `{ current, latest, updateAvailable }`. `POST /skills/:id/update` installs that commit in place: files are replaced, `revision` increments, `source.commit` changes. Editing files of a GitHub skill turns it into `source: { type: "authored" }`.

### 11.6 Limits and archive safety

- At most 5 MB per skill (sum of uncompressed sizes), 1 MB per file, 500 files. Exceeding any → `too_large`. Limits are enforced while extracting, not after.
- Paths: relative, `/` separators, at most 512 characters, no `..` segment, no leading `/`, no backslash, no NUL or control characters.
- Archive entries that are symlinks, hard links or devices are rejected, in both tar and zip.

### 11.7 Runtime

`skillSource(caps, { orgId, userId })` builds an `@tanstack/ai-skills` `SkillSource`: enabled organization skills plus the user's enabled personal skills, merged with `aggregate` and `dedupe` so a personal skill overrides an organization skill of the same name. File contents are read lazily through `SkillFiles` when the model loads a skill. The harness plugin builds it per turn (§9.2).

## 12. HTTP API

### 12.1 Routes

All paths are relative to `basePath` (default `/api/plugboard`). Bodies are JSON unless noted. "Auth" is `context` (needs `getContext`), `public` or `token` (gateway token). Responses use the row types of §6.1 without secrets: a connection is returned as `{ id, scope, status, authType, accountLabel, expiresAt }`, never with `secrets`; a connector's `client` is returned as `{ issuer, clientId }` only.

| Method | Path | Auth | Action | Body → response |
|---|---|---|---|---|
| GET | `/catalog` | context | `catalog.read` | `?q` → `{ items: CatalogEntry[] }` (curated + host, minus disabled) |
| GET | `/registry/search` | context | `catalog.read` | `?q&cursor` → `{ items: RegistryResult[], nextCursor }` (§8.1.2) |
| GET | `/connectors` | context | `connector.read` | → `{ items: ConnectorView[] }`, each with `shared` and `personal` (the caller's) connection or null |
| POST | `/connectors` | context | `connector.manage` | `{ catalogId }` \| `{ registry: RegistryResult }` \| `{ url, title, slug?, headers?, sharing? }` → `ConnectorView` |
| GET | `/connectors/:id` | context | `connector.read` | → `ConnectorView` |
| PATCH | `/connectors/:id` | context | `connector.manage` | `{ title?, slug?, description?, enabled?, sharing?, headers? }` → `ConnectorView` |
| DELETE | `/connectors/:id` | context | `connector.manage` | deletes its connections → 204 |
| PUT | `/connectors/:id/client` | context | `connector.manage` | `{ issuer, clientId, clientSecret? }` → 204; `DELETE` removes it |
| PUT | `/connectors/:id/policy` | context | `connector.manage` | `Policy` → `Policy` |
| GET | `/connectors/:id/tools` | context | `connector.read` | `?refresh=1` → `{ tools: (ToolDef & { tier: Tier })[], fetchedAt }` (§8.7) |
| POST | `/connectors/:id/connect` | context | `connection.*.manage` | `{ scope, returnTo?, headerValues? }` → `{ status: "connected" }` \| `{ status: "redirect", url }` (§8.3.1) |
| PATCH | `/connectors/:id/connection` | context | `connection.*.manage` | `{ scope, accountLabel }` → connection |
| DELETE | `/connectors/:id/connection` | context | `connection.*.manage` | `?scope` → 204 (deletes the row and its secrets; no upstream revocation) |
| GET | `/oauth/callback` | public | – | `?code&state` → 303 to `returnTo` (§8.3.1) |
| GET | `/oauth/client.json` | public | – | CIMD document (§8.3.2) |
| GET | `/skills` | context | `skill.read` | → `{ items: SkillView[] }` (org skills + caller's personal skills) |
| GET | `/skills/search` | context | `skill.read` | `?q` → `{ items: { name, description, repo, path, installs? }[] }` (§11.3) |
| POST | `/skills` | context | `skill.*.manage` | `{ scope, files: { path, content }[] }` → `SkillView` (authored) |
| POST | `/skills/install` | context | `skill.*.manage` | `{ scope, repo, path?, ref? }` or `{ scope, url }` → `SkillView` |
| POST | `/skills/upload` | context | `skill.*.manage` | multipart `scope`, `file` (zip) → `SkillView` |
| GET | `/skills/:id` | context | `skill.read` | → `SkillView & { files: { path, size }[] }` |
| GET | `/skills/:id/files/*path` | context | `skill.read` | → file bytes with a content type from the extension |
| PUT | `/skills/:id/files/*path` | context | `skill.*.manage` | raw bytes → 204; rewriting `SKILL.md` re-validates and updates name and description |
| DELETE | `/skills/:id/files/*path` | context | `skill.*.manage` | → 204; `SKILL.md` cannot be deleted |
| PATCH | `/skills/:id` | context | `skill.*.manage` | `{ enabled }` → `SkillView` |
| DELETE | `/skills/:id` | context | `skill.*.manage` | → 204 |
| GET | `/skills/:id/update` | context | `skill.read` | → `{ current, latest, updateAvailable }` (§11.5) |
| POST | `/skills/:id/update` | context | `skill.*.manage` | → `SkillView` |
| GET | `/tokens` | context | `token.manage` | → `{ items: { id, name, tokenPrefix, expiresAt, lastUsedAt, createdAt }[] }` |
| POST | `/tokens` | context | `token.manage` | `{ name, expiresInDays? }` → `{ token, ...item }` (token shown once) |
| DELETE | `/tokens/:id` | context | `token.manage` | → 204 |
| POST | `/mcp` | token | – | MCP Streamable HTTP (§10); `GET` and `DELETE` → 405 |

`skill.*.manage` and `connection.*.manage` mean the org or personal action, chosen by the scope of the target. State-changing routes with `context` auth require `Content-Type: application/json` or `multipart/form-data` and reject cross-site requests whose `Origin` differs from `baseURL` (CSRF), except `/mcp`.

### 12.2 Server API

`caps.api` offers the same operations as functions for host server code, with an explicit context: `caps.api.connectors.list(ctx)`, `caps.api.connectors.create(ctx, input)`, `caps.api.skills.install(ctx, input)`, `caps.api.tokens.create(ctx, input)`, and so on, one per route above (except OAuth, CIMD and the gateway), plus `caps.api.purge(target)` (§5.4), which takes no context. Route handlers are thin wrappers over these functions, so each module implements an operation once.

## 13. Client: hooks and UI registry

### 13.1 Hooks (`plugboard/react`)

- `PlugboardProvider({ basePath? })` and a small fetch client with typed errors (`PlugboardClientError` with `code` and `details`).
- No data-fetching dependency: a small cache built on `useSyncExternalStore`, keyed by route, with invalidation after mutations.
- Connector hooks: `useCatalog(q)`, `useRegistrySearch(q)`, `useConnectors()`, `useConnector(id)`, `useConnectorTools(id)`, `useConnectorMutations()` (create, update, delete, set client, set policy), `useConnect()` (calls connect; on `redirect`, navigates the window; on return, reads and clears the `plugboard` query parameters and reports the result).
- Skill hooks: `useSkills()`, `useSkill(id)`, `useSkillSearch(q)`, `useSkillMutations()`.
- Token hooks: `useAccessTokens()` with create and delete.

### 13.2 UI registry

Components ship as a shadcn registry (`registry/registry.json`, built with `shadcn build` into `registry/public/r/*.json`), installed with `npx shadcn add <url>`, so they become host code and follow the host's styles. Items:

- `plugboard-connector-catalog`: curated list, registry search with an "Unverified" badge, custom URL form.
- `plugboard-connector-detail`: status of the shared and personal connections, connect and disconnect, API-key form from `headers_required`, client ID form from `client_registration_required`, tool list with a three-tier policy control per tool and a connector default, the gateway Ask setting.
- `plugboard-connect-button`.
- `plugboard-skill-list`, `plugboard-skill-install` (GitHub and search), `plugboard-skill-upload`, `plugboard-skill-editor` (file tree and text editor), update check.
- `plugboard-access-tokens`: list, create (shows the token once with copy buttons for the Claude Code command and a Cursor `mcp.json` snippet), delete.

Components receive data only through the hooks and never call `fetch` themselves.

## 14. Example app

`examples/nextjs`: Next.js App Router, Better Auth (email and password, organization plugin), Drizzle on PGlite (in-process Postgres, data in `.data/`), TanStack AI. `pnpm dev` runs it with no other services.

Pages, each added by the issue that owns the feature:

| Path | Content |
|---|---|
| `/sign-in`, `/sign-up` | Better Auth |
| `/orgs` | create and switch organizations; members and roles |
| `/connectors`, `/connectors/[id]` | registry components |
| `/skills`, `/skills/[id]` | registry components |
| `/settings/tokens` | access tokens and how to connect Claude Code and Cursor |
| `/chat` | TanStack AI chat with the harness plugin; approve/deny UI for Ask tools; a "connect your account" prompt with a link on `harness.auth_required` |

- Model: from environment variables. With `PLUGBOARD_FAKE_MODEL=1`, a scripted adapter is used instead: a user message `/call <exposed tool name> <json args>` makes the model call that tool, and `/skill <name>` makes it load that skill. CI uses it, so no model key is needed.
- `connectUrl` points to `/connectors/[id]`.
- Local http means no CIMD; DCR or a pre-registered client is used. The README says so.

## 15. Testing

### 15.1 Unit and integration tests

Vitest. The core is tested against the in-memory store; the Drizzle store against PGlite and a MySQL service container in CI. Every issue lists its own acceptance tests.

### 15.2 Fixtures

A private workspace package, `@plugboard/fixtures`, provides local servers for tests and E2E:

- `startMcpServer({ auth: "none" | "headers" | "oauth", tools?, headerName?, expectedHeader? })`: MCP SDK v2 server over Streamable HTTP with tools that have and lack `readOnlyHint`, a tool whose name has characters outside `[A-Za-z0-9_-]`, and a tool that echoes its input.
- `startAuthServer({ cimd?: boolean, dcr?: boolean, preregistered?: { clientId, clientSecret }[], rotateRefreshTokens?: boolean, accessTokenTtl? })`: protected-resource and authorization-server metadata, PKCE, an authorization endpoint that approves at once (or via a test hook), token endpoint, single-use rotating refresh tokens with `invalid_grant` on reuse, CIMD document fetching and validation, DCR.
- Helpers to start a fixture MCP server protected by the fixture authorization server.

Tests run with `dangerouslyAllowPrivateNetwork: true`.

### 15.3 End-to-end

Playwright against the example app with `PLUGBOARD_FAKE_MODEL=1` and fixture servers: sign up, create an organization, add a connector, connect (OAuth, API key, none), set a tool to Block and see it disappear from chat, call an Ask tool and approve it, install a skill and load it, create a token and call a tool through the gateway with an MCP SDK client.

### 15.4 Owner checks

Some checks need real accounts and cannot run in CI. They are tracked in an issue labelled `needs-owner` and described in `docs/manual-verification.md`:

- Connect Notion and Linear with real accounts in the example and call a tool from chat with a real model.
- Two-process concurrent refresh against a real vendor with rotating refresh tokens (optional; the fixture covers the logic).
- Connect Claude Code (`claude mcp add --transport http plugboard <url> --header "Authorization: Bearer <token>"`) and Cursor to the example's gateway.
- A real sign-in for a sample of curated catalog entries.

## 16. Repository and tooling

- pnpm workspace (pnpm from corepack), Node 22+, TypeScript (ESM, strict), Vitest, Biome for lint and format, tsdown for the package build.
- Layout:

```
packages/plugboard/        the npm package (src/core, src/drizzle, src/react, src/tanstack-ai, src/vendor)
packages/fixtures/         @plugboard/fixtures, private (§15.2)
registry/                  shadcn registry items and build output
examples/nextjs/           the example app
docs/                      design.md, manual-verification.md
```

- Pinned runtime dependencies: `@modelcontextprotocol/client` and `@modelcontextprotocol/server` 2.6.0; peers `@tanstack/ai-mcp` ^1.5.0, `@tanstack/ai-skills` ^1.0.8, `@tanstack/ai-harness` ^0.9.0, `drizzle-orm`, `react` ^19.
- CI on every PR: typecheck, lint, unit tests, Drizzle tests on Postgres (PGlite) and MySQL, registry build, example build, Playwright E2E.
- Package name `plugboard` (unscoped) on npm. Git history: atomic commits, no squash merges (AGENTS.md).

## 17. Hosted edition: Vita

Vita embeds Plugboard after its workspace v1 core ships, behind its per-organization flag. Connectors and skills are not in Vita's workspace v1 build plan, and integrating earlier would compete with v1 for people. Steps, done in the Vita repository:

1. Add the Drizzle MySQL tables to `@vita/database` through its migrations; call `caps.api.purge` when an organization or member is deleted.
2. Mount the handler. `getContext`: the user from the Auth.js session; the current organization by Vita's existing rule (cookie, else the first membership); role Admin → `admin`, Developer, Billing and Viewer → `member`.
3. Add `plugboardPlugin` to the engine's harness; a run's `tenantId` is the organization id.
4. Copy the registry components into settings, hidden behind the organization flag.
5. Configure `connectionModes: { personal: false }`.
6. Skills: when Vita builds team skills, implement `SkillFiles` on the team drive (team skills are `SKILL.md` files under `/Skills/` on the drive). Members' existing skill volumes stay frozen (Vita decision M4); nothing is migrated.

## 18. Later

- Gateway: OAuth 2.1 authorization server (§10.7); a discovery-tool surface (search, describe, call) when a user has many tools; skills over the gateway (MCP resources or a `load_skill` tool).
- Catalog: scheduled bulk checks and weekly updates; tool schema pinning and drift detection; audit storage and UI; usage statistics.
- Adapters for AI SDK and Mastra; SQLite and other ORMs; a CLI that generates tables; a key-rotation script.
- Skills that carry scripts calling connector tools in code mode, saved as reusable tools; a member turning off an organization skill for themselves.

## 19. Risks

- TanStack AI may build this layer itself. Plugboard complements it and contributes general OAuth fixes upstream.
- Vendor OAuth quirks are the main work. The official SDK plus fixture tests and owner checks against real vendors reduce it.
- The MCP spec still changes. Plugboard depends only on the SDK's public API.
- The curated catalog needs maintenance; the check script makes it cheap.
- For "one MCP URL for a team", standalone gateways (Coral, Metorial) are stronger. Plugboard's gateway stays a by-product entry.
- Credentials live in the host's database; key management is the host's responsibility. The docs say so plainly.

## 20. Decisions

| # | Decision | Date |
|---|---|---|
| D1 | Name Plugboard, repository `ai-vita/plugboard`, MIT, npm package `plugboard` | 2026-12-23 |
| D2 | v1 supports API-key-header remote MCP servers | 2026-12-23 |
| D3 | General OAuth improvements to `@tanstack/ai-mcp` (CIMD, `state` check, issuer-bound pre-registered clients, race-safe invalidation) are contributed upstream. Plugboard does not depend on a fork: it supplies its own `authProvider`, `fetch`, `toolName`, `toolFilter` and `needsApproval`, which ai-mcp 1.5.0 accepts | 2026-12-23 |
| D4 | Milestones 1–4 are built in parallel now; Vita integrates after its workspace v1 core ships | 2026-12-23 |
| D5 | The hosted edition is Vita; a developer cloud service is not planned | 2026-12-23 |
| D6 | Shared and personal connections both exist; Vita enables shared only. Skill file storage is pluggable | 2026-12-23 |
| D7 | The gateway is in v1 with personal access tokens; its OAuth authorization server comes later | 2026-12-23 |
| D8 | Remote Streamable HTTP MCP only; no stdio, OpenAPI or prebuilt actions | 2026-12-23 |
| D9 | The design lives in this repository as the single source of truth | 2026-12-23 |
| D10 | Tool cache on the connector, so tools of unconnected personal connections can be listed (§8.7) | 2026-12-23 |
| D11 | `onToolCall` receives tool arguments; the host decides what to store (§9.4) | 2026-12-23 |
| D12 | Hooks have no data-fetching dependency (§13.1) | 2026-12-23 |

## 21. References and licensing

### 21.1 References

- Hail research branch: `explorations/capability-plane/connectors.md`, `connector-reuse.md` (2026-11-30).
- Vita: `packages/skills`, `packages/integrations/src/encryption.ts`, `docs/workspace/migration.md` (decision M4).
- MCP spec 2026-07-28, client registration: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration
- MCP registry, remote servers: https://modelcontextprotocol.io/registry/remote-servers
- Agent Skills specification: https://agentskills.io/specification
- TanStack AI: `@tanstack/ai-mcp` 1.5.0, `@tanstack/ai-skills` 1.0.8, `@tanstack/ai-harness` 0.9.0. MCP TypeScript SDK `@modelcontextprotocol/client` 2.6.0.
- Mastra MCP auth: https://mastra.ai/docs/guides/mcp-authentication-authorization
- mcp-use auth: https://docs.mcp-use.com/typescript/client/authentication
- Metorial: https://github.com/metorial/metorial
- Open Connector: https://github.com/oomol-lab/open-connector
- Coral: https://github.com/withcoral/coral
- Executor: https://github.com/UsefulSoftwareCo/executor
- LibreChat: https://github.com/danny-avila/LibreChat

### 21.2 Licensing rules for contributors

- **Kortix CompanyOS** (Elastic License 2.0): read for design only; never copy code or data.
- **Open Connector** (modified Apache 2.0 since v1.9.5): read for design only. Code may be taken only from v1.9.4 or earlier (plain Apache 2.0), with its notice.
- **Coral**: the core is Apache 2.0; never copy from its `ee/` directory (commercial).
- **Executor** (MIT): the files listed in §8.9 may be vendored with the MIT notice; nothing else is copied.
- **LibreChat** (MIT): may be read and adapted with notice.
- Vendored or adapted code is listed in `THIRD_PARTY_NOTICES.md`.
