# Comparison

Plugboard is for a team that builds a web app with an agent in it and wants the app's own users to connect their tools. If that is not you, something else probably fits better. Checked in December 2026; projects change, so look at theirs too.

| If you want… | Look at | How Plugboard differs |
|---|---|---|
| One MCP URL for the people in your company | Gateways that you run as a service, some with single sign-on and audit logs, partly in paid editions: [Metorial](https://github.com/metorial/metorial), [Coral](https://github.com/withcoral/coral), [Obot](https://github.com/obot-platform/obot), [MCPHub](https://github.com/samanhappy/mcphub), [MetaMCP](https://github.com/metatool-ai/metamcp) | It is a library inside your app. It uses your sign-in and organizations and has none of its own. Its [gateway](gateway.md) is an extra for your users, and those products do more there. |
| Many ready-made integrations, also for services without an MCP server | Integration platforms: Composio, Pipedream Connect, Arcade, [Nango](https://github.com/NangoHQ/nango) | It connects only to remote MCP servers, and builds no integrations. Credentials stay in your database, with no other service in between. |
| Your own agent to use a few MCP servers that you choose | A client library: [`@tanstack/ai-mcp`](https://tanstack.com/ai), the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk), Mastra's or the AI SDK's MCP client | It adds what a multi-tenant product needs around a client: organizations, stored credentials, a catalog, policy, skills and UI. For one fixed server, you don't need it. |

## Choose something else if you need

- MCP servers that run locally over stdio, or in a sandbox
- a host that is not JavaScript on Node.js, or an edge runtime
- a database other than Postgres, MySQL or TiDB, unless you write a store
- a stored audit log, or SSO of its own
- claude.ai or ChatGPT as gateway clients today
- a stable 1.0: Plugboard is new, and its API can still change

## Licenses

Plugboard is MIT. Some of the projects above are open source and others publish their source under licenses that limit competing or hosted use, such as the Functional Source License (Metorial) and the Elastic License (Nango). Read them before you build on one.

More, with what Plugboard took from others: [design/landscape.md](../design/landscape.md).
