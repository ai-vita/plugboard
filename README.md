# Plugboard

Give the AI agent in your app your users' tools and knowledge: remote MCP servers such as Notion or Linear, connected with OAuth or an API key, and [Agent Skills](https://agentskills.io). Plugboard is an MIT-licensed npm package that you embed in your web app, like an auth library: your users and organizations, your database, your UI. No other service holds your users' credentials.

> **Status:** early. 0.1.0 is the first version with an API; if npm still gives you 0.0.x, it is not published yet. Before 1.0, a minor version can hold a breaking change, and the [changelog](packages/plugboard/CHANGELOG.md) says so. To look around first, run the [example app](examples/nextjs/README.md): `pnpm install && pnpm dev`.

- **Connectors:** 36 curated remote MCP servers, search in the official MCP registry, and any https URL. The organization shares one connection, or each member connects their own account. Credentials are encrypted.
- **Tool policy:** an admin sets each tool to Allow, Ask (a person approves each call) or Block.
- **Skills:** install from GitHub, upload a zip, or write them in the app, for the organization or for one member.
- **Two ways to use them:** a plugin for the [TanStack AI](https://tanstack.com/ai) harness, and an MCP gateway that gives Claude Code, Cursor and other clients one URL.
- **UI:** React hooks, and shadcn components that you copy into your app.

Plugboard supports remote Streamable HTTP MCP servers, not local stdio ones. It runs on Node.js 22.12 or newer, not on edge runtimes.

## Quickstart

You need a Next.js app with sign-in and organizations, and [Drizzle](https://orm.drizzle.team) on Postgres. The code below uses [Better Auth](https://www.better-auth.com) with its organization plugin, exported as `auth` from `lib/auth.ts`, and the database as `db` from `lib/db.ts`. For another framework, another way to sign in or MySQL, see [Host contract](docs/guides/host.md).

**1. Install** the package, and set two variables:

```sh
npm install plugboard
```

```sh
# .env.local
APP_URL=http://localhost:3000
PLUGBOARD_SECRET=   # the output of: openssl rand -base64 32
```

**2. Add the tables** to a file that `schema` in your `drizzle.config.ts` covers, then run `npx drizzle-kit generate` and `npx drizzle-kit migrate`:

```ts
// lib/plugboard-schema.ts
export { pgAccessToken, pgConnection, pgConnector, pgSkill, pgSkillFile } from "plugboard/drizzle";
```

**3. Tell Plugboard who is calling:**

```ts
// lib/plugboard.ts
import { type Caps, plugboard } from "plugboard";
import { drizzleStore } from "plugboard/drizzle";
import { auth } from "./auth";
import { db } from "./db";

export const caps: Caps = plugboard({
  baseURL: process.env.APP_URL!,
  secret: process.env.PLUGBOARD_SECRET!,
  store: drizzleStore(db, { dialect: "pg" }),
  async getContext(req) {
    const session = await auth.api.getSession({ headers: req.headers });
    const orgId = session?.session.activeOrganizationId;
    if (!orgId) return null;
    // Rejects when the user is no longer a member of the session's organization.
    const member = await auth.api.getActiveMember({ headers: req.headers }).catch(() => null);
    if (!member) return null;
    const admin = member.role.split(",").some((role) => role === "owner" || role === "admin");
    return { userId: session.user.id, orgId, role: admin ? "admin" : "member" };
  },
});
```

**4. Serve it:**

```ts
// app/api/plugboard/[...all]/route.ts
import { caps } from "@/lib/plugboard";

export const { GET, POST, PUT, PATCH, DELETE } = caps.handlers;
```

Start the app, sign in, choose an organization and open `/api/plugboard/catalog`: it lists the servers that an admin can add.

**Before real users:** delete Plugboard's data when an organization, a member or a user is deleted. Plugboard cannot see that by itself; [it takes one call](docs/guides/host.md#delete-data-mandatory).

**Next:** [add the UI](docs/guides/ui.md), [give the tools to your agent](docs/guides/agent.md), or [connect Claude Code](docs/guides/gateway.md).

CI follows these steps in a new Next.js app, and builds the code of the guides in it ([`scripts/quickstart`](scripts/quickstart/check.ts)).

## Guides

| Guide | Read it for |
|---|---|
| [Host contract](docs/guides/host.md) | What your app gives Plugboard: the caller, permissions, tables, deleting data; every option |
| [Connectors and tool policy](docs/guides/connectors.md) | Adding servers, OAuth and API keys, shared and personal connections, Allow, Ask and Block |
| [Skills](docs/guides/skills.md) | Installing and writing skills, updates, limits, your own file storage |
| [Agent](docs/guides/agent.md) | The TanStack AI plugin, approvals, the connect prompt, logging calls, other agent libraries |
| [MCP gateway](docs/guides/gateway.md) | Access tokens, Claude Code and Cursor, what the gateway cannot do |
| [UI components](docs/guides/ui.md) | The shadcn registry and the React hooks |
| [Deployment](docs/guides/deployment.md) | Long-running and serverless hosts, https, build-time variables |
| [Security](docs/guides/security.md) | Keys and rotation, SSRF, what is stored, what stays your job |
| [Comparison](docs/guides/comparison.md) | Plugboard next to MCP gateways, integration platforms and client libraries |

The [design](docs/design/README.md) is the full specification, with the [HTTP API](docs/design/http-api.md).

## Contributing

Start with [AGENTS.md](AGENTS.md), which is for people too.

## License

[MIT](LICENSE). Code from other projects is listed with its license in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
