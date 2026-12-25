# MCP gateway

## 1. Purpose

External clients such as Claude Code and Cursor get one URL with every connector the user can use in the host, without configuring and authorizing each server in each client. (Cursor has been called Grok Build since November 2026; it still reads `.cursor/mcp.json`. The documentation says so once on a page and then uses the old name, as the UI does.) It is a thin entry over `caps.runtime`, served by the same handler. It is a by-product for the host's users, not a standalone gateway product ([landscape.md](landscape.md)).

## 2. Endpoint and authentication

- `POST ${baseURL}${basePath}/mcp`: Streamable HTTP, stateless (no session id), using the MCP SDK v2 server (`@modelcontextprotocol/server`). A new server and transport are created per request. `GET` and `DELETE` answer 405.
  - It serves both the 2025 protocol versions and 2026-07-28 (`createMcpHandler`). The only capability is `tools`, without `listChanged`: a client sees a change the next time it lists.
  - The order is: token (401 before the body is read), body limit ([security.md](security.md) §3; 413), then the SDK, which answers a wrong media type or invalid JSON as a JSON-RPC error.
  - A JSON-RPC batch is refused with 400. Only protocol version 2025-03-26 has batches, and one small request could start 100 listings of every connector at once, which a host's rate limit would count as one.
  - A failure of Plugboard itself, such as a store that is down, is logged with `console.error`; the client gets the JSON-RPC error "Internal error", because the SDK would send it the message of whatever a handler throws. While the token is looked up, it is the host's 500 like in any route.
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
  - After the live listings, call `caps.runtime` again and take the names from that one. Names depend on the cached tools, and the listings may just have changed the cache: named by the first runtime, a new tool whose name clashes with another would be left out, and the other would be listed under a name that the next request no longer knows.
  - The tools are in a stable order, by connector slug and then by server tool name, in one page.
  - Output schemas are not listed: the tool cache does not keep them.
- `tools/call`: build the runtime again (the request is stateless), look the name up, and check the tool's tier again: Block, and Ask when `gatewayAsk` is `"hide"`, fail as an unknown tool even when called by name. Otherwise forward to the upstream client and return its result as the MCP SDK reads it, without checking it against an output schema. When the result is a tool's own error (`isError: true`), the connection's credentials are removed from its text and other string values, as the harness plugin does ([runtime.md](runtime.md) §2): a server may repeat a rejected key, and the key can be the organization's.
  - **A name that the cache lacks.** Members' personal connections of one connector can list different tools, and they share the connector's cache: Alice lists `admin_tool`, then Bob's listing replaces the cache without it. So when `lookup` finds nothing, the gateway lists live (as above, with `noteTools`) through the caller's ready connection whose slug and `_` start the name, builds the runtime again and looks once more, in what that connection just listed. At most one connector fits, because slugs have no `_`; the slug only picks whom to ask, and the tool is still found by its exposed name. If the listing fails, the call fails with that error (§5). A name that the cache does have, but that the policy does not offer, is not looked for.
  - **Known limit.** Names are only as stable as the shared cache. When members' connections list different tools whose names differ only in replaced characters (`a.b` and `a_b`), a listed name can belong to the other tool by the time of the call, until the client lists again. The call still goes through the caller's own connection, and the policy is checked on the tool that is called.
  - A client that disconnects cancels the upstream request. An upstream call has the SDK's own timeout of 60 seconds.

## 4. Policy

- Block tools are not listed and calls to them fail as unknown tools.
- The gateway cannot pause for approval, so Ask tools are listed with `annotations.destructiveHint: true` and the client confirms (Claude Code and Cursor ask before tool calls by default). They also get `readOnlyHint: false`, because MCP gives `destructiveHint` a meaning only for a tool that is not read-only, and an admin can set a tool to Ask that its server calls read-only. The annotations of Allow tools are the server's. With `policy.gatewayAsk: "hide"`, Ask tools of that connector are not offered through the gateway.

## 5. Errors

- Unknown tool name: a tool error (`isError: true`) naming up to three closest exposed names (vendored `suggestions.ts`), chosen only among the tools that the caller is offered, so a blocked or hidden tool is never named. The text and the comparison use the first 64 characters of the requested name, the longest an exposed name can be.
- `auth_required`: a tool error with text "Connect your <title> account to use this tool: <connectUrl>" (URL omitted when not configured). A `connectUrl` that is a path is completed with `baseURL`, because the reader is not on the host's site.
- Upstream failure: a tool error with the redacted upstream message, in the words the harness plugin uses (`toolErrorText` in `src/core/tool-call.ts`, [runtime.md](runtime.md) §2). A store or decryption failure of one connection shows only a general message and is logged.
- Every call of an offered tool goes to `onToolCall` with `via: "gateway"`, also when it fails with `auth_required`. A result with `isError: true` counts as a failed call with `upstream_error`, as in the harness. An unknown name belongs to no connector, so it is not reported, and neither is a live look-up of a name (§3) that fails.

## 6. Deployment

Stateless, so it runs on serverless platforms too; in a long-running process, upstream clients are reused ([runtime.md](runtime.md) §1).

## 7. Later: OAuth authorization server

claude.ai and ChatGPT custom connectors accept only OAuth. A later OAuth 2.1 authorization server will reuse the host's session (`getContext`) for sign-in and consent. With Better Auth, the host can use its OAuth provider plugin; otherwise evaluate an existing implementation such as `@cloudflare/workers-oauth-provider` (MIT). Both token kinds resolve to the same `{ orgId, userId }`, so nothing behind authentication changes. Gateway tokens therefore must be looked up through one function, `resolveGatewayContext(req)`, which later gains the OAuth branch.
