# Repository and tooling

- pnpm workspace (pnpm from corepack), Node 22+, TypeScript (ESM, strict), Vitest, Biome for lint and format, tsdown for the package build.
- Layout:

```
packages/plugboard/        the npm package (src/core, src/drizzle, src/react, src/tanstack-ai, src/vendor)
packages/fixtures/         @ai-vita/plugboard-fixtures, private (testing.md §2)
registry/                  shadcn registry items and build output
examples/nextjs/           the example app
registry.json              makes the repository a shadcn registry (client.md §2)
scripts/quickstart/        the quickstart check (testing.md §5)
scripts/release/           packs a release (Releases, below)
.changeset/                changes that wait for the next version (Releases, below)
docs/guides/               the user documentation (README.md links it)
docs/design/               the design (start at README.md); docs/manual-verification.md
```

- Dependencies: `@modelcontextprotocol/client` and `@modelcontextprotocol/server` ^2.6.0 (a range, so they dedupe with ai-mcp's); peers `@tanstack/ai` ^1.16.0 (the range ai-mcp 1.5.2, ai-skills 1.0.9 and ai-harness 0.10 depend on; there is no 2.x), `@tanstack/ai-mcp` ^1.5.2, `@tanstack/ai-skills` ^1.0.9, `@tanstack/ai-harness` ^0.10.0 (one minor version, the one CI tests, because each release of ai-mcp and ai-skills accepts only one), `drizzle-orm` ^0.45.0, `react` ^19, all optional so a host loads only what its subpath exports need. Runtime dependencies of the core: undici, ipaddr.js, zod ^4 (the MCP SDK v2 needs zod 4), yaml ^2 (`SKILL.md` frontmatter, [skills.md](skills.md) §1), and modern-tar and yauzl ^3 (skill archives, [skills.md](skills.md) §6).
- CI on every PR: typecheck, lint, unit tests, Drizzle tests on Postgres (PGlite) and MySQL, registry build, example build, Playwright E2E, a dry run of the next release with the quickstart in a new app ([Releases](#releases), [testing.md](testing.md) §5). The catalog check ([catalog.md](catalog.md) §1.1) needs network access to vendors, so it is a separate workflow that runs on PRs that change the catalog. Another small workflow fails a PR whose branch holds a merge commit (AGENTS.md).
- Package name `plugboard` (unscoped) on npm. Any other package, published or private to the workspace, uses the `@ai-vita` scope with a `plugboard-` prefix (`@ai-vita/plugboard-fixtures`, `@ai-vita/plugboard-registry`): the `@plugboard` scope on npm belongs to someone else. Git history: atomic commits, no squash merges (AGENTS.md).
- Releases: a version comes from a pull request, and `.github/workflows/release.yml` publishes it ([below](#releases)). Nobody publishes from a laptop.

## Releases

Only `plugboard` is published. Its version and `packages/plugboard/CHANGELOG.md` are written by [Changesets](https://changesets.dev), used as a command only: its GitHub action would open the version pull request with the workflow's own token, for which GitHub starts no checks.

1. **Changes.** A pull request that changes what a user of the package notices adds a file to `.changeset/`; [its README](../../.changeset/README.md) has the format and which bump to take. Before 1.0, `minor` also stands for a breaking change.
2. **Version.** When the owner wants a release, someone runs `pnpm changeset version` on a branch from the latest `main`. It deletes the changeset files, sets the version and adds its changelog entry, which can be edited. Changes that merge into `main` after it are published with it, but come under the next version in the changelog (the workflow warns), so publish soon after, and make the version again if one of them is breaking. That is an ordinary pull request, `chore(release): <version>`, and merging it publishes nothing.
3. **Publish.** The owner runs the Release workflow by hand on `main`. It
   - refuses a version that npm has, or whose tag exists;
   - runs the checks, packs the package, has npm check the tarball (`pnpm release:pack`: the tarball, the changelog entry and `npm publish --dry-run`) and follows the quickstart with that tarball ([testing.md](testing.md) §5);
   - publishes the same tarball;
   - tags the commit `v<version>` with a GitHub release whose text is the changelog entry. The tag is the stable address of the registry items of that version ([client.md](client.md) §2).

**Dry run.** With its `dry-run` input the workflow applies the changesets on `main` first, so it tries the next version, and stops before it publishes. CI does the same on every pull request, in the job with the quickstart.

**When it fails.** Before npm has the version, fix the cause and run the workflow again. When npm has it and the tag is missing, use "Re-run failed jobs" on that run: the publish job passes when npm holds the same tarball. A new run refuses the version, because npm never takes one twice. If the tag job cannot be run again, make the tag and release by hand on the commit of that run: `gh release create v<version> --target <sha> --notes-file <file>`.

**Trust.** The workflow publishes through npm trusted publishing (GitHub OIDC), so no npm token is stored, and npm adds provenance. The publish job has no checkout, installs nothing but an exact version of npm, and receives only the packed tarball, so no dependency code runs where the OIDC token is available; the job that tags has the only write access to the repository, and no OIDC token. The `npm` GitHub environment must allow deployments from `main` only, because npm matches the workflow file and environment, not the branch.
