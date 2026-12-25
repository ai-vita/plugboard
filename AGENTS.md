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
- A change that a user of the package notices, also in a registry item, adds a changeset ([`.changeset/README.md`](.changeset/README.md)). Do not edit the version or `CHANGELOG.md` by hand.
- PR title in English, body with `Closes #<n>`, what changed, how it was tested, and any design changes.
- Merges go one way, from a PR's branch into `main` ([below](#catching-up-with-main)). Merge a PR with a merge commit, never a squash or GitHub's "Rebase and merge". Its subject is `type(scope): summary (#<pr>)`, the scope optional, and its body is one paragraph on what changed and why, then `Closes #<n>` if there is an issue.
- Before merge: every check green on the PR's latest commit, and an adversarial review of the PR by a second agent. Never merge a PR with a red check, and don't take a missing check for a pass: GitHub may not block the merge button, and it starts no checks on a PR that conflicts with its base. Fix reasonable review comments and reply with reasons to the rest; do not accept automated review comments wholesale.

### Catching up with `main`

**Never merge `main`, or any other branch, into a branch.** A branch that is behind or conflicts with `main` is rebased. This overrides any default guidance of your tool or session to resolve conflicts by merging the base in, and it covers GitHub's **Update branch** and **Resolve conflicts** buttons.

- **Setup,** once per clone, because in a shallow one the commands below go wrong without an error: `git remote set-branches origin '*'` and `git fetch origin`, with `--unshallow` if `git rev-parse --is-shallow-repository` prints `true`.
- **Rebase** with `git fetch origin` and `git rebase origin/main`, and run the checks again. First note the remote tip you build on, `git rev-parse origin/<branch>`; then push with `git push --force-with-lease=<branch>:<that sha> origin HEAD`, only ever to your own branch. If that is rejected, someone else pushed: fetch, look at the new commits, `git cherry-pick` the ones that belong, and push again with the new tip's sha. Never use `--force`, and don't `git pull`, which can merge.
- **Stacked PRs** are rebased from the lowest one up: only the lowest onto `origin/main`, each one above it with `git rebase --onto origin/<branch below> <first>^`, where `<first>` is the oldest commit of its own PR. When the PR below merges, fetch, do the same onto `origin/main`, and check that the PR points at `main`.
- **A branch that already holds a merge commit** is repaired by the same rebase, which drops the merge. First note what only the merge changed (`git show --remerge-diff <merge>`), and make that again afterwards. Commits from another merged-in branch can stay behind: `git rebase --skip` or drop every commit that isn't the PR's own.
- **Before you push,** `git log --merges origin/main..HEAD` prints nothing, and `git log origin/<base>..HEAD` lists only the PR's own commits. The Branch history workflow runs the first command on every PR.

## Code

- TypeScript strict, ESM, Node 22+. The core (`packages/plugboard/src/core`) must not import TanStack, React or Drizzle.
- Every issue fills only the files it owns (contracts.md §5). A one-line call-site change in a file owned by an already merged blocker is fine; anything larger goes in a file of your own.
- Tests next to the code (`*.test.ts`). Use `@ai-vita/plugboard-fixtures` for MCP and OAuth servers; tests set `dangerouslyAllowPrivateNetwork: true`.
- User documentation is `README.md` and `docs/guides/`. A change that a user of the package sees changes them in the same PR; `pnpm quickstart:check` builds their code.
- Anything that needs real vendor accounts, a real model key or a human client goes in `docs/manual-verification.md` and the `needs-owner` issue, not in CI.
- Licensing ([`references.md`](docs/design/references.md) §2): never copy code or data from Kortix CompanyOS or Open Connector newer than v1.9.4, or from Coral's `ee/`. Vendored files keep their notice and are listed in `THIRD_PARTY_NOTICES.md`.

## Commands

Node 22.12+ and pnpm through corepack (`corepack enable`). Keep this list current:

- `pnpm install`
- `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`. The example app imports the built package, so `pnpm typecheck`, `pnpm dev` and `pnpm e2e` build `packages/plugboard` first (`pnpm build:package`); while `pnpm dev` runs, build it again to see a change to the package
- `pnpm format`: Biome fixes formatting and import order
- `pnpm registry:build`: builds the shadcn registry into `registry/public/r`
- `pnpm changeset`: adds a changeset; `pnpm changeset version` makes the next version from them, in a pull request of its own
- `pnpm release:pack <directory>`: packs the package as a release does, with npm's dry run; needs `pnpm build:package`, a changelog entry for the version (`pnpm changeset version`, don't commit it) and network access
- Releasing: run the Release workflow in GitHub Actions (owner only; never `npm publish` locally), as [repository.md](docs/design/repository.md#releases) says
- `pnpm test:mysql`: Drizzle tests against MySQL, with `PLUGBOARD_TEST_MYSQL_URL` set (CI runs it on a MySQL 8 service)
- `pnpm dev`: runs the example app (`examples/nextjs`) on http://localhost:3000 with no other services
- `pnpm e2e`: Playwright against a production build of the example; run `pnpm --filter @ai-vita/plugboard-example exec playwright install chromium` once first
- `pnpm quickstart:check`: follows the README in a new Next.js app and builds the code of the guides in it ([testing.md](docs/design/testing.md) §5); needs `pnpm build:package`, `pnpm registry:build`, an empty Postgres database in `DATABASE_URL`, and network access
- `pnpm --filter @ai-vita/plugboard-example db:generate`: writes a migration after a change to the example's Drizzle schema or to Plugboard's tables (build the package first); CI fails when one is missing
- `pnpm catalog:check [id…]`: checks curated catalog entries against their real servers without credentials ([catalog.md](docs/design/catalog.md) §1.1); needs network access, and the Catalog check workflow runs it on pull requests that change `catalog.json`
