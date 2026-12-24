# MCP gateway

## 1. Purpose

External clients such as Claude Code and Cursor get one URL with every connector the user can use in the host, without configuring and authorizing each server in each client. It is a thin entry over `caps.runtime`, served by the same handler. It is a by-product for the host's users, not a standalone gateway product ([landscape.md](landscape.md)).

## 2. Endpoint and authentication

- `POST ${baseURL}${basePath}/mcp`: Streamable HTTP, stateless (no session id), using the MCP SDK v2 server (`@modelcontextprotocol/server`). A new server and transport are created per request. `GET` and `DELETE` answer 405.
- Authentication (v1): `Authorization: Bearer pbat_…`, a personal access token.
  - Format: `pbat_` + 32 random bytes in base64url. Shown once at creation.
  - Stored as SHA-256 hex in `pb_access_token.token_hash`; lookup by hash.
  - The scheme is case-insensitive; a bearer value without the `pbat_` format is not looked up as a personal access token.
  - Missing, unknown or expired → 401 with `WWW-Authenticate: Bearer`. `resolveGatewayContext` returns null for these, and the route answers `gatewayUnauthorized()` (both in `src/core/gateway-context.ts`).
  - `last_used_at` is updated at most once a minute per token: a request writes it only when both the stored value and this process's last write for that token are at least a minute old, so concurrent requests in one process write it once. Processes that share a store may each write once in the same minute.
  - The context is `{ orgId, userId }` from the token row. The role does not matter here: the gateway only uses connections.
- Members create, list and delete their own tokens (`/tokens` routes, [http-api.md](http-api.md) §1).

## 3. Tools

- `tools/list`: `caps.runtime({ orgId, userId })`. For each ready connection, list live through `caps.connect` (10 s timeout around connecting and listing together, because `caps.connect` takes no signal; on failure use the cache and log), and call `noteTools`. For auth-required connections, use the cache. Names follow [contracts.md](contracts.md) §3; a tool without one (`exposedName` returns `undefined`, [runtime.md](runtime.md) §1) is not listed. Prefix each description with `[<connector title>] `.
- `tools/call`: build the runtime again (the request is stateless), `runtime.lookup(name)`, and check the tool's tier again: Block, and Ask when `gatewayAsk` is `"hide"`, fail as an unknown tool even when called by name. Otherwise forward to the upstream client and return its result unchanged.

## 4. Policy

- Block tools are not listed and calls to them fail as unknown tools.
- The gateway cannot pause for approval, so Ask tools are listed with `annotations.destructiveHint: true` and the client confirms (Claude Code and Cursor ask before tool calls by default). With `policy.gatewayAsk: "hide"`, Ask tools of that connector are not offered through the gateway.

## 5. Errors

- Unknown tool name: a tool error (`isError: true`) naming up to three closest exposed names (vendored `suggestions.ts`).
- `auth_required`: a tool error with text "Connect your <title> account to use this tool: <connectUrl>" (URL omitted when not configured).
- Upstream failure: a tool error with the redacted upstream message.
- Every call goes to `onToolCall` with `via: "gateway"`.

## 6. Deployment

Stateless, so it runs on serverless platforms too; in a long-running process, upstream clients are reused ([runtime.md](runtime.md) §1).

## 7. Later: OAuth authorization server

claude.ai and ChatGPT custom connectors accept only OAuth. A later OAuth 2.1 authorization server will reuse the host's session (`getContext`) for sign-in and consent. With Better Auth, the host can use its OAuth provider plugin; otherwise evaluate an existing implementation such as `@cloudflare/workers-oauth-provider` (MIT). Both token kinds resolve to the same `{ orgId, userId }`, so nothing behind authentication changes. Gateway tokens therefore must be looked up through one function, `resolveGatewayContext(req)`, which later gains the OAuth branch.
