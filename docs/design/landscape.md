# Landscape

Read on 2026-12-23. Plugboard's position: no MIT-licensed, embeddable, multi-tenant layer with UI exists for remote MCP connectors and skills. The closest projects are standalone gateways or platforms, or client libraries that manage one connection.

| Project | License | Shape | Difference from Plugboard |
|---|---|---|---|
| Kortix CompanyOS | Elastic 2.0 | Whole platform (sessions, sandboxes, channels, connectors) | Connectors are a part of the platform, mixed with Composio and OpenAPI. The license forbids offering it as a hosted service. Design reference only; never copy code. |
| Metorial | FSL-1.1 (Apache after two years) | Standalone MCP gateway with identity layer and skills | Closest competitor, but a separate service with its own SSO and RBAC. FSL is not OSI open source. |
| Executor | MIT | Standalone product with its own identity, database and UI | Packages are private and built on Effect/workerd. Four small files are worth vendoring ([security.md](security.md) §1). |
| MCPHub, ContextForge, Obot, MCPJungle, ToolHive, MetaMCP | Apache/MIT/MPL | Self-hosted gateways | Separate services, mostly Go or Python, for companies controlling employees' MCP use, not for embedding in a product. |
| TanStack `@tanstack/ai-mcp` | MIT | Runtime MCP client with browser OAuth and pluggable token storage | Handles one connection. No CIMD, `state` check, issuer-bound pre-registered clients or race-safe invalidation; no organizations, catalog, policy or UI. Plugboard uses it and contributes general fixes upstream ([decisions.md](decisions.md), D3). |
| mcp-use, Mastra MCPClient, AI SDK MCP, Cloudflare Agents SDK | MIT/Apache | Client libraries | Manage connections, not multi-tenant custody. |
| Composio, Smithery Connect, Pipedream Connect, Arcade, Klavis | Closed, hosted | Integration platforms | Credentials are held by a third party. |
| LibreChat | MIT | Chat app with per-user MCP OAuth | Not a competitor; the best reference code to read. |
| Open Connector (OOMOL) | Modified Apache 2.0 (no hosted connector service); ≤ v1.9.4 plain Apache | Standalone gateway with an embeddable headless runtime | Most similar architecture (MCP gateway with an OAuth server, encrypted credentials, scoped tenants). Its core is 1,800+ prebuilt actions; remote MCP is a side feature without CIMD; it has its own storage and tenancy and no skills. Reference only. |
| Coral | Apache 2.0 core; `ee/` is commercial | Rust standalone gateway (desktop app or team server) | Gives a team's coding agents one MCP URL, with code-mode custom tools and Allow/Ask/Block policy. One organization per deployment, so it cannot be embedded in a multi-tenant product. Stronger than our gateway for "one URL for a team"; our gateway stays a by-product entry. |

What Plugboard borrows:

- From Coral: three-tier tool policy; tools of an unconnected personal connection stay listed and the call asks the user to connect.
- From Open Connector: the tenant is fixed when an authorization starts and the callback cannot change it; later, a discovery-tool surface for gateways with many tools ([later.md](later.md) §1).
- From Executor: SSRF helpers, the `WWW-Authenticate` parser and tool-name suggestions ([security.md](security.md) §1).

Main risk: TanStack AI moving into this layer. Answer: complement it (Plugboard owns organizations, catalog, policy, skill management and UI) and contribute general OAuth fixes upstream.
