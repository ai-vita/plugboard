# Plugboard design

**Status:** v1 design, 2026-12-23. This folder is the single source of truth for Plugboard. Issues cite the files and sections they implement. When an implementation finds the design wrong or incomplete, the same pull request fixes the design and says so in its description.

**How to read it:** read this page, then only the files your issue cites. Each file stands on its own and links to what it depends on. References look like `auth.md §1.2` (file and section).

**Conventions:** "must" is a requirement that an issue's tests check. "Should" is the default that an implementer may change with a reason in the PR. Section numbers are stable within a file; add new sections at the end of a file instead of renumbering.

## 1. Summary

Plugboard is an open-source npm package that a web application embeds to manage two kinds of agent capability:

- **Connectors:** remote MCP servers (Notion, Linear, Atlassian, …) that an organization installs, with OAuth or API-key authentication, encrypted credential storage and per-tool policy.
- **Skills:** [Agent Skills](https://agentskills.io) packages (a `SKILL.md` plus files) installed from GitHub, uploaded as a zip or written in the UI.

It works like Better Auth: one package with subpath exports, about fifteen lines of host code, the host's own users and organizations, and tables in the host's own database. Credentials never leave the host.

Plugboard is the **management plane**: catalog, connections, OAuth, credential custody, tool policy, skill management and UI. The **runtime plane** reuses existing libraries:

- The official MCP TypeScript SDK v2 (`@modelcontextprotocol/client`, `@modelcontextprotocol/server`) for the protocol, OAuth discovery, PKCE, token exchange and refresh, and for the gateway server.
- TanStack AI (`@tanstack/ai-mcp`, `@tanstack/ai-skills`, `@tanstack/ai-harness`) to give tools and skills to an agent.

Two entry points share one core:

- A **TanStack harness plugin** gives each agent run the connectors and skills of that run's organization and user.
- An **aggregated MCP gateway** gives external clients (Claude Code, Cursor) one URL with every connector the user can use.

Scope limits: remote Streamable HTTP MCP servers only; no local stdio servers; no OpenAPI, GraphQL or prebuilt actions.

The open-source edition is the package, a shadcn UI registry and a Next.js example. The hosted edition is Vita, which embeds the package ([vita.md](vita.md)).

## 2. Goals and non-goals

### 2.1 Goals (v1)

- **Catalog:** a curated list of about 30 official remote MCP servers, live search of the official MCP registry (marked unverified), and custom URLs.
- **Connections:** organization-shared and personal connections; authentication by none, API-key headers or OAuth; encrypted storage; disconnect.
- **Tool policy:** each tool is Allow, Ask (needs human approval before each call) or Block.
- **Skills:** install from GitHub (skills.sh is used for search only), upload a zip, write and edit in the UI; organization and personal scopes.
- **Runtime:** the harness plugin and the MCP gateway, authenticated with personal access tokens.
- **Example:** a Next.js app where a user signs up, creates an organization, connects a server, installs a skill, uses both in a chat, and connects Claude Code through the gateway.

### 2.2 Non-goals (v1)

- Local stdio MCP servers, MCP servers running in a sandbox, OpenAPI/GraphQL/Composio-style connectors.
- User accounts, organizations and sign-in: these belong to the host.
- The agent loop (TanStack AI's job) and the approval UI (the host's job; the example app shows one).
- An OAuth 2.1 authorization server for the gateway, needed by OAuth-only clients such as claude.ai and ChatGPT ([gateway.md](gateway.md) §7 keeps room for it).
- Storing tool-call audit records: Plugboard calls an `onToolCall` hook and the host stores what it wants.
- Edge runtimes: the SSRF protection needs Node's DNS and undici, so Plugboard supports the Node runtime only.

- Through the gateway, Ask relies on the client's own confirmation, or the admin hides Ask tools there ([gateway.md](gateway.md) §4).

## 3. Concepts

| Term | Meaning |
|---|---|
| Host | The web application that embeds Plugboard and owns users, organizations, sign-in and the database |
| Connector | A remote MCP server installed in an organization (`pb_connector`) |
| Connection | Credentials for a connector: the organization's shared one, or a member's personal one (`pb_connection`) |
| Tier | Allow, Ask or Block for one tool |
| Skill | An Agent Skills package, organization-wide or personal |
| Runtime | `caps.runtime`: the connections, tools and policy for one run of an organization and user |
| Gateway | The MCP endpoint for external clients, authenticated with personal access tokens |

## 4. Map

| File | Read it for |
|---|---|
| [landscape.md](landscape.md) | Why Plugboard exists; competitors and what we borrow |
| [integration.md](integration.md) | Package exports, quickstart, configuration, host context, permissions, storage, purge, deployment |
| [contracts.md](contracts.md) | Shared types, API views, errors, tool names, the `Store` interface, modules and stub files |
| [data-model.md](data-model.md) | The five tables, column by column |
| [catalog.md](catalog.md) | Curated catalog, check script, registry search, installing connectors, auth detection |
| [auth.md](auth.md) | OAuth connect flow, client identity, flow cookie, provider modes, API-key headers, encryption, refresh and concurrency |
| [connections.md](connections.md) | Shared and personal connections, resolution, tool cache, tool policy |
| [security.md](security.md) | Checked fetch, vendored code, CSRF, body limits, serving skill files, the private-network test flag |
| [runtime.md](runtime.md) | `caps.runtime`, client caches, the TanStack harness plugin, approvals, `onToolCall` |
| [gateway.md](gateway.md) | The MCP gateway |
| [skills.md](skills.md) | Skill format, scopes, sources, storage, updates, limits, runtime |
| [http-api.md](http-api.md) | Route table and `caps.api` names |
| [client.md](client.md) | React hooks and shadcn registry components |
| [example.md](example.md) | The Next.js example app |
| [testing.md](testing.md) | Unit tests, fixtures, E2E, owner checks |
| [repository.md](repository.md) | Repository layout, tooling, dependencies |
| [vita.md](vita.md) | How Vita, the hosted edition, embeds Plugboard |
| [later.md](later.md) | Deferred work and risks |
| [decisions.md](decisions.md) | Decisions with dates |
| [references.md](references.md) | References and licensing rules for contributors |
