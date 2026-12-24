# Working on Plugboard

Guidance for coding agents and humans. Read this file, then [`docs/design/README.md`](docs/design/README.md), then only the design files your issue cites.

## Source of truth

- [`docs/design/`](docs/design/README.md) is the single source of truth. Issues say what to build and cite design files and sections; the design says how it behaves.
- If the design is wrong, ambiguous or missing something your issue needs, fix the design file in the same PR and call it out in the PR description. Do not invent behaviour silently. If the gap changes product behaviour or another issue's contract, stop and ask on the issue instead.
- Shared contracts ([`contracts.md`](docs/design/contracts.md): types, views, errors, tool names, `Store`, modules and routes) change only together with that file in the same PR.

## Picking work

- Work is split into GitHub issues with native "blocked by" relationships. Pick an open issue that has no open blockers, no `in-progress` label, and no `needs-owner` or `tracking` label.
- Add the `in-progress` label when you start, and comment with your branch name.
- The roadmap issue (label `tracking`) shows the dependency graph and the parallel lanes.

## Branches, commits and PRs

- Branch: `<issue-number>-<short-slug>`, from the latest `main`.
- Commits are atomic and independent, each a reviewable step with a message that says why. Do not squash a whole PR into one commit; fix-ups for review comments may be squashed into the commit they fix.
- PR title in English, body with `Closes #<n>`, what changed, how it was tested, and any design changes.
- Merge with a merge commit or rebase, never squash.
- Before merge: CI green, and an adversarial review of the PR by a second agent. Fix reasonable review comments and reply with reasons to the rest; do not accept automated review comments wholesale.

## Code

- TypeScript strict, ESM, Node 22+. The core (`packages/plugboard/src/core`) must not import TanStack, React or Drizzle.
- Every issue fills only the files it owns (contracts.md §5). A one-line call-site change in a file owned by an already merged blocker is fine; anything larger goes in a file of your own.
- Tests next to the code (`*.test.ts`). Use `@ai-vita/plugboard-fixtures` for MCP and OAuth servers; tests set `dangerouslyAllowPrivateNetwork: true`.
- Anything that needs real vendor accounts, a real model key or a human client goes in `docs/manual-verification.md` and the `needs-owner` issue, not in CI.
- Licensing ([`references.md`](docs/design/references.md) §2): never copy code or data from Kortix CompanyOS or Open Connector newer than v1.9.4, or from Coral's `ee/`. Vendored files keep their notice and are listed in `THIRD_PARTY_NOTICES.md`.

## Commands

Node 22.12+ and pnpm through corepack (`corepack enable`). Keep this list current:

- `pnpm install`
- `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`. The example app imports the built package, so `pnpm typecheck`, `pnpm dev` and `pnpm e2e` build `packages/plugboard` first (`pnpm build:package`); while `pnpm dev` runs, build it again to see a change to the package
- `pnpm format`: Biome fixes formatting and import order
- `pnpm registry:build`: builds the shadcn registry into `registry/public/r`
- Releasing: run the Release workflow in GitHub Actions (owner only; never `npm publish` locally)
- `pnpm test:mysql`: Drizzle tests against MySQL, with `PLUGBOARD_TEST_MYSQL_URL` set (CI runs it on a MySQL 8 service)
- `pnpm dev`: runs the example app (`examples/nextjs`) on http://localhost:3000 with no other services
- `pnpm e2e`: Playwright against a production build of the example; run `pnpm --filter @ai-vita/plugboard-example exec playwright install chromium` once first
- `pnpm --filter @ai-vita/plugboard-example db:generate`: writes a migration after a change to the example's Drizzle schema or to Plugboard's tables (build the package first); CI fails when one is missing
- `pnpm catalog:check [id…]`: checks curated catalog entries against their real servers without credentials ([catalog.md](docs/design/catalog.md) §1.1); needs network access, and the Catalog check workflow runs it on pull requests that change `catalog.json`
