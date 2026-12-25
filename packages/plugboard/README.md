# plugboard

Give the AI agent in your app your users' tools and knowledge: remote MCP servers, connected with OAuth or an API key, and [Agent Skills](https://agentskills.io). You embed it in your web app: your users and organizations, your database, your UI. It also has an MCP gateway for clients such as Claude Code.

**Status: early.** Before 1.0, a minor version can hold a breaking change; the [changelog](https://github.com/ai-vita/plugboard/blob/main/packages/plugboard/CHANGELOG.md) says so.

- [Quickstart](https://github.com/ai-vita/plugboard#quickstart)
- [Guides](https://github.com/ai-vita/plugboard#guides)
- [Example app](https://github.com/ai-vita/plugboard/tree/main/examples/nextjs)

| Import | Contents |
|---|---|
| `plugboard` | `plugboard()`, types and errors |
| `plugboard/drizzle` | tables and store for Postgres, MySQL and TiDB |
| `plugboard/react` | React hooks |
| `plugboard/tanstack-ai` | the TanStack AI harness plugin |

MIT licensed. It includes code from [Executor](https://github.com/UsefulSoftwareCo/executor) (MIT), see [the notices](https://github.com/ai-vita/plugboard/blob/main/THIRD_PARTY_NOTICES.md).
