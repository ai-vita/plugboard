# Testing

## 1. Unit and integration tests

Vitest. The core is tested against the in-memory store; the Drizzle store against PGlite and a MySQL service container in CI. Every issue lists its own acceptance tests.

## 2. Fixtures

A private workspace package, `@ai-vita/plugboard-fixtures`, provides local servers for tests and E2E:

- `startMcpServer({ auth: "none" | "headers" | "oauth", tools?, headerName?, expectedHeader?, authServer? })`: MCP SDK v2 server over Streamable HTTP with tools that have and lack `readOnlyHint`, a tool whose name has characters outside `[A-Za-z0-9_-]`, and a tool that echoes its input.
- `startAuthServer({ cimd?: boolean, dcr?: boolean, preregistered?: { clientId, clientSecret }[], rotateRefreshTokens?: boolean, accessTokenTtl?, padMetadataBytes? })`: protected-resource and authorization-server metadata, PKCE, an authorization endpoint that approves at once (or via a test hook), token endpoint, single-use rotating refresh tokens with `invalid_grant` on reuse, CIMD document fetching and validation, with a `fetchClientDocument` hook so tests can use an https `baseURL` without TLS, and DCR.
- Helpers to start a fixture MCP server protected by the fixture authorization server.
- `startGitHubFixture({ repos })`: serves the commits API and codeload tarballs for skill installs, used through `config.github.apiUrl` and `codeloadUrl`.
- `startRegistryFixture({ servers })`: serves `/v0.1/servers` for registry search.

Tests run with `dangerouslyAllowPrivateNetwork: true`.

## 3. End-to-end

Playwright against a production build of the example app (`next build && next start` with `PLUGBOARD_E2E=1`, [security.md](security.md) §4), `PLUGBOARD_FAKE_MODEL=1` and fixture servers: sign up, create an organization, add a connector, connect (OAuth, API key, none), set a tool to Block and see it disappear from chat, call an Ask tool and approve it, install a skill and load it, create a token and call a tool through the gateway with an MCP SDK client.

## 4. Owner checks

Some checks need real accounts and cannot run in CI. They are tracked in an issue labelled `needs-owner` and described in `docs/manual-verification.md`:

- Connect Notion and Linear with real accounts in the example and call a tool from chat with a real model.
- Two-process concurrent refresh against a real vendor with rotating refresh tokens (optional; the fixture covers the logic).
- Connect Claude Code (`claude mcp add --transport http plugboard <url> --header "Authorization: Bearer <token>"`) and Cursor to the example's gateway.
- A real sign-in for a sample of curated catalog entries.
