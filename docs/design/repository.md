# Repository and tooling

- pnpm workspace (pnpm from corepack), Node 22+, TypeScript (ESM, strict), Vitest, Biome for lint and format, tsdown for the package build.
- Layout:

```
packages/plugboard/        the npm package (src/core, src/drizzle, src/react, src/tanstack-ai, src/vendor)
packages/fixtures/         @ai-vita/plugboard-fixtures, private (testing.md §2)
registry/                  shadcn registry items and build output
examples/nextjs/           the example app
docs/design/               the design (start at README.md); docs/manual-verification.md
```

- Dependencies: `@modelcontextprotocol/client` and `@modelcontextprotocol/server` ^2.6.0 (a range, so they dedupe with ai-mcp's); peers `@tanstack/ai` ^1.15.0 (the range ai-mcp 1.5, ai-skills 1.0.8 and ai-harness 0.9 depend on; there is no 2.x), `@tanstack/ai-mcp` ^1.5.0, `@tanstack/ai-skills` ^1.0.8, `@tanstack/ai-harness` ^0.9.0, `drizzle-orm` ^0.45.0, `react` ^19, all optional so a host loads only what its subpath exports need. Runtime dependencies of the core: undici, ipaddr.js and zod ^4 (the MCP SDK v2 needs zod 4).
- CI on every PR: typecheck, lint, unit tests, Drizzle tests on Postgres (PGlite) and MySQL, registry build, example build, Playwright E2E.
- Package name `plugboard` (unscoped) on npm. Any other package, published or private to the workspace, uses the `@ai-vita` scope with a `plugboard-` prefix (`@ai-vita/plugboard-fixtures`, `@ai-vita/plugboard-registry`): the `@plugboard` scope on npm belongs to someone else. Git history: atomic commits, no squash merges (AGENTS.md).
- Releases: `.github/workflows/release.yml`, run by hand, stages `packages/plugboard` on npm (`npm stage publish`) from `main` only, and a maintainer approves the staged version with two-factor authentication, which publishes it; with `NPM_TOKEN` (an npm granular access token) kept as a secret of the `npm` GitHub environment so no other branch can read it; provenance (which needs a public repository and the `id-token` permission) comes with the release issue. Nobody publishes from a laptop. The release issue adds versioning and changelogs to this workflow.
