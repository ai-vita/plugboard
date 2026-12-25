# Package shape and host integration

## 1. Exports

One npm package, `plugboard`, with four subpath exports:

| Export | Contents | Depends on |
|---|---|---|
| `plugboard` | Server core: config, HTTP handler `(Request) => Promise<Response>`, `caps.api.*`, `caps.runtime`, OAuth provider, encryption, curated catalog, MCP gateway, `resolveTier` ([connections.md](connections.md) §3) | MCP SDK v2, undici, ipaddr.js, zod, yaml |
| `plugboard/drizzle` | Drizzle table definitions for Postgres and MySQL and the `Store` implementation | drizzle-orm (peer) |
| `plugboard/react` | React hooks over the HTTP API | react (peer) |
| `plugboard/tanstack-ai` | TanStack harness plugin, `skillSource` ([skills.md](skills.md) §7) | `@tanstack/ai-mcp`, `@tanstack/ai-skills`, `@tanstack/ai-harness` (peers) |

The core must not import TanStack, React or Drizzle. UI components are not in the package; they ship as a shadcn registry ([client.md](client.md) §2), copied into the host with `npx shadcn add`, like Better Auth UI.

## 2. Quickstart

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
    if (!orgId) return null;
    const member = await auth.api.getActiveMember({ headers: req.headers }).catch(() => null);
    if (!member) return null;                  // the session's organization can be stale
    const admin = member.role.split(",").some((r) => r === "owner" || r === "admin");
    return { userId: s.user.id, orgId, role: admin ? "admin" : "member" };
  },
});

// app/api/plugboard/[...all]/route.ts
import { caps } from "@/lib/plugboard";
export const { GET, POST, PUT, PATCH, DELETE } = caps.handlers;

