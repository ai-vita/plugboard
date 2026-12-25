# Host contract

Plugboard has no users, organizations or sign-in of its own. Your app, the host, gives it four things:

1. **Who is calling:** `getContext`.
2. **What they may do:** the caller's role, or your own `authorize`.
3. **Where to store data:** tables in your database.
4. **When data goes:** a call to `purge` when an organization, a member or a user is deleted. This one is mandatory.

The specification is [design/integration.md](../design/integration.md).

## `getContext`

Plugboard calls `getContext(request)` for every request of your UI, and again when a user comes back from signing in at a vendor. It returns the caller, or `null` when nobody is signed in or no organization is active, which becomes a 401:

```ts
type Context = { userId: string; orgId: string; role: "admin" | "member" };
```

- **Check the membership, not only the session.** A session can keep an organization that the user has since been removed from. The [quickstart](../../README.md#quickstart) reads the member row on every request for that reason.
- **Map unknown roles to `member`.** An admin manages connectors, shared credentials and organization skills. Test for the roles that may do that, not for the ones that may not.
- **`userId` and `orgId` must not be empty,** and must stay the same for as long as the user and the organization exist. On MySQL they must not end in a space.
- **Without organizations,** set `orgId` to the user's id and `role` to `"admin"`.

Any framework works that can hand over a web-standard `Request` and send back a `Response`: `caps.handler(request)` serves every route under `basePath`, which defaults to `/api/plugboard`.

## Permissions

| Action | Who, by default |
|---|---|
| `catalog.read`, `connector.read`, `skill.read` | admin, member |
| `connector.manage`: add, change and delete connectors, set the tool policy | admin |
| `connection.shared.manage`: connect or disconnect the organization's account | admin |
| `connection.personal.manage`: connect or disconnect one's own account | admin, member |
| `skill.org.manage` | admin |
| `skill.personal.manage` | admin, member |
| `token.manage`: one's own tokens for the [gateway](gateway.md) | admin, member |

Pass `authorize` to `plugboard()` to decide yourself. It replaces the whole table, so it must answer for every action, and only `true` allows. This one lets only admins create, list and delete gateway tokens:

```ts
// lib/plugboard-authorize.ts
import type { Action, PlugboardConfig } from "plugboard";

const memberActions: readonly Action[] = [
  "catalog.read",
  "connector.read",
  "connection.personal.manage",
  "skill.read",
  "skill.personal.manage",
];

export const authorize: PlugboardConfig["authorize"] = (ctx, action) =>
  ctx.role === "admin" || memberActions.includes(action);
```

**Roles and `authorize` govern the API, not runs.** An agent's turn and the gateway use every connector that is turned on and that the user has a connection for, whatever `authorize` says about `connector.read`. A tool that you [block](connectors.md#tool-policy) is blocked for everyone, admins included.

A gateway token also survives a change of role. If a person who loses a role must lose their tokens too, delete them after the change, with `caps.api.tokens.list` and `caps.api.tokens.delete` and the context `{ userId, orgId, role: "admin" }` with that person's ids.

One rule holds whatever `authorize` answers: nobody, admins included, can act on another user's personal connection, personal skill or token.

## Tables

Plugboard has five tables, `pb_connector`, `pb_connection`, `pb_skill`, `pb_skill_file` and `pb_access_token`. You export them from your Drizzle schema, so they are created and changed by your own migrations. After an update of Plugboard, run `npx drizzle-kit generate` to see whether there is a new one.

On MySQL 8 or TiDB, export the other set and set the dialect to match:

```ts
export {
  mysqlAccessToken,
  mysqlConnection,
  mysqlConnector,
  mysqlSkill,
  mysqlSkillFile,
} from "plugboard/drizzle";

// in lib/plugboard.ts: store: drizzleStore(db, { dialect: "mysql" })
```

With `"moduleResolution": "nodenext"` in TypeScript, the project must be ESM (`"type": "module"`): in a CommonJS one, `drizzleStore(db)` does not type-check, because Drizzle has separate types for the two. `"bundler"`, the setting of Next.js, works either way.

For another database, implement the [`Store` interface](../design/contracts.md#4-store-interface). SQLite is not supported yet.

## Delete data (mandatory)

The tables have no foreign keys to yours, so Plugboard's data outlives an organization, a member or a user until you call `purge`:

| When | Call |
|---|---|
| an organization is deleted | `caps.api.purge({ orgId })` |
| a member leaves or is removed | `caps.api.purge({ orgId, userId })` |
| a user is deleted | `caps.api.purge({ userId })` |

This is about access, not only about tidiness. A [gateway token](gateway.md) names its organization and user, and the gateway does not call `getContext`: **a removed member's token works until you purge it.**

With Better Auth, use its hooks. Members cannot leave by themselves here, because Better Auth has no hook for it, so an admin removes them:

```ts
// lib/auth.ts
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { organization } from "better-auth/plugins";
import { Pool } from "pg";
import { caps } from "./plugboard";

export const auth = betterAuth({
  database: new Pool({ connectionString: process.env.DATABASE_URL }),
  emailAndPassword: { enabled: true },
  databaseHooks: {
    user: { delete: { after: (user) => caps.api.purge({ userId: user.id }) } },
  },
  disabledPaths: ["/organization/leave"],
  plugins: [
    organization({
      organizationHooks: {
        afterDeleteOrganization: ({ organization }) =>
          caps.api.purge({ orgId: organization.id }),
        afterRemoveMember: ({ member }) =>
          caps.api.purge({ orgId: member.organizationId, userId: member.userId }),
      },
    }),
    nextCookies(),
  ],
});
```

This file and `lib/plugboard.ts` import each other. That works because each uses the other only inside functions, and because `caps` has a written type (`caps: Caps`).

Call `purge` after your own deletion, so that the person can no longer add anything. It deletes your copy of the credentials and does not revoke access at the vendor. Shared connectors and connections that a removed member made stay, because they belong to the organization.

**When `purge` fails,** the member is already gone from your tables, so nobody can repeat the request, and a gateway token may still work. Make sure that you notice: log the ids, or put the purge in a job that is tried again.

- When your database failed, nothing was deleted. Call `purge` again with the same ids.
- An `AggregateError` means that the rows are gone, tokens and credentials included, but some skill files are not. A second call no longer finds them. They are the files whose skill id is no longer in `pb_skill`: delete them in your file storage, or for the default storage in `pb_skill_file`.

## Options

The other guides show some options as files of their own. They go in here, together with the four of the quickstart:

```ts
// lib/plugboard-options.ts
import type { PlugboardConfig } from "plugboard";
import { authorize } from "./plugboard-authorize";
import { catalog } from "./plugboard-catalog";
import { clients } from "./plugboard-clients";
import { connectUrl } from "./plugboard-connect-url";
import { onToolCall } from "./plugboard-log";

/** In lib/plugboard.ts: plugboard({ ...options, baseURL, secret, store, getContext }) */
export const options: Partial<PlugboardConfig> = {
  appName: "Acme",
  authorize,
  catalog,
  clients,
  connectUrl,
  onToolCall,
};
```

`plugboard(options)` checks its options when it starts and throws a `PlugboardConfigError` that lists what is wrong, a misspelt name included.

| Option | Use |
|---|---|
| `baseURL` | the origin of your app, such as `https://app.example.com`: no path, no trailing slash |
| `basePath` | where you serve the handler; default `/api/plugboard` |
| `secret` | encrypts credentials: at least 32 random bytes, or an array to [rotate](security.md#keys) |
| `store` | `drizzleStore(db, { dialect })` |
| `getContext`, `authorize` | above |
| `appName` | the name that users see at a vendor when they allow access; default `Plugboard` |
| `connectUrl` | the address of your page for one connector, so that an agent can tell a user where to connect |
| `catalog`, `clients`, `connectionModes`, `registry` | [connectors](connectors.md) |
| `skillFiles`, `skillSearch`, `github` | [skills](skills.md) |
| `onToolCall` | [log tool calls](agent.md#log-tool-calls) |
| `dangerouslyAllowPrivateNetwork` | tests only: allows http and private addresses |

## Server code

`caps.api` has the operations of the HTTP API as functions that take the context first, for example `caps.api.connectors.list({ userId, orgId, role })`. They apply the same permissions. The HTTP API also checks the shape of its input and some functions do not, so check what comes from outside before you pass it on. The names are in [design/http-api.md](../design/http-api.md#2-server-api).
