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
  tools?: Record<string, Tier>;       // keyed by the server's own tool name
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

Row types `Connector`, `Connection`, `Skill`, `SkillFileEntry` and `AccessToken` mirror the tables in [data-model.md](data-model.md) with camelCase fields and decrypted secrets typed as below:

```ts
interface ConnectionSecrets {
  tokens?: { access_token: string; refresh_token?: string; token_type: string; expires_in?: number; scope?: string; id_token?: string };
  client?: { issuer: string; client_id: string; client_secret?: string; registered: "dcr" }; // DCR result for this connection
  headers?: Record<string, string>;   // rendered header values (auth.md §2)
}
interface ConnectorClient { issuer: string; clientId: string; clientSecret?: string } // admin-entered pre-registered client
```

## 2. Errors

All errors are `PlugboardError` instances with a stable `code`. The HTTP handler serializes them as `{ "error": { "code": "...", "message": "...", "details": {...} } }` with the status below.

| Code | Status | When | Details |
|---|---|---|---|
| `unauthorized` | 401 | no context, or bad gateway token | – |
| `forbidden` | 403 | action not allowed | `{ action }` |
| `not_found` | 404 | resource missing or not visible to the caller | – |
| `validation` | 400 | invalid input (zod issues) | `{ issues }` |
| `conflict` | 409 | unique key taken (connector slug, skill name), or a concurrent update lost | `{ field? }` |
| `blocked_url` | 400 | SSRF policy rejected a URL ([security.md](security.md) §1) | `{ url }` (secrets redacted) |
| `headers_required` | 400 | the server needs API-key headers and none or not all were given | `{ headers: HeaderDecl[] }` |
| `invalid_credentials` | 400 | the server rejected the given headers | – |
| `client_registration_required` | 409 | no OAuth client identity is possible ([auth.md](auth.md) §1.2) | `{ issuer }` |
| `auth_required` | 401 | a runtime call needs a connection the user has not made, or one that needs re-authorization | `AuthRequiredDetails` |
| `upstream_error` | 502 | the MCP server or its authorization server failed | `{ status?, message }` |
| `too_large` | 413 | skill or file size limit ([skills.md](skills.md) §6) | `{ limit }` |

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
4. If two tools of one runtime end with the same name, apply step 3's hash suffix to both.

The runtime keeps a lookup table from exposed name to `{ connectorId, serverToolName }`. Code must never recover a tool by splitting an exposed name on `_`.

Connector slugs match `^[a-z][a-z0-9-]{0,23}$` and are unique per organization. The default is the catalog id, or the title lowercased with other characters replaced by `-` and trimmed; on a clash, append `-2`, `-3`, ….

## 4. Store interface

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
  purge(target: { orgId?: string; userId?: string }): Promise<{ skillIds: string[] }>; // returns deleted skill ids so SkillFiles can be purged
  transaction<T>(fn: (store: Store) => Promise<T>): Promise<T>;
}
```

## 5. Modules and routes

The handler composes route modules so that parallel work never edits one router file. Each feature module exports:

```ts
interface Module {
  routes: Route[];
}
interface Route {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;                       // relative to basePath, with :params and a trailing *wildcard
  auth: "context" | "public" | "token";  // token = gateway personal access token (gateway.md §2)
  handle(input: { req: Request; params: Record<string, string>; ctx: Context | null; deps: ModuleDeps }): Promise<Response>;
}
```

`ModuleDeps` gives a module the resolved config, store, crypto, checked fetch, catalog and `authorize` helper. The full route list is in [http-api.md](http-api.md) §1; the contracts issue writes it as a typed table (method, path, auth, request and response zod schemas) that modules implement.

## 6. Utility contracts

- `checkedFetch(input, init): Promise<Response>`: the only `fetch` that touches a user- or server-supplied URL ([security.md](security.md) §1).
- `encrypt(plaintext, aad) / decrypt(envelope, aad)` ([auth.md](auth.md) §3.1).
- `newId(prefix)`: ids are `${prefix}_${26 chars Crockford base32}` from 16 random bytes; prefixes `con` (connector), `cnx` (connection), `skl` (skill), `pat` (access token).
