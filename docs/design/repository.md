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
docs/guides/               the user documentation (README.md links it)
docs/design/               the design (start at README.md); docs/manual-verification.md
```

- Dependencies: `@modelcontextprotocol/client` and `@modelcontextprotocol/server` ^2.6.0 (a range, so they dedupe with ai-mcp's); peers `@tanstack/ai` ^1.16.0 (the range ai-mcp 1.5.2, ai-skills 1.0.9 and ai-harness 0.10 depend on; there is no 2.x), `@tanstack/ai-mcp` ^1.5.2, `@tanstack/ai-skills` ^1.0.9, `@tanstack/ai-harness` ^0.10.0 (one minor version, the one CI tests, because each release of ai-mcp and ai-skills accepts only one), `drizzle-orm` ^0.45.0, `react` ^19, all optional so a host loads only what its subpath exports need. Runtime dependencies of the core: undici, ipaddr.js, zod ^4 (the MCP SDK v2 needs zod 4), yaml ^2 (`SKILL.md` frontmatter, [skills.md](skills.md) §1), and modern-tar and yauzl ^3 (skill archives, [skills.md](skills.md) §6).
- CI on every PR: typecheck, lint, unit tests, Drizzle tests on Postgres (PGlite) and MySQL, registry build, example build, Playwright E2E, the quickstart in a new app ([testing.md](testing.md) §5). The catalog check ([catalog.md](catalog.md) §1.1) needs network access to vendors, so it is a separate workflow that runs on PRs that change the catalog. Another small workflow fails a PR whose branch holds a merge commit (AGENTS.md).
- Package name `plugboard` (unscoped) on npm. Any other package, published or private to the workspace, uses the `@ai-vita` scope with a `plugboard-` prefix (`@ai-vita/plugboard-fixtures`, `@ai-vita/plugboard-registry`): the `@plugboard` scope on npm belongs to someone else. Git history: atomic commits, no squash merges (AGENTS.md).
- Releases: `.github/workflows/release.yml`, run by hand from `main` in the `npm` GitHub environment, publishes `packages/plugboard` through npm trusted publishing (GitHub OIDC), so no npm token is stored; provenance is added once the repository is public. The first version was staged with a token and approved with 2FA. The publish job has no checkout and receives only the packed tarball, so no dependency code runs where the OIDC token is available. The `npm` environment must allow deployments from `main` only, because npm matches the workflow file and environment, not the branch. Nobody publishes from a laptop. The release issue adds versioning and changelogs to this workflow.
