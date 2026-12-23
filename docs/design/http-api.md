# HTTP API and server API

## 1. Routes

All paths are relative to `basePath` (default `/api/plugboard`). Bodies are JSON unless noted. "Auth" is `context` (needs `getContext`), `public` or `token` (gateway token). Responses use the row types of [contracts.md](contracts.md) §1 without secrets: a connection is returned as `{ id, scope, status, authType, accountLabel, expiresAt }`, never with `secrets`; a connector's `client` is returned as `{ issuer, clientId }` only.

| Method | Path | Auth | Action | Body → response |
|---|---|---|---|---|
| GET | `/catalog` | context | `catalog.read` | `?q` → `{ items: CatalogEntry[] }` (curated + host, minus disabled) |
| GET | `/registry/search` | context | `catalog.read` | `?q&cursor` → `{ items: RegistryResult[], nextCursor }` ([catalog.md](catalog.md) §1.2) |
| GET | `/connectors` | context | `connector.read` | → `{ items: ConnectorView[] }`, each with `shared` and `personal` (the caller's) connection or null |
| POST | `/connectors` | context | `connector.manage` | `{ catalogId }` \| `{ registry: RegistryResult }` \| `{ url, title, slug?, headers?, sharing? }` → `ConnectorView` |
| GET | `/connectors/:id` | context | `connector.read` | → `ConnectorView` |
| PATCH | `/connectors/:id` | context | `connector.manage` | `{ title?, slug?, description?, enabled?, sharing?, headers? }` → `ConnectorView` |
| DELETE | `/connectors/:id` | context | `connector.manage` | deletes its connections → 204 |
| PUT | `/connectors/:id/client` | context | `connector.manage` | `{ issuer, clientId, clientSecret? }` → 204; `DELETE` removes it |
| PUT | `/connectors/:id/policy` | context | `connector.manage` | `Policy` → `Policy` |
| GET | `/connectors/:id/tools` | context | `connector.read` | `?refresh=1` → `{ tools: (ToolDef & { tier: Tier })[], fetchedAt }` ([connections.md](connections.md) §2) |
| POST | `/connectors/:id/connect` | context | `connection.*.manage` | `{ scope, returnTo?, headerValues? }` → `{ status: "connected" }` \| `{ status: "redirect", url }` ([auth.md](auth.md) §1.1) |
| PATCH | `/connectors/:id/connection` | context | `connection.*.manage` | `{ scope, accountLabel }` → connection |
| DELETE | `/connectors/:id/connection` | context | `connection.*.manage` | `?scope` → 204 (deletes the row and its secrets; no upstream revocation) |
| GET | `/oauth/callback` | public | – | `?code&state` → 303 to `returnTo` ([auth.md](auth.md) §1.1) |
| GET | `/oauth/client.json` | public | – | CIMD document ([auth.md](auth.md) §1.2) |
| GET | `/skills` | context | `skill.read` | → `{ items: SkillView[] }` (org skills + caller's personal skills) |
| GET | `/skills/search` | context | `skill.read` | `?q` → `{ items: { name, description, repo, path, installs? }[] }` ([skills.md](skills.md) §3) |
| POST | `/skills` | context | `skill.*.manage` | `{ scope, files: { path, content }[] }` → `SkillView` (authored) |
| POST | `/skills/install` | context | `skill.*.manage` | `{ scope, repo, path?, ref? }` or `{ scope, url }` → `SkillView` |
| POST | `/skills/upload` | context | `skill.*.manage` | multipart `scope`, `file` (zip) → `SkillView` |
| GET | `/skills/:id` | context | `skill.read` | → `SkillView & { files: { path, size }[] }` |
| GET | `/skills/:id/files/*path` | context | `skill.read` | → file bytes with a content type from the extension |
| PUT | `/skills/:id/files/*path` | context | `skill.*.manage` | raw bytes → 204; rewriting `SKILL.md` re-validates and updates name and description |
| DELETE | `/skills/:id/files/*path` | context | `skill.*.manage` | → 204; `SKILL.md` cannot be deleted |
| PATCH | `/skills/:id` | context | `skill.*.manage` | `{ enabled }` → `SkillView` |
| DELETE | `/skills/:id` | context | `skill.*.manage` | → 204 |
| GET | `/skills/:id/update` | context | `skill.read` | → `{ current, latest, updateAvailable }` ([skills.md](skills.md) §5) |
| POST | `/skills/:id/update` | context | `skill.*.manage` | → `SkillView` |
| GET | `/tokens` | context | `token.manage` | → `{ items: { id, name, tokenPrefix, expiresAt, lastUsedAt, createdAt }[] }` |
| POST | `/tokens` | context | `token.manage` | `{ name, expiresInDays? }` → `{ token, ...item }` (token shown once) |
| DELETE | `/tokens/:id` | context | `token.manage` | → 204 |
| POST | `/mcp` | token | – | MCP Streamable HTTP ([gateway.md](gateway.md)); `GET` and `DELETE` → 405 |

`skill.*.manage` and `connection.*.manage` mean the org or personal action, chosen by the scope of the target. State-changing routes with `context` auth require `Content-Type: application/json` or `multipart/form-data` and reject cross-site requests whose `Origin` differs from `baseURL` (CSRF), except `/mcp`.

## 2. Server API

`caps.api` offers the same operations as functions for host server code, with an explicit context: `caps.api.connectors.list(ctx)`, `caps.api.connectors.create(ctx, input)`, `caps.api.skills.install(ctx, input)`, `caps.api.tokens.create(ctx, input)`, and so on, one per route above (except OAuth, CIMD and the gateway), plus `caps.api.purge(target)` ([integration.md](integration.md) §7), which takes no context. Route handlers are thin wrappers over these functions, so each module implements an operation once.
