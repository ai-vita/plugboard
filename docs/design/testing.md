# Testing

## 1. Unit and integration tests

Vitest. The core is tested against the in-memory store; the Drizzle store against PGlite and a MySQL service container in CI. Every issue lists its own acceptance tests.

Hooks and registry items are tested with React Testing Library in jsdom against a mock API built from the route table (`src/react/testing/mock-api.ts`), which records every request the table does not allow, so a test fails when the client and the routes drift apart. Registry item tests sit next to the item (`registry/registry/plugboard/<item>/<item>.test.tsx`, run by `pnpm test`) and resolve what a shadcn host provides the way the host would: `plugboard/react` to the package source, and `@/components/ui/*` and `@/lib/utils` to the example app's shadcn primitives, the reference host ([example.md](example.md)). An item that needs a primitive the example lacks adds it to the example with `shadcn add`.

## 2. Fixtures

A private workspace package, `@ai-vita/plugboard-fixtures` (`packages/fixtures`), provides local servers for tests and E2E. Each listens on `127.0.0.1` with a random port (the GitHub and registry fixtures also take a fixed one) and has `close()`:

- `startMcpServer({ auth: "none" | "headers" | "oauth", tools?, headerName?, expectedHeader?, authServer? })`: MCP SDK v2 server over Streamable HTTP at `${url}/mcp`, with tools that have and lack `readOnlyHint`, a tool whose name has a character outside `[A-Za-z0-9_-]` (`notes.search`), and `echo`; `tools` replaces `defaultTools`, and `toolCalls` records every call. In `headers` mode a missing or wrong header (default `X-API-Key: test-api-key`) answers 401 without a Bearer challenge. In `oauth` mode the MCP server, as the resource server, serves the RFC 9728 protected-resource metadata and the `WWW-Authenticate` challenge, and accepts only tokens from its authorization server issued for its URL (RFC 8707). `authServer` is a running `startAuthServer` or options for one that the MCP server starts and closes with itself, so one call starts a protected server.
- `startAuthServer({ cimd?: boolean, dcr?: boolean, refuseRegistration?: number, preregistered?: { clientId, clientSecret?, redirectUris? }[], rotateRefreshTokens?: boolean, revokeFamilyOnReuse?: boolean, issueRefreshTokens?: boolean, issParameter?: boolean, accessTokenTtl?, fetchClientDocument?, padMetadataBytes?, onAuthorize?, onTokenRequest?, extraTokenFields? })`: RFC 8414 metadata advertising CIMD and DCR per option (both on by default), PKCE (S256 only), an authorization endpoint that approves at once unless the `onAuthorize` hook returns an error such as `access_denied` (replaceable on the handle), `iss` in every redirect, token endpoint, single-use rotating refresh tokens with `invalid_grant` on reuse, CIMD document fetching and validation, with a `fetchClientDocument` hook so tests can use an https `baseURL` without TLS, and DCR. Options make it behave like stricter or plainer vendors: `refuseRegistration` answers every registration with this HTTP status while the metadata still advertises the endpoint (replaceable on the handle), `revokeFamilyOnReuse` revokes every token of an authorization when a rotated refresh token is reused (RFC 9700 §4.14.2; off by default), `issueRefreshTokens: false` issues none, and `issParameter: false` leaves out RFC 9207's `iss`. Test controls: `onTokenRequest` (awaited before a token request is checked, to hold one request while another runs; replaceable on the handle), `expireAccessTokens()`, `revokeTokens()`, `clients` and `tokenRequests`. `followAuthorization(url)` plays the browser and returns the redirect target with `code` (or `error`), `state` and `iss`.
- `startGitHubFixture({ repos, port? })`: serves the commits API and codeload tarballs for skill installs, used through `config.github.apiUrl` and `codeloadUrl` (the handle's `apiUrl` and `codeloadUrl`). Tarballs have GitHub's layout (pax global header, `<name>-<commit>/` top directory); `setRef` moves a ref to a new commit, and files with `rawPath`, symlinks, hard links, devices and FIFOs build hostile archives, and paths too long for ustar go in pax headers. `tar` and `tarGz` are exported for other archive tests, and `zip` writes zips, with unsafe paths, links (`ZIP_SYMLINK`) and forged sizes and checksums.
- `startRegistryFixture({ servers, port? })`: serves `/v0.1/servers` for registry search in the registry's response shape, with search, `version=latest` and cursor paging.

Tests run with `dangerouslyAllowPrivateNetwork: true`.

## 3. End-to-end

Playwright against a production build of the example app (`next build && next start` with `PLUGBOARD_E2E=1`, [security.md](security.md) §4), `PLUGBOARD_FAKE_MODEL=1` and fixture servers: sign up, create an organization, add a connector, connect (OAuth, API key, none), set a tool to Block and see it disappear from chat, call an Ask tool and approve it, install a skill and load it, create a token and call a tool through the gateway with an MCP SDK client.

## 4. Owner checks

Some checks need real accounts and cannot run in CI. They are tracked in an issue labelled `needs-owner` and described in `docs/manual-verification.md`:

- Connect Notion and Linear with real accounts in the example and call a tool from chat with a real model.
- Two-process concurrent refresh against a real vendor with rotating refresh tokens (optional; the fixture covers the logic).
- Load a skill and one of its files in chat with a real model, and search skills.sh and install a result.
- Connect Claude Code (`claude mcp add --transport http plugboard <url> --header "Authorization: Bearer <token>"`) and Cursor to the example's gateway.
- A real sign-in for a sample of curated catalog entries.

## 5. Quickstart check

`pnpm quickstart:check` (`scripts/quickstart/check.ts`, in a CI job together with the dry run of a release) proves the documentation from outside the workspace. It packs the package, or takes the tarball of a release (`--package <tarball>`, as CI and the Release workflow do, [repository.md](repository.md#releases)), makes a new app with `create-next-app`, installs the tarball with npm, and adds what a host has already (`scripts/quickstart/app`: a Postgres database, the sign-in route and a scripted model; Better Auth's configuration is the one in `docs/guides/host.md`). Then it writes every code block of `README.md` and `docs/guides/` whose first line is a path (`// lib/plugboard.ts`) to that path, installs the registry items with `shadcn add`, runs the migrations and `next build`, and calls the running app: the catalog without a session, with one and after the membership ended; the connectors page; a turn of the agent, which must be offered a skill; a connector as an owner and as another role; the purge of a deleted organization.

- A block without a path is not checked, so prefer blocks that are whole files. Two pages cannot have the same path.
- Versions are those of the workspace's lockfile, so a release of Next.js or Better Auth does not break an unrelated pull request. Their own dependencies are not locked.
- It needs `DATABASE_URL` (an empty Postgres database) and network access to npm and ui.shadcn.com. `--without-ui` leaves out the registry items and the `.tsx` blocks.
