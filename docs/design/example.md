# Example app

`examples/nextjs`: Next.js App Router, Better Auth (email and password, organization plugin), Drizzle on PGlite (in-process Postgres, data in `.data/`), TanStack AI. `pnpm dev` runs it with no other services.

Pages, each added by the issue that owns the feature:

| Path | Content |
|---|---|
| `/sign-in`, `/sign-up` | Better Auth |
| `/orgs` | create and switch organizations; members and roles |
| `/connectors`, `/connectors/[id]` | registry components |
| `/skills`, `/skills/[id]` | registry components |
| `/settings/tokens` | access tokens and how to connect Claude Code and Cursor |
| `/chat` | TanStack AI chat with the harness plugin; approve/deny UI for Ask tools; a "connect your account" prompt with a link on `harness.auth_required` |

- Model: from environment variables. `PLUGBOARD_MODEL=anthropic:<model>` or `openai:<model>` picks a TanStack AI provider adapter, which reads its own key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`). With `PLUGBOARD_FAKE_MODEL=1`, a scripted adapter is used instead: a user message `/call <exposed tool name> <json args>` makes the model call that tool, and `/skill <name>` makes it load that skill (the `load_skill` tool of `@tanstack/ai-skills`); a tool result is answered with `<tool> returned: <result>`, a tool that is not offered with `No tool named <name> is available.`, and any other message with `Echo: <text>`. CI uses it, so no model key is needed. Without either variable the scripted adapter is used too, with a warning, so `pnpm dev` needs no key. The scripted adapter is TanStack AI's `fakeText` adapter (`@tanstack/ai/testing`) with one scripted step per call.
- `connectUrl` points to `/connectors/[id]`.
- Local http means no CIMD; DCR or a pre-registered client is used. The README says so.

## Shell

What the app shell (#11) sets up for the issues that plug features into it:

- **Chat:** a `@tanstack/ai-harness` 0.9 harness served by `createHarnessHandler` at `/api/harness/*`; the page uses `useChat` with `fetchServerSentEvents("/api/harness/run")`. The host's `access.getUser` returns the Better Auth user with `tenantId` = the session's active organization, checked against the member table because Better Auth leaves a stale active organization on other sessions after a removal or deletion; a user with no verified organization gets 401. A turn plugin reads the organization as `ctx.turn.run.tenantId` and the member as `ctx.turn.run.user.id` ([runtime.md](runtime.md) §2). Access rules: `membersOnly()`, and only one thread per member and organization (`chat-<orgId>-<userId>`): the harness makes whoever opens a new thread its owner, so the server refuses every other thread id. Sessions are kept in memory (`memoryPersistence()`), so chat history ends with the process.
- **Database:** PGlite in `PLUGBOARD_DATA_DIR` (default `.data/pglite`), opened lazily once per process so `next build` opens nothing; Drizzle migrations in `examples/nextjs/drizzle/` (generated with drizzle-kit from `src/lib/schema.ts`), applied at server start by `instrumentation.ts`. Plugboard's tables join them in later migrations.
- **Organizations:** create, switch, members with roles (owner, admin, member), invitations by email. The app sends no email: the invited user signs up with that address and accepts on `/orgs`.
- **Navigation:** `src/lib/nav.ts` lists every page; `/connectors`, `/skills` and `/settings/tokens` start as placeholder pages that their issues replace.
- **E2E:** Playwright builds the app and serves it on port 3100 with `PLUGBOARD_E2E=1`, `PLUGBOARD_FAKE_MODEL=1`, a test-only `BETTER_AUTH_SECRET` and its own data directory (`.data/e2e`).
