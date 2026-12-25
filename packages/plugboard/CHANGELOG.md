# plugboard

## 0.1.0

The first release with an API. Start with the [quickstart](https://github.com/ai-vita/plugboard#quickstart); the versions before it were placeholders.

### What it does

- **Connectors:** remote MCP servers from a curated catalog, the official MCP registry or a URL, connected with OAuth, an API key or no sign-in, for the organization or for one member. Credentials are encrypted, and an admin sets each tool to Allow, Ask or Block.
- **Skills:** [Agent Skills](https://agentskills.io) installed from GitHub, uploaded as a zip or written in the app.
- **TanStack AI:** a plugin that gives an agent its organization's connectors and skills.
- **MCP gateway:** one URL with personal access tokens for Claude Code, Cursor and other clients.
- **For your app:** a Drizzle store for Postgres, MySQL and TiDB, React hooks, and shadcn components.

### Good to know

- The TanStack AI plugin needs harness 0.10; 0.9 is not supported. Install the versions that the [agent guide](https://github.com/ai-vita/plugboard/blob/main/docs/guides/agent.md#install) names, because each release of `@tanstack/ai-mcp` and `@tanstack/ai-skills` accepts one minor version of the harness. ([#76](https://github.com/ai-vita/plugboard/issues/76))
- A server that refuses the newest MCP protocol works in the agent through the 2025 one. If it never answers the question about the protocol, a turn that has to connect takes about 4 seconds longer. ([#78](https://github.com/ai-vita/plugboard/issues/78))
- When a vendor's authorization server does not let Plugboard register itself as an OAuth client, connecting fails with `client_registration_required`, and the connect button asks an admin for a client ID and secret. ([#77](https://github.com/ai-vita/plugboard/issues/77))
- The tests run against test servers. Signing in at real vendors, Claude Code and Cursor on the gateway, and skills with a real model are not checked by hand yet, so please [report](https://github.com/ai-vita/plugboard/issues) what surprises you.
- Before 1.0, a minor version can hold a breaking change. This file says so when one does.
