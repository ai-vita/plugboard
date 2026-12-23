// Owner: the catalog check issue (#36). Entry point of `pnpm catalog:check`; the logic and its
// tests are in catalog-check.ts.

import { readFile } from "node:fs/promises";
import { main } from "./catalog-check.ts";

process.exitCode = await main(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  readFile: (path) => readFile(path, "utf8"),
  bundled: async () =>
    (await import("../src/core/catalog.json", { with: { type: "json" } })).default,
});
