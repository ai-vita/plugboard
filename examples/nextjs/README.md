# Plugboard example app

A Next.js host app for Plugboard: Better Auth (email and password, organizations), Drizzle on PGlite, Plugboard, and a TanStack AI chat with the organization's connectors and skills. It runs with no other services. The design is in [`docs/design/example.md`](../../docs/design/example.md).

## Run it

From the repository root:

```sh
corepack enable
pnpm install
pnpm dev
```

Open http://localhost:3000, sign up, create an organization, add a connector or a skill, and chat. Data is kept in `examples/nextjs/.data/`; delete that folder to start over.

## Model

Without configuration, the chat uses a scripted model:

- `/call <tool> <json args>` calls a tool, for example `/call linear_list_issues {}`; the connector's page shows the start of its tool names
- `/skill <name>` loads a skill
- anything else is echoed back

To use a real model, copy `.env.example` to `.env.local` and set `PLUGBOARD_MODEL` (`anthropic:<model>` or `openai:<model>`) and the provider's API key. `PLUGBOARD_FAKE_MODEL=1` forces the scripted model.

## Use it from Claude Code or Cursor

The app is also an MCP server, at `/api/plugboard/mcp`: one URL with the tools of every connector that you can use. A client signs in with an access token, which acts as you in one organization.

1. Open **Access tokens**, enter a name and press **Create token**. The page shows the token once, inside the command and the configuration of the next step.
2. Add the server to your client:
   - **Claude Code:** run the command in the folder of your project, or with `--scope user` to have the tools in every project:

     ```sh
     claude mcp add --transport http plugboard http://localhost:3000/api/plugboard/mcp --header "Authorization: Bearer <token>"
     ```

     In Claude Code, `/mcp` then lists `plugboard` as connected.
   - **Cursor** (called Grok Build since November 2026): add the server to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in one project, which you should not commit with a token in it:

     ```json
     {
       "mcpServers": {
         "plugboard": {
           "url": "http://localhost:3000/api/plugboard/mcp",
           "headers": { "Authorization": "Bearer <token>" }
         }
       }
     }
     ```

     **Customize** in the sidebar then lists `plugboard`.
3. Ask for something that needs a connector. The tools have the names that the chat uses, such as `linear_list_issues`. The gateway cannot ask for an approval itself, so it marks Ask tools as destructive and leaves the question to the client; a blocked tool is not offered.

To end a client's access, delete its token. To give it a new one, also after the old one expired, run `claude mcp remove plugboard` before the new command, because Claude Code keeps the old entry otherwise; in Cursor, replace the entry in `mcp.json`. The app must be running while a client uses it.

## How Plugboard is wired in

- `src/lib/plugboard.ts`: the configuration, with users, organizations and roles from Better Auth
- `src/app/api/plugboard/[...path]/route.ts`: the HTTP handler
- `src/lib/schema.ts`: Plugboard's tables, in this app's migrations
- `src/lib/auth.ts`: deletes Plugboard's data of a deleted organization or a removed member
- `src/lib/harness.ts`: `plugboardPlugin`, which gives each chat turn the connectors and skills of its organization and member
- `src/app/(app)/chat/`: the approval of Ask tools, and the prompt to connect an account
- `src/app/(app)/connectors/`: pages of the registry's connector items, which are copied unchanged into `src/components/plugboard-*.tsx`
- `src/app/(app)/skills/`: pages of the registry's skill items, copied the same way
- `src/app/(app)/settings/tokens/`: the page of the registry's access token item, copied the same way

## Production build

`pnpm build` in the repository root builds the package and this app; then `pnpm start` in this folder: the migrations (`drizzle/`) and the data folder are found from the working directory. `next start` needs `BETTER_AUTH_SECRET` (at least 32 random characters), `BETTER_AUTH_URL` and `PLUGBOARD_SECRET` (at least 32 random bytes).

## Tests

- `pnpm test`: unit tests
- `pnpm e2e` in the repository root: Playwright against a production build on port 3100, with MCP servers and stand-ins for GitHub and the MCP registry from `packages/fixtures`. Install the browser once with `pnpm --filter @ai-vita/plugboard-example exec playwright install chromium`.

## Connectors on http://localhost

Local http means no Client ID Metadata Document (CIMD): an MCP server that needs OAuth is connected with Dynamic Client Registration or a pre-registered client instead. Open the app at the address in `BETTER_AUTH_URL` (default `http://localhost:3000`), because the authorization server sends the browser back there.

To try it with real Notion and Linear accounts, follow [`docs/manual-verification.md`](../../docs/manual-verification.md).
