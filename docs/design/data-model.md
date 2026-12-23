# Data model

Five tables, defined once per dialect in `plugboard/drizzle`. Column types: ids `varchar(32)`; host ids (`org_id`, user ids) `varchar(255)`; timestamps with milliseconds (`timestamptz(3)` on Postgres, `datetime(3)` in UTC on MySQL, which avoids `timestamp`'s 2038 limit); JSON as `jsonb` on Postgres and `json` on MySQL; encrypted envelopes as `text` on Postgres and `mediumtext` on MySQL; binary as `bytea` on Postgres and `mediumblob` on MySQL. Every table has `created_at` and `updated_at`.

MySQL unique indexes allow many `NULL`s, so tables that need "one shared row" use a non-null `owner_key` column: the owner's user id, or `""` for shared or organization rows.

## 1. `pb_connector`

An MCP server installed in an organization.

| Column | Type | Notes |
|---|---|---|
| `id` | varchar(32) PK | `con_…` |
| `org_id` | varchar(255) | indexed |
| `slug` | varchar(24) | unique with `org_id` ([contracts.md](contracts.md) §3) |
| `title` | varchar(255) | |
| `description` | text, null | |
| `icon_url` | text, null | |
| `catalog_id` | varchar(64), null | null for custom and registry connectors |
| `source` | enum `curated` \| `registry` \| `custom` | registry and custom are shown as unverified |
| `url` | text | https endpoint |
| `sharing` | enum `shared` \| `personal` \| `both` | [connections.md](connections.md) §1 |
| `headers` | json, null | `HeaderDecl[]` |
| `policy` | json | `Policy`, default `{}` |
| `client` | encrypted, null | `ConnectorClient` (admin-entered pre-registered client, bound to its issuer) |
| `tools` | json, null | `{ tools: ToolDef[], fetchedAt: string }`, the tool cache ([connections.md](connections.md) §2) |
| `enabled` | boolean | default true |
| `created_by` | varchar(255) | user id |

## 2. `pb_connection`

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
| `account_label` | varchar(255), null | [auth.md](auth.md) §1.5 |
| `version` | int | default 0; incremented by every update; compare-and-swap for tokens ([auth.md](auth.md) §3.3) |
| `credentials_version` | int | default 0; incremented when credentials change by connect or new header values, not by token refresh (disconnect deletes the row; a later connect creates a new row with a new id); part of the client cache key ([runtime.md](runtime.md) §1) |
| `created_by` | varchar(255) | |

## 3. `pb_skill`

| Column | Type | Notes |
|---|---|---|
| `id` | varchar(32) PK | `skl_…` |
| `org_id` | varchar(255) | indexed |
| `owner_user_id` | varchar(255), null | null for organization skills |
| `owner_key` | varchar(255) | `owner_user_id` or `""`; unique with `org_id` and `name` |
| `name` | varchar(64) | from `SKILL.md` frontmatter, lowercase ([skills.md](skills.md) §1), so uniqueness is the same on both databases |
| `description` | varchar(1024) | from frontmatter |
| `source` | json | `{ type: "github", repo: "owner/name", path: string, ref: string, commit: string } \| { type: "upload" } \| { type: "authored" }` |
| `revision` | int | starts at 1; incremented on every content change |
| `size_bytes` | int | total of all files |
| `enabled` | boolean | default true; an admin can disable an organization skill |
| `created_by` | varchar(255) | |

## 4. `pb_skill_file`

Used only by the default database `SkillFiles` ([skills.md](skills.md) §4).

| Column | Type | Notes |
|---|---|---|
| `skill_id` | varchar(32) | primary key with `path` |
| `path` | varchar(512) | relative path, `/` separators ([skills.md](skills.md) §6) |
| `content` | binary | at most 1 MB |
| `size` | int | |

## 5. `pb_access_token`

Personal access tokens for the gateway ([gateway.md](gateway.md) §2).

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
