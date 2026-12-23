import type { NextConfig } from "next";

const config: NextConfig = {
  // PGlite loads its WebAssembly and data files from its own package folder at run time.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Next 16 `next dev` writes its own AGENTS.md here; coding agents follow the repository's.
  agentRules: false,
  experimental: { agentUpgrade: false },
  typescript: {
    // `pnpm typecheck` runs the native TypeScript 7 compiler; `next build` needs the
    // TypeScript JS API, which TypeScript 7 does not ship.
    ignoreBuildErrors: true,
  },
};

export default config;
