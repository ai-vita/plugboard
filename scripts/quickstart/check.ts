// Follows the README's quickstart in a new Next.js app and calls the API as a user would, so that
// the documented steps keep working (`pnpm quickstart:check`). It writes every code block of the
// README and docs/guides whose first line is a path (`// lib/plugboard.ts`) to that path, so
// those blocks are also type-checked and built. `app/` has the rest of what a host has already:
// a database, the sign-in route and a model. Better Auth's configuration is the one of
// docs/guides/host.md, with the purge.
//
// Needs `pnpm build:package`, `pnpm registry:build`, DATABASE_URL with an empty Postgres database,
// and network access to npm and ui.shadcn.com. `--without-ui` leaves out the components and the
// .tsx blocks. `--package <tarball>` installs that file instead of packing the package.

import { type ExecFileSyncOptions, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const root = path.resolve(import.meta.dirname, "../..");
const { values: options } = parseArgs({
  options: { "without-ui": { type: "boolean" }, package: { type: "string" } },
});
const withUi = !options["without-ui"];
const origin = "http://localhost:3210";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL to an empty Postgres database");

const work = mkdtempSync(path.join(tmpdir(), "plugboard-quickstart-"));
const app = path.join(work, "app");
const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  BETTER_AUTH_URL: origin,
  APP_URL: origin,
  PLUGBOARD_SECRET: randomBytes(32).toString("base64"),
  NEXT_TELEMETRY_DISABLED: "1",
};

function run(command: string, args: string[], options: ExecFileSyncOptions = {}) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, {
    cwd: app,
    env,
    stdio: ["ignore", "inherit", "inherit"],
    ...options,
  });
}

/** `name@version` with the version that a workspace package has installed, so runs repeat. */
function installed(name: string, workspace = "examples/nextjs"): string {
  const file = path.join(root, workspace, "node_modules", name, "package.json");
  return `${name}@${JSON.parse(readFileSync(file, "utf8")).version}`;
}

/** The code blocks of a page that start with a path, by path. */
function filesOf(page: string): Map<string, string> {
  const files = new Map<string, string>();
  const text = readFileSync(path.join(root, page), "utf8");
  for (const [, code = ""] of text.matchAll(/^```tsx?\n(.*?)^```$/gms)) {
    const file = /^\/\/ (\S+\.tsx?)\n/.exec(code)?.[1];
    if (file) files.set(file, code);
  }
  return files;
}

function writeDocumentedFiles() {
  const guides = readdirSync(path.join(root, "docs/guides")).map((name) => `docs/guides/${name}`);
  const written = new Map<string, string>();
  for (const page of ["README.md", ...guides]) {
    for (const [file, code] of filesOf(page)) {
      if (file.endsWith(".tsx") && !withUi) continue;
      const other = written.get(file);
      if (other) throw new Error(`${page} and ${other} both have ${file}`);
      written.set(file, page);
      const target = path.join(app, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, code);
      console.log(`${file} from ${page}`);
    }
  }
  for (const file of ["lib/plugboard-schema.ts", "lib/plugboard.ts", "lib/auth.ts"]) {
    if (!written.has(file)) throw new Error(`No page has ${file} any more`);
  }
}

