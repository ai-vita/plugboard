# Example app

`examples/nextjs`: Next.js App Router, Better Auth (email and password, organization plugin), Drizzle on PGlite (in-process Postgres, data in `.data/`), TanStack AI. `pnpm dev` runs it with no other services.

Pages, each added by the issue that owns the feature:

| Path | Content |
|---|---|
| `/sign-in`, `/sign-up` | Better Auth |
| `/orgs` | create and switch organizations; members and roles |
| `/connectors`, `/connectors/[id]` | registry components: the list of connectors, and the catalog for an admin; the detail with connections, tools and policy |
| `/skills`, `/skills/[id]` | registry components: list, install, upload and new skill; the editor |
| `/settings/tokens` | registry component: access tokens; how to connect Claude Code and Cursor |
| `/chat` | TanStack AI chat with the harness plugin; approve/deny UI for Ask tools; a "connect your account" prompt with a link on `harness.auth_required` |

- Model: from environment variables. `PLUGBOARD_MODEL=anthropic:<model>` or `openai:<model>` picks a TanStack AI provider adapter, which reads its own key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`). With `PLUGBOARD_FAKE_MODEL=1`, a scripted adapter is used instead: a user message `/call <exposed tool name> <json args>` makes the model call that tool, and `/skill <name>` makes it load that skill (the `load_skill` tool of `@tanstack/ai-skills`); a tool result is answered with `<tool> returned: <result>`, a tool that is not offered with `No tool named <name> is available.`, and any other message with `Echo: <text>`. CI uses it, so no model key is needed. Without either variable the scripted adapter is used too, with a warning, so `pnpm dev` needs no key. The scripted adapter is TanStack AI's `fakeText` adapter (`@tanstack/ai/testing`) with one scripted step per call.
- `connectUrl` points to `/connectors/[id]`.
- Local http means no CIMD; DCR or a pre-registered client is used. The README says so.

## Shell

What the app shell (#11) sets up for the issues that plug features into it:

- **Chat:** a `@tanstack/ai-harness` 0.10 harness served by `createHarnessHandler` at `/api/harness/*`; the page uses `useChat` with `fetchServerSentEvents("/api/harness/run")`. The host's `access.getUser` returns the Better Auth user with `tenantId` = the session's active organization, checked against the member table because Better Auth leaves a stale active organization on other sessions after a removal or deletion; a user with no verified organization gets 401. A turn plugin reads the organization as `ctx.turn.run.tenantId` and the member as `ctx.turn.run.user.id` ([runtime.md](runtime.md) §2). Access rules: `membersOnly()`, and only one thread per member and organization (`chat-<orgId>-<userId>`): the harness makes whoever opens a new thread its owner, so the server refuses every other thread id. Sessions are kept in memory (`memoryPersistence()`), so chat history ends with the process.
- **Database:** PGlite in `PLUGBOARD_DATA_DIR` (default `.data/pglite`), opened lazily once per process so `next build` opens nothing; Drizzle migrations in `examples/nextjs/drizzle/` (generated with drizzle-kit from `src/lib/schema.ts`), applied at server start by `instrumentation.ts`. `src/lib/schema.ts` re-exports Plugboard's tables, so they are in the same migrations; CI fails when `db:generate` would write another one.
- **Organizations:** create, switch, members with roles (owner, admin, member), invitations. The app sends no email: the inviter passes on the link that `/orgs` shows, `/orgs?invitation=<id>`, and the invited user signs up with the invited address and then opens it. A list of a user's own invitations would need a verified email address, which Better Auth requires for it.
- **Navigation:** `src/lib/nav.ts` lists every page.
- **E2E:** Playwright builds the app and serves it on port 3100 with `PLUGBOARD_E2E=1`, `PLUGBOARD_FAKE_MODEL=1`, test-only secrets and its own data directory (`.data/e2e`). Skills install from the GitHub fixture of `skills.spec.ts`, whose address the app gets as `PLUGBOARD_E2E_GITHUB_URL` when it starts, so that fixture has a fixed port; registry search uses the registry fixture of `connectors.spec.ts` the same way (`PLUGBOARD_E2E_REGISTRY_URL`).

## Plugboard

How the example embeds Plugboard (#31):

- **Instance:** `src/lib/plugboard.ts` creates `caps` on first use, one per copy of the module, never on `globalThis`: Next.js may bundle a module twice, and errors are told apart by class. The app imports the built package, not its source, so it proves the built output and its exports. Dependencies still resolve inside the workspace, so a missing dependency would not show.
- **Context:** the signed-in user and the verified active organization, as for the chat. Better Auth's `owner` and `admin` are Plugboard's `admin`; every other role is `member`.
- **Secret:** `PLUGBOARD_SECRET`; `pnpm dev` without it uses a public development secret with a warning, and a production server refuses to serve Plugboard without it.
- **Purge** ([integration.md](integration.md) §7): Better Auth's hooks after an organization is deleted or a member is removed. Better Auth has no hook for a member who leaves, so the app turns that endpoint off and an admin removes them. The hooks run after the deletion, when the member can no longer add rows; if a purge fails, the request does too. The app has nothing that tries again; a real host logs the ids or queues the purge ([integration.md](integration.md) §7).
- **Client:** one `PlugboardProvider` around the signed-in pages, keyed by the active organization, because its cache holds one organization's answers.
- **Approvals:** `useChat` gives an Ask tool's call as a `server-tool-approval` interrupt; the page resolves it with approve or deny, also after a reload. Another pause, such as a server that asks for input, can only be cancelled.
- **Connect prompt:** read from the session's own event stream ([runtime.md](runtime.md) §2), from its start, and shown until the next chat turn starts, so it survives a reload.
- **Registry items:** `src/components/plugboard-*.tsx` are unchanged copies of the registry's items, as `shadcn add` writes them; a unit test fails when a copy differs from its item. So the app shows what a host gets, and its E2E tests the items.
