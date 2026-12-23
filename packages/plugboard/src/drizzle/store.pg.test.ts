// The Drizzle store on Postgres, through PGlite (in-process Postgres). The tables are created
// with drizzle-kit from the exported definitions, as a host's migrations would.

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runStoreContractTests } from "../core/testing/store-contract.ts";
import { pgDdl } from "./ddl.test-helper.ts";
import { drizzleStore } from "./store.ts";
import { runDrizzleStoreTests } from "./store-tests.ts";

const client = new PGlite();
const db = drizzle({ client });

beforeAll(async () => {
  for (const statement of await pgDdl()) await client.exec(statement);
}, 60_000);
afterAll(() => client.close());

async function makeStore() {
  await client.exec(
    "truncate pb_connector, pb_connection, pb_skill, pb_skill_file, pb_access_token",
  );
  return drizzleStore(db, { dialect: "pg" });
}

runStoreContractTests(makeStore);
runDrizzleStoreTests(makeStore);

test("rejects a database of the other dialect", () => {
  expect(() => drizzleStore(db as never, { dialect: "mysql" })).toThrow(TypeError);
});
