# Security

Plugboard keeps your users' credentials for other services in your database, encrypted with a key that only your app has. This page says what it does with them, and what is left to you.

## What stays your job

- **The secret.** Whoever has it and your database can read every credential.
- **`getContext`.** Plugboard trusts the user, organization and role that it returns.
- **`purge`.** Without it, removed people keep [gateway access](gateway.md#tokens).
- **Which servers and skills to trust.** A connector's server sees what the agent sends it, and its answers go to the model, as does the text of a skill. Either can try to steer the agent. Tiers limit what a steered agent can do: keep tools that change or send things at Ask.
- **Rate limits** on your routes.

## Keys

Credentials are encrypted with AES-256-GCM. The key is derived from `secret`, and each value is bound to its row, so it cannot be moved to another one.

- Use at least 32 random bytes: `openssl rand -base64 32`. A shorter secret is refused.
- Keep it in a secret manager, apart from database backups.
- If you lose it, the credentials are lost too. First set `client` to `NULL` in `pb_connector` where it has a value: until then, an admin's connector pages fail with a 500. Then everyone disconnects and connects again, and an admin enters the OAuth clients again. Until that is done, tool calls that need an old value fail with a general error, and the log has the reason.

**To rotate,** pass both, the new one first:

```ts
secret: [process.env.PLUGBOARD_SECRET!, process.env.PLUGBOARD_SECRET_OLD!],
```

New values use the first secret, and old ones can still be read with the second. A connection is encrypted again only when its credentials change, by a token refresh or a new connect, and an OAuth client only when an admin enters it again. There is no script yet that rewrites all of them. So keep the old secret until all of them have changed. Dropping it earlier breaks the rest: one old OAuth client is enough to make the list of connectors fail for admins.

Every encrypted value starts with `pb1.` and the id of its key. To see what is left, compare the start of `secrets` in `pb_connection` and of `client` in `pb_connector` with that of a value you have just saved.

If the secret leaked, rotating is not enough: revoke the access at the vendors.

## What is stored

| Data | How |
|---|---|
| OAuth tokens, client secrets and API keys | encrypted; never in an API response, a log, the browser or the model's context |
| Gateway tokens | SHA-256 hash and the first 12 characters |
| A connector's settings, tool list, policy and account label; skill files | not encrypted by Plugboard |
| Tool calls | not stored; [`onToolCall`](agent.md#log-tool-calls) gives them to you |

## Requests to other servers

An admin can enter any URL, and servers name further URLs, so every such request goes through one checked `fetch`:

- https only, and only to public addresses: private, loopback, link-local and cloud-metadata addresses are refused.
- The address is resolved once and the connection uses exactly that one, so a DNS answer that changes in between has no effect.
- Each redirect is checked again. Credentials are not sent on to another origin.
- Connecting and waiting for an answer have time limits, and what Plugboard reads into memory from OAuth servers, the registry and GitHub has size limits. The answer of an MCP server has no size limit.

`dangerouslyAllowPrivateNetwork` turns the address checks off for tests, and `plugboard()` refuses to start with it when `NODE_ENV` is `production`. An MCP server inside your private network is therefore not supported.

## Requests from browsers

- A changing request must come from your own origin (`Origin` or `Sec-Fetch-Site`).
- A vendor's sign-in is bound to the browser that started it, by an encrypted cookie that lasts ten minutes, and the user and organization must still be the same at the end.
- Files of a skill are sent as downloads and never shown as a page of your site, because a skill can contain HTML.

More: [design/security.md](../design/security.md) and [design/auth.md](../design/auth.md).
