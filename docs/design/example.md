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

- Model: from environment variables. With `PLUGBOARD_FAKE_MODEL=1`, a scripted adapter is used instead: a user message `/call <exposed tool name> <json args>` makes the model call that tool, and `/skill <name>` makes it load that skill. CI uses it, so no model key is needed.
- `connectUrl` points to `/connectors/[id]`.
- Local http means no CIMD; DCR or a pre-registered client is used. The README says so.
