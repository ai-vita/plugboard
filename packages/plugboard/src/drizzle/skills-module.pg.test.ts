// The skills module suite on the Drizzle store with Postgres (PGlite), so file paths, sizes and
// name conflicts behave the same on a real database as in memory.

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll } from "vitest";
import { runSkillsModuleTests } from "../core/modules/skills-tests.ts";
import { pgDdl } from "./ddl.test-helper.ts";
import { drizzleStore } from "./store.ts";

const client = new PGlite();
const db = drizzle({ client });

beforeAll(async () => {
  for (const statement of await pgDdl()) await client.exec(statement);
}, 60_000);
afterAll(() => client.close());

runSkillsModuleTests(async () => {
  await client.exec(
    "truncate pb_connector, pb_connection, pb_skill, pb_skill_file, pb_access_token",
  );
  return drizzleStore(db, { dialect: "pg" });
});
