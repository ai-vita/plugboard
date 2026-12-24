import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "vitest";

const registry = join(import.meta.dirname, "../../../../registry/registry/plugboard");
const copies = readdirSync(import.meta.dirname).filter((file) => /^plugboard-.*\.tsx$/.test(file));

// `shadcn add` copies a registry item into the host. The example keeps such copies unchanged, so
// that its E2E tests the items themselves.
test.each(copies)("%s is the registry item", (file) => {
  const item = join(registry, basename(file, ".tsx"), file);
  expect(
    readFileSync(join(import.meta.dirname, file), "utf8"),
    `Edit registry/registry/plugboard/${basename(file, ".tsx")}/${file} and copy it here`,
  ).toBe(readFileSync(item, "utf8"));
});
