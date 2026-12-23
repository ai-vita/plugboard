import { defineConfig } from "drizzle-kit";

// Only for `drizzle-kit generate`, which needs no database. Commands that open one (push,
// studio) would start a second PGlite on the dev server's data directory and corrupt it.

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/schema.ts",
  out: "./drizzle",
});
