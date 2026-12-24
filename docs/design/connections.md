# Connections, tool cache and tool policy

## 1. Shared and personal connections

- **Shared:** an admin connects once. Every member and every run without a user (schedules, automations) uses it. This is the default for Vita.
- **Personal:** a member connects their own account. It is used only in runs of that member.

A connector's `sharing` (`shared`, `personal`, `both`) limits which scopes may exist; `config.connectionModes` can turn a scope off for the whole host. Both apply: a scope is allowed only if both allow it.

**Resolution** for a run of `{ orgId, userId? }`, per enabled connector:

1. If `userId` is set and the personal scope is allowed, and the user's personal connection is `active` → use it.
2. Else, if the shared scope is allowed and the shared connection is `active` → use it.
3. Else, if `userId` is set, the personal scope is allowed and the tool cache is not empty → list the cached tools; every call fails with `auth_required` (`needs_reauth` if the user's personal row has that status, else `not_connected`, which includes a `pending` row of a flow that never finished; scope `personal`).
4. Else, if the shared scope is allowed, the shared connection exists with `needs_reauth` and the tool cache is not empty → list the cached tools; every call fails with `auth_required` (`needs_reauth`, scope `shared`).
5. Else the connector contributes nothing.

## 2. Tool listing and cache

`pb_connector.tools` caches the connector's tool list: `{ tools: ToolDef[], fetchedAt }`. It is a listing cache, not schema pinning ([later.md](later.md) §1).

- `updateToolCache(store, orgId, connectorId, tools)` is the only writer. Every successful `tools/list` through any connection of the connector replaces the cache when the list differs from it (compared after sorting by name), so repeated listings do not rewrite the row: after connect, in runtime discovery, in the gateway and in `GET /connectors/:id/tools?refresh=1`.
- It is read when the caller has no usable connection (§1 steps 3 and 4) and by the policy UI.
- `GET /connectors/:id/tools` returns the cache with each tool's effective tier (§3). With `refresh=1`, it lists live through the caller's resolved connection (§1) first, then answers with the updated cache. Any member who may read the connector may refresh it. `fetchedAt` is when the cached list was last written, so refreshing an unchanged list keeps it.
- A refresh that cannot list fails and leaves the cache as it is, rather than answering with the old list as if it were current: `auth_required` when the server refuses the stored credentials ([runtime.md](runtime.md) §1) or the caller has no usable connection, also when the cache is empty and §1 leaves the connector out (the scope is then `personal` if it is allowed, else `shared`); `validation` (`connector_disabled`) for a disabled connector, which no run uses; `upstream_error` (or `blocked_url`) when the server fails or does not connect and list within 15 seconds. A listing that fails because the server ended the shared client's session is repeated once with a new client.
- A listing always asks the server: the SDK's own response cache (a `ttlMs` sent with the list) is not used.

## 3. Tool policy

Each tool's tier is resolved by `resolveTier(policy, tool)`:

1. `policy.tools[tool.name]` if set;
2. else `policy.default` if set;
3. else `allow` if `tool.annotations.readOnlyHint === true`, otherwise `ask`.

`resolveTier` is pure and lives in `src/core/tool-policy.ts`; the runtime and the gateway use it, and `plugboard` exports it for host server code (the policy UI reads each tool's tier from `GET /connectors/:id/tools`). It reads only own keys of `policy.tools` (a tool named `constructor` never picks up an inherited property), and a `tools` entry or `default` whose value is not a tier counts as unset.

Keys of `policy.tools` must be non-empty and contain no NUL (Postgres jsonb cannot store it). A `__proto__` key is rejected with `validation`, because zod's record parser would otherwise drop it silently. Any other name is accepted, known to the tool cache or not.

Through the gateway, which cannot pause for approval, Ask relies on the client's own confirmation unless the admin hides Ask tools there ([gateway.md](gateway.md) §4).

Admins set the policy with `PUT /connectors/:id/policy`, which replaces the whole policy (an empty object returns every tool to the rule above); `caps.api.connectors.setPolicy` validates its input itself, because host code calls it without the handler. Unknown tool names in `policy.tools` are kept, so a tool that disappears and comes back keeps its tier. `readOnlyHint` is declared by the server, not verified; it only sets the default and an admin can override it.

## 4. Managing connections

- `DELETE /connectors/:id/connection?scope` disconnects: it deletes the row with its secrets and revokes nothing at the vendor. Runs that start afterwards do not use it, and `caps.connect` fails with `auth_required` for one that already resolved it ([runtime.md](runtime.md) §1). A turn, call or listing that is already in progress may finish with the credentials it has read.
- `PATCH /connectors/:id/connection` renames: the account label ([auth.md](auth.md) §1.5) is trimmed, a blank one is stored as null, and more than 255 characters or a NUL is `validation`. An OAuth re-connect replaces the label with the vendor's (or null), because the user may have signed in to another account.
- The `personal` scope always means the caller's own connection, for admins too; no input names another member's. The `shared` scope needs `connection.shared.manage`.
- A missing connection is `not_found`. Neither operation checks `sharing` or `connectionModes`, so a connection of a scope that was turned off later can still be removed.
