# Connectors and tool policy

A **connector** is a remote MCP server that an admin adds to an organization. A **connection** holds the credentials for it. Adding a connector contacts nobody: Plugboard first talks to the server when someone connects.

## Add a connector

| Source | What it is |
|---|---|
| Curated list | 36 servers, such as Notion, Linear, Sentry and Stripe. Each was checked without an account: it answers, and it offers the sign-in that the list says. |
| Registry search | A live search of the [official MCP registry](https://registry.modelcontextprotocol.io). Anyone can publish there, so results are marked unverified. |
| Custom URL | Any https address of a Streamable HTTP MCP server. |

Change the list in `plugboard()`:

```ts
// lib/plugboard-catalog.ts
import type { PlugboardConfig } from "plugboard";

export const catalog: PlugboardConfig["catalog"] = {
  add: [
    {
      id: "acme-crm",
      title: "Acme CRM",
      description: "Customers and deals.",
      url: "https://mcp.acme.example/mcp",
      auth: "oauth",
    },
  ],
  override: { linear: { sharing: "personal" } },
  disable: ["stripe"],
};
```

`registry: { enabled: false }` turns the registry search off. An admin can still add any https URL.

## Sign-in

Plugboard finds out how to sign in when someone connects: a server that answers without credentials needs none; one that answers 401 needs API-key headers if the connector declares them, and OAuth otherwise.

### OAuth

Discovery, PKCE, code exchange and token refresh are done by the official MCP SDK. An authorization server also has to know your app as a client. Plugboard tries, in this order:

1. **A client that you registered** at the vendor: in `clients`, by issuer, or entered by an admin in the UI for one connector.
2. **A Client ID Metadata Document:** Plugboard serves one, and a server that supports it reads it. It needs your app on public https, so it does not work on `http://localhost`.
3. **Dynamic client registration,** where the server offers it.

If the server offers none of these, connecting fails with `client_registration_required`, and the UI asks an admin for a client ID and secret. In the curated list, Asana, Box, GitHub and HubSpot need a registered client. The redirect URL to register is your `baseURL`, your `basePath` and `/oauth/callback`, for example `https://app.example.com/api/plugboard/oauth/callback`.

Some vendors offer registration and then accept only apps that they have approved; Figma is reported to be one. Connecting then fails with `upstream_error`, and the UI does not ask for a client. Register one at the vendor and add it to `clients`:

```ts
// lib/plugboard-clients.ts
import type { PlugboardConfig } from "plugboard";

export const clients: PlugboardConfig["clients"] = {
  "https://auth.acme.example": {
    clientId: process.env.ACME_CLIENT_ID!,
    clientSecret: process.env.ACME_CLIENT_SECRET!,
  },
};
```

The key is the issuer that the server announces: `issuer` in its authorization server metadata. The error `client_registration_required` names it too.

### API keys

A connector declares the headers that its server needs, for example `Authorization` with the value `Bearer {api_key}`. Connecting asks for `api_key`, tries it, and stores it only if the server accepts it. The key goes only to the origin of the connector's URL.

Members can read a declaration, so never put a key in one, or in the URL.

A connector that declares headers never uses OAuth, even when all of its headers are optional. To use OAuth, remove the declarations.

## Shared and personal connections

- **Shared:** an admin connects once, and every member uses that account. Runs without a user, such as scheduled ones, can use only this kind.
- **Personal:** a member connects their own account, which is used only in that member's runs. It wins over the shared one.

Each connector allows one kind or both. To rule one out for the whole app, set `connectionModes: { personal: false }` or `{ shared: false }`.

When a member has not connected yet, the agent still sees the tools of a personal connector, once anyone has connected it. A call then fails with a request to connect, and a link if you set `connectUrl`.

Disconnecting deletes the credentials in your database. It does not revoke access at the vendor: a user does that in their account there.

## Tool policy

An admin sets a tier for each tool, or one default for the connector:

| Tier | In your agent | Through the [gateway](gateway.md) |
|---|---|---|
| **Allow** | runs | runs |
| **Ask** | waits for a person to approve each call | listed as destructive, and the client is trusted to ask; an admin can hide these tools instead |
| **Block** | not offered | not offered |

Without a setting, a tool that its server calls read-only is Allow and every other tool is Ask. That hint comes from the server and nobody verifies it, so set the tiers yourself for a server that you do not trust.

## Tool names

An agent sees a tool as `<slug>_<tool>`, such as `linear_list_issues`. The slug is the connector's short name in the organization. Characters other than letters, digits, `_` and `-` become `_`, and a name over 64 characters is cut and gets a short hash.

## Known limits

- Some servers answer 403 or a 5xx status to the first message of the newest MCP protocol version. They connect in the UI and work through the gateway, but fail in the TanStack harness: the agent sees their tools and every call fails. The server's log line is `[plugboard] could not list the tools`. `@tanstack/ai-mcp` 1.5 has no setting for it ([design/runtime.md](../design/runtime.md) §2).
- CI connects to test servers, not to vendors. Real accounts are checked by hand ([manual verification](../manual-verification.md)), so expect surprises with a vendor's sign-in and please report them.
- The protocol's local stdio servers, OpenAPI and GraphQL are not supported.

More: [design/catalog.md](../design/catalog.md), [auth.md](../design/auth.md) and [connections.md](../design/connections.md).
