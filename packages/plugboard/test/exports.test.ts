import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, test } from "vitest";

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const subpaths = ["plugboard", "plugboard/drizzle", "plugboard/react", "plugboard/tanstack-ai"];

beforeAll(() => {
  execFileSync(join(pkgDir, "node_modules", ".bin", "tsdown"), ["--logLevel", "error"], {
    cwd: pkgDir,
    stdio: "inherit",
  });
}, 120_000);

// Import through Node's own resolution of package.json "exports" (a self-reference),
// not through Vitest's resolver, so this checks what a host would load.
test.each(subpaths)("%s resolves and loads from the built package", (specifier) => {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(specifier)});
       const r = import.meta.resolve(${JSON.stringify(specifier)});
       console.log(JSON.stringify({ type: typeof m, file: r }));`,
    ],
    { cwd: pkgDir, encoding: "utf8" },
  );
  const { type, file } = JSON.parse(out.trim());
  expect(type).toBe("object");
  expect(file).toMatch(/\/dist\/.*index\.mjs$/);
});
