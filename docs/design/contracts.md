# Shared contracts

These types, interfaces and rules are shared by every module. They are implemented once, in the contracts issue, before parallel work starts. Changing one needs a change to this section in the same PR.

## 1. Domain types

```ts
type Tier = "allow" | "ask" | "block";
type Sharing = "shared" | "personal" | "both";
type ConnectionScope = "shared" | "personal";
type ConnectionStatus = "pending" | "active" | "needs_reauth";
type AuthType = "none" | "headers" | "oauth";

interface Policy {
  default?: Tier;                     // connector-wide default; absent = use the hint rule (connections.md §3)
  tools?: Record<string, Tier>;       // keyed by the server's own tool name; non-empty, no NUL, not __proto__ (connections.md §3)
  gatewayAsk?: "list" | "hide";       // default "list" (gateway.md §4)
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
  id: string;                         // matches the slug rule (§3), unique; becomes the default connector slug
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

Row types `Connector`, `Connection`, `Skill`, `SkillFileEntry` and `AccessToken` mirror the tables in [data-model.md](data-model.md) with camelCase fields and `Date` timestamps. Encrypted columns (`Connector.client`, `Connection.secrets`) hold the envelope as `Encrypted<T>`, a string with a required brand naming its plaintext type, so a plain string is not assignable. A `Store` keeps it as opaque text; only the core encrypts and decrypts it, because the AAD names the row ([auth.md](auth.md) §3.1), and `encryptJson`/`decryptJson` in `src/core/encrypted.ts` do it for the plaintext types below:

```ts
interface ConnectionSecrets {
  tokens?: StoredOAuthTokens;         // exactly what the MCP SDK passes to saveTokens (issuer-stamped)
  client?: {                          // the OAuth client used at connect; runtime refreshes with exactly this one (auth.md §1.2)
    kind: "preregistered" | "cimd" | "dcr";
    issuer: string;
    client_id: string;
    client_secret?: string;           // DCR or pre-registered confidential client
    token_endpoint_auth_method?: string; // what a DCR registration returned, so refresh authenticates the same way
  };
  headers?: Record<string, string>;   // rendered header values (auth.md §2)
}
interface ConnectorClient { issuer: string; clientId: string; clientSecret?: string } // admin-entered pre-registered client

declare const encrypted: unique symbol;
type Encrypted<T> = string & { readonly [encrypted]: T };

type NewSkill = Omit<Skill, "id" | "createdAt" | "updatedAt">;   // likewise NewAccessToken
// Secrets are null at create: their AAD names the row id, which the store generates, so the core encrypts them in an update.
type NewConnector = Omit<Connector, "id" | "createdAt" | "updatedAt" | "client"> & { client: null };
type NewConnection = Omit<Connection, "id" | "createdAt" | "updatedAt" | "version" | "credentialsVersion" | "secrets"> & { secrets: null }; // both counters start at 0
// Patches cannot change ids, scoping, creators or the store's own counters:
type ConnectorPatch = Partial<Omit<Connector, "id" | "orgId" | "createdBy" | "createdAt" | "updatedAt">>;
type ConnectionPatch = Partial<Omit<Connection, "id" | "orgId" | "connectorId" | "ownerUserId" | "version" | "createdBy" | "createdAt" | "updatedAt">>;
type SkillPatch = Partial<Omit<Skill, "id" | "orgId" | "ownerUserId" | "createdBy" | "createdAt" | "updatedAt">>;
type ResourceRef =
  | { type: "connector"; id: string }
  | { type: "connection"; connectorId: string; scope: ConnectionScope; ownerUserId: string | null }
  | { type: "skill"; id: string; ownerUserId: string | null }
  | { type: "token"; id: string; userId: string };