/** Calls the running app, with the cookies that it has set so far. */
const cookies = new Map<string, string>();
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(origin + route, {
    method,
    headers: {
      origin,
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
    cookies.set(name, value);
  }
  return response;
}

async function expectStatus(status: number, method: string, route: string, body?: unknown) {
  const response = await call(method, route, body);
  const text = await response.text();
  if (response.status !== status) {
    throw new Error(`${method} ${route}: ${response.status}, not ${status}: ${text.slice(0, 500)}`);
  }
  console.log(`${method} ${route}: ${status}`);
  return text;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function useTheApp() {
  const { Client } = createRequire(path.join(app, "package.json"))("pg");
  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  const count = async (sql: string) => Number((await db.query(sql)).rows[0].count);

  try {
    await expectStatus(401, "GET", "/api/plugboard/catalog");
    await expectStatus(401, "POST", "/api/plugboard/mcp", {});

    const user = {
      name: "Ada",
      email: "ada@example.com",
      password: randomBytes(12).toString("hex"),
    };
    await expectStatus(200, "POST", "/api/auth/sign-up/email", user);
    await expectStatus(401, "GET", "/api/plugboard/catalog"); // no organization yet
    const organization = JSON.parse(
      await expectStatus(200, "POST", "/api/auth/organization/create", {
        name: "Acme",
        slug: "acme",
      }),
    );

    // The acceptance criterion: the quickstart ends at a working catalog.
    const catalog = JSON.parse(await expectStatus(200, "GET", "/api/plugboard/catalog"));
    const ids = catalog.items.map((entry: { id: string }) => entry.id);
    assert(ids.includes("notion"), "the catalog lacks the curated entries");

    // The agent of docs/guides/agent.md gets the organization's skills. The model needs no key.
    const content = "---\nname: greeting\ndescription: How we greet.\n---\nSay hello.\n";
    await expectStatus(200, "POST", "/api/plugboard/skills", {
      scope: "org",
      files: [{ path: "SKILL.md", content }],
    });
    const run = { threadId: "check", runId: "1", state: {}, tools: [], context: [] };
    const messages = [{ id: "1", role: "user", content: "Hello" }];
    const events = await expectStatus(200, "POST", "/api/harness/run", { ...run, messages });
    assert(events.includes("RUN_FINISHED"), `the agent did not finish: ${events}`);
    assert(events.includes("load_skill"), `the agent was not offered the skill: ${events}`);

    // The tables, and the role: an owner may add a connector, another role may not.
    await expectStatus(200, "POST", "/api/plugboard/connectors", { catalogId: "notion" });
    if (withUi) {
      const page = await expectStatus(200, "GET", "/connectors");
      // An error in a component still answers 200, so look for what an admin must see.
      assert(page.includes("Add a connector"), "/connectors lacks the form for an admin");
    }
    await db.query(`update member set role = 'non-admin'`);
    await expectStatus(403, "POST", "/api/plugboard/connectors", { catalogId: "linear" });
    await expectStatus(200, "GET", "/api/plugboard/connectors");

    // A session can outlive the membership.
    await db.query(`update member set role = 'owner'`);
    await db.query(`create table old_member as select * from member`);
    await db.query(`delete from member`);
    await expectStatus(401, "GET", "/api/plugboard/catalog");
    await db.query(`insert into member select * from old_member`);

    // The mandatory purge, wired as in docs/guides/host.md.
    assert((await count("select count(*) from pb_connector")) === 1, "the connector is not stored");
    await expectStatus(200, "POST", "/api/auth/organization/delete", {
      organizationId: organization.id,
    });
    assert(
      (await count("select count(*) from pb_connector")) === 0,
      "the connector was not purged",
    );
  } finally {
    await db.end();
  }
}

function pack(): string {
  run("pnpm", ["pack", "--pack-destination", work], { cwd: path.join(root, "packages/plugboard") });
  const name = readdirSync(work).find((file) => file.endsWith(".tgz"));
  assert(name, "pnpm pack wrote no tarball");
  return path.join(work, name);
}

async function main() {
  const busy = await fetch(origin).catch(() => null);
  assert(!busy, `${origin} answers already: stop that server first`);

  const tarball = options.package ? path.resolve(options.package) : pack();
  assert(existsSync(tarball), `${tarball} does not exist`);

  const next = installed("next").replace("next@", "create-next-app@");
  run(
    "npx",
    ["--yes", next, "app", "--yes", "--empty", "--use-npm", "--skip-install", "--disable-git"],
    {
      cwd: work,
    },
  );
  const tanstack = ["ai", "ai-harness", "ai-mcp", "ai-persistence", "ai-skills"];
  // One command, because npm checks peer dependencies against all of them.
  run("npm", [
    "install",
    "--no-audit",
    "--no-fund",
    tarball,
    installed("better-auth"),
    installed("drizzle-orm"),
    installed("drizzle-kit"),
    "pg@8",
    "@types/pg@8",
    ...tanstack.map((name) => installed(`@tanstack/${name}`)),
  ]);

  cpSync(path.join(root, "scripts/quickstart/app"), app, { recursive: true });
  writeDocumentedFiles();
  if (withUi) {
    const shadcn = installed("shadcn", "registry");
    run("npx", ["--yes", shadcn, "init", "--yes", "--defaults"]);
    const items = path.join(root, "registry/public/r");
    const names = readdirSync(items).filter((name) => name.startsWith("plugboard-"));
    run("npx", ["--yes", shadcn, "add", "--yes", ...names.map((name) => path.join(items, name))]);
  }

  run("npx", [
    "--yes",
    installed("better-auth").replace("better-auth@", "auth@"),
    "migrate",
    "--yes",
  ]);
  run("npx", ["drizzle-kit", "generate"]);
  run("npx", ["drizzle-kit", "migrate"]);
  run("npx", ["next", "build"]);

  const bin = path.join(app, "node_modules/next/dist/bin/next");
  const server = spawn(process.execPath, [bin, "start", "-p", new URL(origin).port], {
    cwd: app,
    env,
    stdio: "inherit",
  });
  try {
    for (let tries = 0; !(await fetch(origin).catch(() => null)); tries++) {
      assert(tries < 60 && server.exitCode === null, "next start does not answer");
      await sleep(500);
    }
    await useTheApp();
  } finally {
    server.kill();
  }
  rmSync(work, { recursive: true }); // kept after a failure, to look at
  console.log("\nThe quickstart works.");
}

await main();
