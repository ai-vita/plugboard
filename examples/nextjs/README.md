# Plugboard example app

A Next.js host app for Plugboard: Better Auth (email and password, organizations), Drizzle on PGlite, and a TanStack AI chat. It runs with no other services. The design is in [`docs/design/example.md`](../../docs/design/example.md).

## Run it

From the repository root:

```sh
corepack enable
pnpm install
pnpm dev
```

Open http://localhost:3000, sign up, create an organization, and chat. Data is kept in `examples/nextjs/.data/`; delete that folder to start over.

## Model

Without configuration, the chat uses a scripted model:

- `/call <tool> <json args>` calls a tool (once connectors exist)
- `/skill <name>` loads a skill (once skills exist)
- anything else is echoed back

To use a real model, copy `.env.example` to `.env.local` and set `PLUGBOARD_MODEL` (`anthropic:<model>` or `openai:<model>`) and the provider's API key. `PLUGBOARD_FAKE_MODEL=1` forces the scripted model.

## Production build

`pnpm build` and `pnpm start` in this folder: the migrations (`drizzle/`) and the data folder are found from the working directory. `next start` needs `BETTER_AUTH_SECRET` (at least 32 random characters) and `BETTER_AUTH_URL`.

## Tests

- `pnpm test`: unit tests
- `pnpm e2e`: Playwright against a production build on port 3100. Install the browser once with `pnpm exec playwright install chromium`.

## Connectors on http://localhost

Local http means no Client ID Metadata Document (CIMD): an MCP server that needs OAuth is connected with Dynamic Client Registration or a pre-registered client instead.
