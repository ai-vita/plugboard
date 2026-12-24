import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { zip } from "./zip.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "plugboard-zip-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("writes archives that unzip reads", () => {
  const archive = join(dir, "a.zip");
  writeFileSync(
    archive,
    zip([
      { path: "top/" },
      { path: "top/SKILL.md", content: "hello" },
      { path: "top/näme.bin", content: new Uint8Array([0, 255]) },
    ]),
  );
  execFileSync("unzip", ["-q", archive, "-d", dir]);
  expect(readFileSync(join(dir, "top/SKILL.md"), "utf8")).toBe("hello");
  expect([...readFileSync(join(dir, "top/näme.bin"))]).toEqual([0, 255]);
});