// the agent
import { plugboardPlugin } from "plugboard/tanstack-ai";
defineHarness({ plugins: () => [plugboardPlugin(caps)] /* … */ });
```

The gateway is served by the same handler at `${baseURL}/api/plugboard/mcp` ([gateway.md](gateway.md)).

- The role is `admin` only for the roles that say so. Better Auth stores several roles separated by commas and lets a host define its own, so testing for `member` would make every other role an admin.
- The route file sets no `runtime`: Node.js is Next.js's default, and an app with Cache Components, as `create-next-app` 16.5 makes it, refuses to build with that setting.
- The README's quickstart and the code in `docs/guides/` are the user's version of this section. CI follows them in a new app ([testing.md](testing.md) §5).

## 3. Configuration

```ts
interface PlugboardConfig {
  baseURL: string;                    // origin of the host app, no trailing slash
  basePath?: string;                  // default "/api/plugboard"
  secret: string | string[];          // first = current key; the rest = previous keys still accepted for decryption (auth.md §3.1)
  store: Store;                       // contracts.md §4
  getContext(req: Request): Promise<Context | null>;
  authorize?(ctx: Context, action: Action, resource?: ResourceRef): boolean | Promise<boolean>; // overrides §5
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
  skillFiles?: SkillFiles;            // default: database implementation (skills.md §4)
  skillSearch?: { enabled?: boolean; url?: string };           // skill search (skills.md §3); default enabled, https://skills.sh
  github?: { token?: string; apiUrl?: string; codeloadUrl?: string }; // token raises GitHub API limits; URLs default to https://api.github.com and https://codeload.github.com (tests point them at fixtures)
  onToolCall?(event: ToolCallEvent): void | Promise<void>;     // runtime.md §4
  dangerouslyAllowPrivateNetwork?: boolean; // tests only; plugboard() throws if true while NODE_ENV === "production", unless PLUGBOARD_E2E === "1" (security.md §4)
}
```

`plugboard(config)` validates the config with zod and throws `PlugboardConfigError` (with zod's `issues`) on invalid input, including a `baseURL` that is not a bare origin, a `basePath` without a leading `/` or with a trailing one, and a secret shorter than 32 bytes. Unknown keys are refused, so a misspelt option fails at startup. It returns `caps`:

```ts
interface Caps {
  handler(req: Request): Promise<Response>;
  handlers: { GET; POST; PUT; PATCH; DELETE };  // all equal to handler, for Next.js route exports
  api: Api;                                     // http-api.md §2
  runtime(input: { orgId: string; userId?: string }): Promise<Runtime>; // runtime.md §1
  connect(conn: RuntimeConnection): Promise<McpClient>;                // runtime.md §1
  config: ResolvedConfig;                       // for adapters
}
```

## 4. Context

Plugboard stores only the host's `userId` and `orgId` strings. It has no user or organization table. `getContext(req)` resolves the caller:

```ts
type Role = "admin" | "member";
interface Context { userId: string; orgId: string; role: Role }
```

`null` means not signed in or no active organization: the handler answers `401 unauthorized`. A host without organizations sets `orgId` to the user id and `role` to `"admin"`.

## 5. Permissions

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

"Own only" is enforced by Plugboard whatever `authorize` returns: no caller, admin included, can act on another user's personal connection, personal skill or token (removing a departed member's rows is `caps.api.purge`, §7). A scoped action must also match its resource: `connection.personal.manage` and `skill.personal.manage` only on personal rows, `connection.shared.manage` and `skill.org.manage` only on shared or organization rows. `authorize(ctx, action, resource)`, when given, replaces the role check for everything else; only `true` allows. A context with an empty or missing `userId` or `orgId` is always `forbidden`: stores keep shared rows under the empty owner key, so an empty user id would own them. The helper is `createAuthorize` in `src/core/permissions.ts`, given to modules as `deps.authorize`.

## 6. Storage

v1 ships Drizzle in two dialects: Postgres (most new projects) and MySQL/TiDB (Vita). Tables are fixed ([data-model.md](data-model.md)) and exported so the host adds them to its own drizzle-kit migrations. A CLI that generates tables, other ORMs and SQLite come later ([later.md](later.md) §1).

`plugboard/drizzle` exports the tables as `pgConnector`, `pgConnection`, `pgSkill`, `pgSkillFile` and `pgAccessToken`, and the same five with a `mysql` prefix. drizzle-kit reads only the top-level exports of the files its `schema` setting lists, so the host re-exports its dialect's five from one of those files and generates a migration as usual:

```ts
// src/db/schema/plugboard.ts, covered by `schema` in drizzle.config.ts
export { pgAccessToken, pgConnection, pgConnector, pgSkill, pgSkillFile } from "plugboard/drizzle";
// MySQL or TiDB: mysqlAccessToken, mysqlConnection, mysqlConnector, mysqlSkill, mysqlSkillFile
```

Then `drizzleStore(db, { dialect: "pg" })` (or `"mysql"`) is the `store`, with the host's own Drizzle database; it throws a `TypeError` when the database is of the other dialect. The store queries the tables directly, so they need not be in the schema the host passes to `drizzle()`.

## 7. Purge

Plugboard's tables have no foreign keys to host tables, so the host must call purge when it deletes data. Purge deletes rows and stored files only; it does not call upstream revocation endpoints.

| Call | Deletes |
|---|---|
| `caps.api.purge({ orgId })` | everything of the organization: connectors, connections, skills and their files, access tokens |
| `caps.api.purge({ userId })` | everything owned by the user in every organization: personal connections, personal skills and their files, access tokens |
| `caps.api.purge({ orgId, userId })` | the same, limited to one organization (a member leaves an organization) |

Shared connectors and shared connections created by a purged user stay. Purge runs `store.purge` in one transaction, which returns a `SkillRef` for every deleted skill, then calls `SkillFiles.delete(ref)` for each ([skills.md](skills.md) §4), so a host's own file storage is purged too. If a file deletion fails, purge still tries the others and then throws an `AggregateError`; the rows are already gone, so the host retries the files with its own `SkillFiles`. If the store fails, nothing is deleted and the same call can be repeated. Until a purge succeeds, a removed member's gateway tokens work, because the gateway does not call `getContext` or `authorize` ([gateway.md](gateway.md) §2), so a host must notice a failed one.

## 8. Deployment

A long-running Node process (Fly, a VM, a container) is the best fit: upstream MCP clients are cached and reused. Serverless works, but each request may repeat the MCP handshake and tool listing. CIMD needs the host on https ([auth.md](auth.md) §1.2). Key management is the host's responsibility ([auth.md](auth.md) §3.1).
