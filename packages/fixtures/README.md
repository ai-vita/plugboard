# @ai-vita/plugboard-fixtures

Private workspace package (never published) with local servers that Plugboard's tests and E2E use instead of real vendors. The behaviour is specified in [docs/design/testing.md](../../docs/design/testing.md) §2.

Every server listens on `127.0.0.1` with a random port and has `close()`.

- `startMcpServer`: an MCP SDK v2 server over Streamable HTTP at `${url}/mcp`, with no auth, an API-key header, or OAuth through `startAuthServer`.
- `startAuthServer`: an OAuth authorization server with PKCE, CIMD, DCR, pre-registered clients and rotating refresh tokens.
- `startGitHubFixture`: the commits API and codeload tarballs used for skill installs.
- `startRegistryFixture`: the official MCP registry's `/v0.1/servers`.

Clients of these servers must set `dangerouslyAllowPrivateNetwork: true`.
