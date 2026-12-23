# Connections, tool cache and tool policy

## 1. Shared and personal connections

- **Shared:** an admin connects once. Every member and every run without a user (schedules, automations) uses it. This is the default for Vita.
- **Personal:** a member connects their own account. It is used only in runs of that member.

A connector's `sharing` (`shared`, `personal`, `both`) limits which scopes may exist; `config.connectionModes` can turn a scope off for the whole host. Both apply: a scope is allowed only if both allow it.

**Resolution** for a run of `{ orgId, userId? }`, per enabled connector:

1. If `userId` is set and the personal scope is allowed, and the user's personal connection is `active` → use it.
2. Else, if the shared scope is allowed and the shared connection is `active` → use it.
3. Else, if `userId` is set, the personal scope is allowed and the tool cache is not empty → list the cached tools; every call fails with `auth_required` (`needs_reauth` if the user's personal row exists, else `not_connected`; scope `personal`).
4. Else, if the shared connection exists with `needs_reauth` and the tool cache is not empty → list the cached tools; every call fails with `auth_required` (`needs_reauth`, scope `shared`).
5. Else the connector contributes nothing.

## 2. Tool listing and cache

`pb_connector.tools` caches the connector's tool list: `{ tools: ToolDef[], fetchedAt }`. It is a listing cache, not schema pinning ([later.md](later.md) §1).

- `updateToolCache(store, orgId, connectorId, tools)` is the only writer. Every successful `tools/list` through any connection of the connector replaces the cache when the list differs from it (compared after sorting by name), so repeated listings do not rewrite the row: after connect, in runtime discovery, in the gateway and in `GET /connectors/:id/tools?refresh=1`.
- It is read when the caller has no usable connection (§1 steps 3 and 4) and by the policy UI.
- `GET /connectors/:id/tools` returns the cache with each tool's effective tier (§3). With `refresh=1`, it lists live through the caller's resolved connection first.

## 3. Tool policy

Each tool's tier is resolved by `resolveTier(policy, tool)`:

1. `policy.tools[tool.name]` if set;
2. else `policy.default` if set;
3. else `allow` if `tool.annotations.readOnlyHint === true`, otherwise `ask`.

`resolveTier` is pure and lives in `src/core/tool-policy.ts`, exported from `plugboard` so the runtime, the gateway and host UI code share it. It reads only own keys of `policy.tools` (a tool named `constructor` never picks up an inherited property), and a stored value that is not a tier counts as unset. The JSON parser drops a `__proto__` key, so a tool with that name cannot have a tier of its own and follows steps 2 and 3.

Through the gateway, which cannot pause for approval, Ask relies on the client's own confirmation unless the admin hides Ask tools there ([gateway.md](gateway.md) §4).

Admins set the policy with `PUT /connectors/:id/policy`, which replaces the whole policy (an empty object returns every tool to the rule above); `caps.api.connectors.setPolicy` validates its input itself, because host code calls it without the handler. Unknown tool names in `policy.tools` are kept, so a tool that disappears and comes back keeps its tier. `readOnlyHint` is declared by the server, not verified; it only sets the default and an admin can override it.
