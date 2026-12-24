import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Same resolution as tsconfig.json: items are tested against the package source and the
// example app's shadcn primitives, with one copy of React for all of them.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^plugboard\/react$/, replacement: from("../packages/plugboard/src/react/index.ts") },
      {
        find: /^@\/components\/(plugboard-[a-z-]+)$/,
        replacement: from("./registry/plugboard/$1/$1.tsx"),
      },
      { find: /^@\/components\/ui\//, replacement: from("../examples/nextjs/src/components/ui/") },
      { find: /^@\/lib\/utils$/, replacement: from("../examples/nextjs/src/lib/utils.ts") },
    ],
    dedupe: ["react", "react-dom"],
  },
  test: {
    include: ["registry/**/*.test.tsx"],
    environment: "jsdom",
    passWithNoTests: true,
  },
});
