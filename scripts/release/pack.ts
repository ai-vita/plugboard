// Packs the plugboard package as a release does, and lets npm check the tarball without
// publishing it (`pnpm release:pack <directory>`). Writes to the directory, which must not exist:
//
//   package/plugboard-<version>.tgz   what the Release workflow publishes
//   notes/notes.md                    the version's entry in the changelog, for the GitHub release
//
// Needs `pnpm build:package` and network access to npm.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The npm that publishes. The publish job has no checkout, so release.yml repeats the version. */
const npm = "npm@12.2.3";

const root = path.resolve(import.meta.dirname, "../..");
const source = path.join(root, "packages/plugboard");

/** The text under `## <version>` in a changelog written by Changesets. */
function changelogEntry(version: string): string {
  const file = path.join(source, "CHANGELOG.md");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  // An entry can have other `## ` headings, when someone edits the version pull request.
  const entries = text.split(/^## (?=\d+\.\d+\.\d)/m).slice(1);
  const entry = entries.find((part) => part.split("\n", 1)[0]?.trim() === version);
  const notes = entry?.slice(entry.indexOf("\n")).trim();
  if (!notes) {
    throw new Error(`packages/plugboard/CHANGELOG.md has no entry for ${version}: a version comes
from \`pnpm changeset version\` (docs/design/repository.md, Releases)`);
  }
  return notes;
}

function isOnNpm(version: string): boolean {
  const args = ["view", `plugboard@${version}`, "version", "--json"];
  const { status, stdout } = spawnSync("npm", args, { encoding: "utf8" });
  if (status === 0) return stdout.trim() !== "";
  if (stdout.includes("E404")) return false;
  throw new Error(`Cannot ask npm for plugboard@${version}: ${stdout}`);
}

function main() {
  const directory = process.argv[2];
  if (!directory) throw new Error("Usage: pnpm release:pack <directory>");
  const out = path.resolve(directory);
  if (existsSync(out)) throw new Error(`${out} exists already`);

  const workflow = readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  if (!workflow.includes(` ${npm} publish `)) {
    throw new Error(`release.yml publishes with another npm than ${npm}`);
  }

  const { version } = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8"));
  const notes = changelogEntry(version);

  const packed = path.join(out, "package");
  mkdirSync(packed, { recursive: true });
  execFileSync("pnpm", ["pack", "--pack-destination", packed], { cwd: source, stdio: "inherit" });
  const tarball = `plugboard-${version}.tgz`;
  const files = readdirSync(packed);
  if (files.length !== 1 || files[0] !== tarball) {
    throw new Error(`Expected only ${tarball}, but pnpm pack wrote ${files.join(", ")}`);
  }

  // npm refuses a version that it has, also in a dry run: the case on main after a release,
  // until the next version.
  if (isOnNpm(version)) {
    console.log(`\nplugboard@${version} is on npm already, so there is no dry run of the publish.`);
  } else {
    const args = ["--yes", npm, "publish", `./${tarball}`, "--access", "public", "--dry-run"];
    execFileSync("npx", args, { cwd: packed, stdio: "inherit" });
  }

  mkdirSync(path.join(out, "notes"));
  writeFileSync(path.join(out, "notes/notes.md"), `${notes}\n`);
  console.log(`\nplugboard@${version}\n\n${notes}`);
}

main();
