# Repository and tooling

- pnpm workspace (pnpm from corepack), Node 22+, TypeScript (ESM, strict), Vitest, Biome for lint and format, tsdown for the package build.
- Layout:

```
packages/plugboard/        the npm package (src/core, src/drizzle, src/react, src/tanstack-ai, src/vendor)
packages/fixtures/         @plugboard/fixtures, private (testing.md §2)
registry/                  shadcn registry items and build output
examples/nextjs/           the example app
docs/design/               the design (start at README.md); docs/manual-verification.md
```

- Dependencies: `@modelcontextprotocol/client` and `@modelcontextprotocol/server` ^2.6.0 (a range, so they dedupe with ai-mcp's); peers `@tanstack/ai` ^2, `@tanstack/ai-mcp` ^1.5.0, `@tanstack/ai-skills` ^1.0.8, `@tanstack/ai-harness` ^0.9.0, `drizzle-orm`, `react` ^19.
- CI on every PR: typecheck, lint, unit tests, Drizzle tests on Postgres (PGlite) and MySQL, registry build, example build, Playwright E2E.
- Package name `plugboard` (unscoped) on npm. Git history: atomic commits, no squash merges (AGENTS.md).
