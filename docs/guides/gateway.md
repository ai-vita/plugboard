# MCP gateway

The gateway is an MCP server at `<your app>/api/plugboard/mcp` (`/mcp` under your `basePath`). It gives an outside client, such as Claude Code or Cursor (called Grok Build since November 2026), one URL with every connector that its user can use, so nobody sets up each server in each client. It is part of the handler, so there is nothing to turn on.

## Connect a client

A client signs in with a personal access token. It acts as one user in one organization. Users create theirs with the [`plugboard-access-tokens`](ui.md) component, which shows a token once, together with these snippets.

**Claude Code:**

```sh
claude mcp add --transport http plugboard https://app.example.com/api/plugboard/mcp --header "Authorization: Bearer <token>"
```

**Cursor,** in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "plugboard": {
      "url": "https://app.example.com/api/plugboard/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Any other client** that speaks Streamable HTTP and can send a header works the same way.

A client that accepts only OAuth cannot connect: claude.ai and ChatGPT are among them. That is [planned](../design/gateway.md#7-later-oauth-authorization-server).

## What a client gets

- The tools of each connector that the user can use, named as in the [agent](connectors.md#tool-names), such as `linear_list_issues`. Skills are not included.
- A tool of an account that the user has not connected is listed too, and calling it answers with a request to connect, and a link if you set `connectUrl`.
- Changes to connectors and policy show the next time that the client lists the tools.

## Approvals are up to the client

The gateway cannot stop a call to ask a person. It marks **Ask** tools as destructive (`destructiveHint: true`) and leaves the question to the client, whose user can turn it off. **Block** tools are not listed, and calling one fails.

For a connector where that is not enough, an admin can hide its Ask tools from the gateway: `gatewayAsk: "hide"` in the policy, or the setting on the connector's page.

## Tokens

- Plugboard stores a hash of the token, so a lost one cannot be shown again. Delete it and create another.
- A token never expires unless its user chose an expiry.
- **A token works without `getContext`.** Someone you removed from an organization keeps access through their token until you call [`purge`](host.md#delete-data-mandatory), and someone who lost a role keeps the tokens they have.
- To let only some people create tokens, answer `token.manage` in [`authorize`](host.md#permissions).
- The gateway has no rate limit of its own. If you need one, put it in front of the route.

## Known limits

- Two tools of one connector whose names differ only in a replaced character, such as `a.b` and `a_b`, can be mixed up: when members' accounts see different tools, a call can reach the other one until the client lists the tools again. It still uses the caller's own account and the policy of the tool that is called.
- An upstream call ends after 60 seconds.
- CI tests the gateway with the MCP SDK's own client. Real clients are checked by hand ([manual verification](../manual-verification.md)): Claude Code connects and calls the tools of a real Notion account (2026-12-25). Whether it asks before it calls an Ask tool, and Cursor, are not checked yet.

More: [design/gateway.md](../design/gateway.md).
