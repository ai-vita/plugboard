# HTTP API and server API

## 1. Routes

All paths are relative to `basePath` (default `/api/plugboard`). Bodies are JSON unless noted. "Auth" is `context` (needs `getContext`), `public` or `token` (gateway token). Responses use the views of [contracts.md](contracts.md) §1.1; secrets are never returned.

| Method | Path | Auth | Action | Body → response |
|---|---|---|---|---|
| GET | `/catalog` | context | `catalog.read` | `?q` → `{ items: CatalogEntry[] }` (curated + host, minus disabled; [catalog.md](catalog.md) §1.3) |
| GET | `/registry/search` | context | `catalog.read` | `?q&cursor` → `{ items: RegistryResult[], nextCursor }` ([catalog.md](catalog.md) §1.2) |
| GET | `/connectors` | context | `connector.read` | → `{ items: ConnectorView[] }`, each with `shared` and `personal` (the caller's) connection or null |
| POST | `/connectors` | context | `connector.manage` | `{ catalogId }` \| `{ registry: RegistryResult }` \| `{ url, title, slug?, headers?, sharing? }` → `ConnectorView` |
| GET | `/connectors/:id` | context | `connector.read` | → `ConnectorView` |
| PATCH | `/connectors/:id` | context | `connector.manage` | `{ title?, slug?, description?, enabled?, sharing?, headers? }` → `ConnectorView` |
| DELETE | `/connectors/:id` | context | `connector.manage` | deletes its connections → 204 |
| PUT | `/connectors/:id/client` | context | `connector.manage` | `{ issuer, clientId, clientSecret? }` → 204; `DELETE` removes it |
| PUT | `/connectors/:id/policy` | context | `connector.manage` | `Policy` → `Policy` |
| GET | `/connectors/:id/tools` | context | `connector.read` | `?refresh=1` → `{ tools: (ToolDef & { tier: Tier })[], fetchedAt }` (`fetchedAt` null and no tools when never listed; [connections.md](connections.md) §2) |
| POST | `/connectors/:id/connect` | context | `connection.*.manage` | `{ scope, returnTo?, headerValues? }` → `{ status: "connected" }` \| `{ status: "redirect", url }` ([auth.md](auth.md) §1.1) |
| PATCH | `/connectors/:id/connection` | context | `connection.*.manage` | `{ scope, accountLabel }` → `ConnectionView` ([connections.md](connections.md) §4) |
| DELETE | `/connectors/:id/connection` | context | `connection.*.manage` | `?scope` → 204 (deletes the row and its secrets; no upstream revocation; [connections.md](connections.md) §4) |
| GET | `/oauth/callback` | public | – | `?code&state` → 303 to `returnTo` ([auth.md](auth.md) §1.1) |
| GET | `/oauth/client.json` | public | – | CIMD document ([auth.md](auth.md) §1.2) |
| GET | `/skills` | context | `skill.read` | → `{ items: SkillView[] }` (org skills + caller's personal skills) |
| GET | `/skills/search` | context | `skill.read` | `?q` → `{ items: { name, repo, skill, installs? }[] }` ([skills.md](skills.md) §3) |
| POST | `/skills` | context | `skill.*.manage` | `{ scope, files: { path, content }[] }` → `SkillView` (authored) |
| POST | `/skills/install` | context | `skill.*.manage` | `{ scope, repo, path? \| skill?, ref? }` or `{ scope, url }` → `SkillView` |
| POST | `/skills/upload` | context | `skill.*.manage` | multipart `scope`, `file` (zip) → `SkillView` |
| GET | `/skills/:id` | context | `skill.read` | → `SkillView & { files: { path, size }[] }` |
| GET | `/skills/:id/files/*path` | context | `skill.read` | → file bytes, served as in [security.md](security.md) §3 |
| PUT | `/skills/:id/files/*path` | context | `skill.*.manage` | raw bytes → 204; rewriting `SKILL.md` re-validates and updates name and description; `?revision` writes only while the skill has that `revision`, else `conflict` ([skills.md](skills.md) §4) |
| DELETE | `/skills/:id/files/*path` | context | `skill.*.manage` | → 204; `SKILL.md` cannot be deleted |
| PATCH | `/skills/:id` | context | `skill.*.manage` | `{ enabled }` → `SkillView` |
| DELETE | `/skills/:id` | context | `skill.*.manage` | → 204 |
| GET | `/skills/:id/update` | context | `skill.read` | → `{ current, latest, updateAvailable }` ([skills.md](skills.md) §5) |
| POST | `/skills/:id/update` | context | `skill.*.manage` | → `SkillView` |
| GET | `/tokens` | context | `token.manage` | → `{ items: { id, name, tokenPrefix, expiresAt, lastUsedAt, createdAt }[] }` (the caller's own, newest first; expired tokens stay listed until deleted) |
| POST | `/tokens` | context | `token.manage` | `{ name, expiresInDays? }` → `{ token, ...item }` (token shown once) |
| DELETE | `/tokens/:id` | context | `token.manage` | → 204; another user's token is 404 |
| POST | `/mcp` | token | – | MCP Streamable HTTP ([gateway.md](gateway.md)); `GET` and `DELETE` → 405 |

`skill.*.manage` and `connection.*.manage` mean the org or personal action, chosen by the scope of the target.

Routing: static segments win over parameters (`/skills/search` before `/skills/:id`). Parameters and each segment of a `*wildcard` are percent-decoded one segment at a time; a segment that decodes to something containing `/` or `\`, or to `.` or `..`, is 400 `validation` (`invalid_path`), so `..%2F` cannot climb out of a skill's files. CSRF, content types and body limits follow [security.md](security.md) §3, which also defines how skill files are served.

## 2. Server API

`caps.api` offers the same operations as functions for host server code, with an explicit context: `caps.api.connectors.list(ctx)`, `caps.api.connectors.create(ctx, input)`, `caps.api.skills.install(ctx, input)`, `caps.api.tokens.create(ctx, input)`, and so on, one per route above (except OAuth, CIMD and the gateway), plus `caps.api.purge(target)` ([integration.md](integration.md) §7), which takes no context. Route handlers are thin wrappers over these functions, so each module implements an operation once.

Names, in route-table order (the module that owns each namespace is in brackets):

- `catalog.list` [catalog]; `registry.search` [registry]
- `connectors.list`, `connectors.create`, `connectors.get`, `connectors.update`, `connectors.delete`, `connectors.setClient`, `connectors.deleteClient` [connectors]; `connectors.setPolicy` [policy]
- `connections.connect` [oauth]; `connections.tools`, `connections.update`, `connections.delete` [connections]
- `skills.list`, `skills.create`, `skills.get`, `skills.readFile`, `skills.writeFile`, `skills.deleteFile`, `skills.update`, `skills.delete` [skills]; `skills.search`, `skills.install`, `skills.upload`, `skills.checkUpdate`, `skills.applyUpdate` [skill-sources]
- `tokens.list`, `tokens.create`, `tokens.delete` [tokens]

A namespace may span modules; each module contributes only its own keys ([contracts.md](contracts.md) §5).