type McpClient = import("@modelcontextprotocol/client").Client;
```

### 1.1 API views

What the HTTP API and `caps.api` return. Secrets are never part of a view.

```ts
interface ConnectionView {
  id: string;
  scope: ConnectionScope;
  status: ConnectionStatus;
  authType: AuthType | null;
  accountLabel: string | null;
  expiresAt: string | null;           // ISO 8601
  updatedAt: string;
}
interface ConnectorView {
  id: string; slug: string; title: string; description: string | null; iconUrl: string | null;
  source: "curated" | "registry" | "custom"; catalogId: string | null; url: string;
  sharing: Sharing; enabled: boolean;
  headers: HeaderDecl[] | null;       // declarations only, never values
  policy: Policy;                     // members may read it
  client: { issuer: string; clientId: string } | null;  // admins only; null for members
  shared: ConnectionView | null;      // the organization's shared connection
  personal: ConnectionView | null;    // the caller's personal connection
  toolsFetchedAt: string | null;
}
interface RegistryResult {
  name: string; title: string | null; description: string | null; url: string;
  headers: HeaderDecl[] | null; repositoryUrl: string | null; verified: false;
}
interface SkillView {
  id: string; scope: "org" | "personal"; name: string; description: string;
  source: Skill["source"]; revision: number; sizeBytes: number; enabled: boolean; updatedAt: string;
}
interface TokenView { id: string; name: string; tokenPrefix: string; expiresAt: string | null; lastUsedAt: string | null; createdAt: string }
```

## 2. Errors

All errors are `PlugboardError` instances with a stable `code`. The HTTP handler serializes them as `{ "error": { "code": "...", "message": "...", "details": {...} } }` with the status below.

| Code | Status | When | Details |
|---|---|---|---|
| `unauthorized` | 401 | no context, or bad gateway token | – |
| `forbidden` | 403 | action not allowed | `{ action }` |
| `not_found` | 404 | resource missing or not visible to the caller | – |
| `method_not_allowed` | 405 | the path exists but not for this method; the response has an `Allow` header | `{ allow }` |
| `validation` | 400 | invalid input (zod issues) | `{ issues }` |
| `conflict` | 409 | unique key taken (connector slug, skill name), or a concurrent update lost | `{ field? }` |
| `blocked_url` | 400 | SSRF policy rejected a URL ([security.md](security.md) §1) | `{ url }` (secrets redacted) |
| `headers_required` | 400 | the server needs API-key headers and none or not all were given | `{ headers: HeaderDecl[] }` |
| `invalid_credentials` | 400 | the server rejected the given headers | – |
| `client_registration_required` | 409 | no OAuth client identity is possible, or the authorization server refused to register one ([auth.md](auth.md) §1.2) | `{ issuer }` |
| `auth_required` | 401 | a runtime call needs a connection the user has not made, or one that needs re-authorization | `AuthRequiredDetails` |
| `upstream_error` | 502 | the MCP server or its authorization server failed | `{ status?, message }` |
| `too_large` | 413 | request body, skill or file size limit ([skills.md](skills.md) §6) | `{ limit }` |

Any other exception (a bug, or a stub that is not implemented yet) propagates out of `caps.handler`, so the host framework logs it and answers 500.

The OAuth callback never answers with JSON: it redirects with `plugboard=error&code=<code>` ([auth.md](auth.md) §1.1). Its codes are `state_mismatch`, `context_mismatch`, `issuer_mismatch`, `forbidden`, `not_found` (the connector was deleted during the flow), `access_denied` (or any other `error` value the authorization server sends), and `upstream_error`; the type `OAuthCallbackErrorCode` names them.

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

`isAuthRequired(e)` tells adapters whether an error is `auth_required`. The core never throws TanStack's `AuthRequiredError`; the harness plugin maps it ([runtime.md](runtime.md) §2).

## 3. Tool names

The name a model or gateway client sees is `exposedName(slug, serverToolName)`:

1. Replace every character of the server tool name outside `[A-Za-z0-9_-]` with `_`.
2. Join as `${slug}_${sanitized}`.
3. If the result is longer than 64 characters, keep the first 57 characters and append `_` plus the first 6 hex characters of the SHA-256 of the unsanitized `${slug}/${serverToolName}`.
4. Names are computed once per runtime over all tools it offers ([runtime.md](runtime.md) §1). If two tools end with the same name, apply step 3's hash suffix to both.

The runtime keeps a lookup table from exposed name to `{ connectorId, serverToolName }`. Code must never recover a tool by splitting an exposed name on `_`.

Connector slugs match `^[a-z][a-z0-9-]{0,23}$` and are unique per organization. The default is the catalog id, or the title lowercased with runs of other characters replaced by one `-`, trimmed of `-`, prefixed with `c` if it does not start with a letter, cut to 24 characters and trimmed of a trailing `-` again (`connector` if empty). On a clash, cut it so that `-2`, `-3`, … still fits in 24 characters (dropping a trailing `-` of the cut part) and append the suffix.

`exposedName`, `exposedNames` (step 4 over a whole tool set), `defaultSlug` and `uniqueSlug` are in `src/core/tool-names.ts`. After step 4, two names can still be equal only when two tools' 6-hex hash prefixes clash (with valid slugs, only within one connector); the runtime keeps the first and leaves the others out with a logged warning ([runtime.md](runtime.md) §1).

## 4. Store interface

The core talks to storage only through `Store`. `plugboard/drizzle` implements it; the contracts issue also ships an in-memory implementation for unit tests and `runStoreContractTests(makeStore)`, a reusable test suite that every implementation must pass. All methods are scoped by `orgId` where the table has one, so a bug cannot read another organization's rows.

```ts
interface Store {
  connectors: {
    list(orgId: string): Promise<Connector[]>;
    get(orgId: string, id: string): Promise<Connector | null>;
    create(row: NewConnector): Promise<Connector>;                 // conflict on (orgId, slug)
    update(orgId: string, id: string, patch: ConnectorPatch): Promise<Connector>;
    delete(orgId: string, id: string): Promise<void>;              // also deletes its connections
  };
  connections: {
    listByConnector(orgId: string, connectorId: string): Promise<Connection[]>;
    listForUser(orgId: string, userId: string | null): Promise<Connection[]>; // shared + this user's personal
    get(orgId: string, id: string): Promise<Connection | null>;
    find(orgId: string, connectorId: string, ownerUserId: string | null): Promise<Connection | null>;
    upsertPending(row: NewConnection): Promise<Connection>;        // keeps an existing row's status and secrets
    update(orgId: string, id: string, patch: ConnectionPatch, expectedVersion?: number): Promise<Connection | null>; // null = version mismatch; success increments version; atomic in every implementation
    delete(orgId: string, id: string): Promise<void>;
  };
  skills: {
    list(orgId: string, userId: string | null): Promise<Skill[]>;  // org skills + this user's personal skills
    get(orgId: string, id: string): Promise<Skill | null>;
    create(row: NewSkill): Promise<Skill>;                         // conflict on (orgId, ownerKey, name)
    update(orgId: string, id: string, patch: SkillPatch, expectedRevision?: number): Promise<Skill>; // conflict without a field = revision mismatch; atomic in every implementation
    delete(orgId: string, id: string): Promise<void>;
  };
  skillFiles: {                                                    // backs the default SkillFiles (skills.md §4)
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
  purge(target: { orgId?: string; userId?: string }): Promise<{ skills: SkillRef[] }>; // refs of deleted skills, so SkillFiles can be purged (integration.md §7)
  transaction<T>(fn: (store: Store) => Promise<T>): Promise<T>;
}
```

The patch parameters are the `*Patch` types of §1. Behaviour every implementation shares, checked by `runStoreContractTests` (`src/core/testing/store-contract.ts`, which needs `makeStore` to return an empty store):

- A patch changes only the keys its type allows; any other key, even in a cast object, is ignored. `null` clears a nullable column.
- List order is not part of the contract.
- `create` with a taken unique key throws `conflict` with `field` `"slug"`, `"name"` or `"tokenHash"`; `update` to a taken slug or name likewise.
- `update` of a row that is missing in the organization throws `not_found`. `connections.update` with a stale `expectedVersion` returns `null` and changes nothing; it never sets `credentialsVersion` itself: the caller sets `credentialsVersion: row.credentialsVersion + 1` in a compare-and-swap update when credentials change.
- `skills.update` with a stale `expectedRevision` throws `conflict` without a `field`, which tells it from a taken name, and changes nothing. The store never sets `revision` itself; every `update` sets `updatedAt` ([skills.md](skills.md) §4 depends on both).
- `delete` of a missing row, or one in another organization, does nothing.
- `upsertPending` returns an existing row for (connectorId, owner) unchanged, and throws `not_found` unless the connector is in the row's organization.
- `skills.delete` and `purge` delete rows only; skill files are deleted through `SkillFiles.delete(ref)` afterwards ([integration.md](integration.md) §7).
- `purge` throws `validation` without an `orgId` or `userId`, or with an empty one (`owner_key` maps `""` to shared rows).
- `transaction` rolls back every write of a function that throws. Inside it, code uses the store `fn` receives; a nested `transaction` on that store rolls back only its own writes, like a savepoint.

`src/core/memory-store.ts` is the in-memory implementation for unit tests. Calls on its outer store wait while a transaction runs.

## 5. Modules and routes

The handler composes route modules so that parallel work never edits one router file. Each feature module exports:

```ts
interface Module {
  routes: Route[];                    // only routes that need more than the generated wrapper (below)
  api?(deps: ModuleDeps): { [N in Exclude<keyof Api, "purge">]?: Partial<Api[N]> }; // called once by plugboard(); merged into caps.api by namespace; a duplicate key throws
}
interface Route {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;                       // relative to basePath, with :params and a trailing *wildcard
  auth: "context" | "public" | "token";  // token = gateway personal access token (gateway.md §2)
  handle(input: { req: Request; params: Record<string, string>; ctx: Context | null; deps: ModuleDeps; input: unknown }): Promise<Response>;
}
```

`plugboard()` checks the modules when it starts and throws when a module defines a route that is not in the route table, or not its module's, or with another `auth`, or an api function that http-api.md §2 does not give to that module. `caps.api` always has every function: one that no module provides yet throws "not implemented".

`ModuleDeps` gives a module the resolved config (with `skillFiles` always resolved), store, crypto, checked fetch, catalog, runtime and the `authorize` helper. Crypto, checked fetch and runtime are built on first use, so a module pays only for what it uses. The catalog is loaded when `plugboard()` starts, so an invalid `config.catalog` fails there, and is a frozen `readonly CatalogEntry[]` ([catalog.md](catalog.md) §1.3). Routes with `auth: "token"` receive `ctx: null` and call `resolveGatewayContext(req)` ([gateway.md](gateway.md) §2). The full route list is in [http-api.md](http-api.md) §1; the contracts issue writes it as a typed table (method, path, auth, action, `caps.api` name, owning module, request and response zod schemas) in `src/core/routes.ts`, with the schemas in `src/core/schemas.ts`, that modules implement. A test reads http-api.md and fails when the table and the design differ, and typecheck fails when the table's `api` names and `Api` differ.

Responsibilities, so they are done once: the handler (#2, `src/core/handler.ts`) matches the route, checks CSRF, content type and body size ([security.md](security.md) §3), resolves the context, and parses params, query and body with the table's schemas into the `caps.api` input (a failure is `validation`, with each issue's path starting `params`, `query` or `body`). The input is the query's fields, then the body's, then the path params, so a body can never override a path parameter; a route's `bodyKey` puts the whole body under one key instead (`setPolicy`'s `policy`), and a `bytes` body is always `content`. For a table route with a `caps.api` name and no module route, the handler calls that function with the context and input and serializes the result by the table's `response`: `json` is parsed with its schema first, so a key a view does not declare is never sent; `empty` is 204; `bytes` is a file served as [security.md](security.md) §3 says, and `null` is `not_found`. A module defines a `Route` only to replace that wrapper (it receives the same parsed `input`) or for a route without a `caps.api` function (the OAuth callback, the CIMD document, the gateway); for those the handler parses only what the table declares and leaves the body unread. Such a route that reads a body itself (the gateway's JSON-RPC) reads it with `readBody(req, BODY_LIMITS.json)` from `src/core/handler.ts`, so the caps of [security.md](security.md) §3 hold there too. The `caps.api` function authorizes with `deps.authorize`, because host server code calls it without the handler; it resolves `connection.*.manage` and `skill.*.manage` from the scope of the input or of the loaded target. `Api` (`src/core/api.ts`) types `caps.api`; `ModuleDeps`, `Route` and `Module` are in `src/core/module.ts`; `PlugboardConfig`, `ResolvedConfig` and `Caps` in `src/core/config.ts`.

To keep parallel issues out of each other's files, the contracts issue creates every file that several issues would otherwise create or edit, with final signatures and bodies that throw "not implemented" unless noted. Each stub has a placeholder test next to it (`<name>.stub.test.ts`) that its owner deletes. The core wires all of them into `ModuleDeps` and `caps`; later issues replace only the bodies of the files they own.

| File | Exports | Owner |
|---|---|---|
| `src/core/modules/<name>.ts` for `catalog`, `registry`, `connectors`, `connections`, `oauth`, `policy`, `skills`, `skill-sources`, `tokens`, `gateway` | `{ routes: [] }` | the feature's issue |
| `src/core/crypto.ts` | `createCrypto(secrets: string[]): Cipher`, where `Cipher` is `{ encrypt(plaintext, aad), decrypt(envelope, aad) }` | encryption issue |
| `src/core/checked-fetch.ts` | `createCheckedFetch({ allowPrivateNetwork }): (input, init & { purpose: "mcp" \| "discovery" \| "metadata" \| "download" }) => Promise<Response>`, `assertAllowedUrl(url, { allowPrivateNetwork }): URL`, `validateReturnTo(path)`, `redact(url)` | checked-fetch issue |
| `src/core/catalog.ts` | `loadCatalog(config): readonly CatalogEntry[]` | catalog issue |
| `src/core/tool-cache.ts` | `updateToolCache(store, orgId, connectorId, tools)` | OAuth connect issue |
| `src/core/upstream.ts` (created by the OAuth connect issue, not a stub) | `connectUpstream(deps, connector, credentials?, options?)`: a connected MCP SDK `Client` over the checked fetch, the only place that builds one ([catalog.md](catalog.md) §2); `credentials` is `{ headers?, authProvider? }`, headers go only to the connector URL's origin. Also `isUnauthorized(error)`, `toUpstreamError(error)` (also for errors of a connected client, [runtime.md](runtime.md) §1) and `listToolDefs(client)` | OAuth connect issue |
| `src/core/oauth/runtime-provider.ts` (created by the runtime OAuth issue, not a stub) | `createRuntimeOAuth({ config, store, crypto })`: the per-process state (discovery cache, refresh gate); `provider(connector, connection)` returns the MCP SDK `AuthProvider` a transport uses (with `wrapFetch(fetch)` for the transport's fetch), and `refreshProvider(connector, connection)` the runtime-mode `OAuthClientProvider` for one refresh ([auth.md](auth.md) §1.4, §3.3); `createRuntime` makes one per `plugboard()` instance | runtime OAuth issue |
| `src/core/runtime.ts` | `createRuntime(deps: Omit<ModuleDeps, "runtime">)` returning `caps.runtime` and `caps.connect` | runtime issue |
| `src/core/client-cache.ts` (created by the runtime issue, not a stub) | `ClientCache`: the per-process cache of connected clients behind `caps.connect` ([runtime.md](runtime.md) §1), and of the harness plugin's own clients (§2) | runtime issue |
| `src/core/tool-call.ts` (created by the harness plugin issue, not a stub) | `reportToolCall(config, event)`, `toolCallFailure(error)` and `toolErrorText(thrown, failure)`: calling `onToolCall`, naming a failed call's error and wording it for the model, for the harness plugin and the gateway ([runtime.md](runtime.md) §4) | harness plugin issue (#10) |
| `src/core/connection-access.ts` (created by the connections issue, not a stub) | `manageAction(scope)`, `connectionRef(connectorId, scope, ownerUserId)`: the action and resource that managing a connection is authorized with | connections issue (#32) |
| `src/core/live-tools.ts` (created by the connections issue, not a stub) | `listThroughCaller(deps, ctx, connector)`: a connector's tools as its server lists them now, through the caller's resolved connection ([connections.md](connections.md) §2); `listInTime(deps, conn, timeoutMs)`: the bounded live listing of a ready connection, also for the gateway | connections issue (#32) |
| `src/core/skill-files.ts` | `dbSkillFiles(store): SkillFiles`, written in full by the contracts issue | contracts issue |
| `src/core/skill-package.ts` | `SKILL_LIMITS`, `parseSkillMd`, `skillPathProblem`, `assertSkillPath`, `pathClash`, `checkSkillFiles(files)` (skills.md §1, §6), `toSkillView`, `createSkillFromFiles(deps, ctx, { scope, files, source })` (validate, create the row, write through `SkillFiles`, undo on failure); the skill sources reuse them | skills storage issue (#19) |
| `src/core/skill-access.ts` (created by the skill sources issue, not a stub) | `createSkillAccess(deps)`: `loadForRead(ctx, id)` and `loadForManage(ctx, id)`, which hide another member's personal skill and authorize; both skill modules use it | skill sources issue (#20) |
| `src/core/skill-change.ts` (created by #56, not a stub) | `changeSkillFiles(deps, skill, { patch, files, source? })`: the only way to change the files of an existing skill, one change at a time ([skills.md](skills.md) §4); `assertNotBeingChanged(skill)`, which comes before checks that read the skill's files; `holdSkill(store, row)`, which `createSkillFromFiles` uses too | concurrent skill edits issue (#56) |
| `src/core/skill-archive.ts`, `skill-github.ts`, `skill-replace.ts`, `skill-search.ts` (created by the skill sources issue, not stubs) | reading a skill out of a tarball or zip, GitHub input and requests, `replaceSkillFiles(deps, skill, files, source)` (skills.md §5), skills.sh search | skill sources issue (#20) |
| `src/core/gateway-context.ts` | `resolveGatewayContext(req, deps): Promise<{ orgId, userId, tokenId } \| null>` (null: missing, unknown or expired token), `gatewayUnauthorized(): Response` (the 401 with `WWW-Authenticate: Bearer`) | access-token issue |
| `src/core/gateway-tools.ts` (created by the gateway issue, not a stub) | `gatewayTools(deps, ctx)`: `tools/list` and `tools/call` for one token's user ([gateway.md](gateway.md) §3–§5); `modules/gateway.ts` serves them | gateway issue (#24) |

An issue may make a one-line call-site change in a file owned by an issue it is blocked by (already merged), for example calling a header helper from `modules/oauth.ts`; anything larger goes in a file of its own.

## 6. Utility contracts

- The checked fetch from `createCheckedFetch` is the only `fetch` that touches a user- or server-supplied URL ([security.md](security.md) §1).
- `encrypt(plaintext: string, aad: string): string` and `decrypt(envelope: string, aad: string): string`, synchronous, from `createCrypto` ([auth.md](auth.md) §3.1).
- `newId(prefix)` (`src/core/ids.ts`; stores call it in `create`): ids are `${prefix}_${26 chars Crockford base32}` from 16 random bytes; prefixes `con` (connector), `cnx` (connection), `skl` (skill), `pat` (access token).
