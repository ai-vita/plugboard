import { defineConfig } from "tsdown";

// One entry per subpath export in package.json.
export default defineConfig({
  entry: {
    index: "src/index.ts",
    "drizzle/index": "src/drizzle/index.ts",
    "react/index": "src/react/index.ts",
    "tanstack-ai/index": "src/tanstack-ai/index.ts",
  },
  format: "esm",
  platform: "node",
  target: "node22",
  dts: true,
  clean: true,
  sourcemap: true,
});
