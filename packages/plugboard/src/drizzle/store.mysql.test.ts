// The Drizzle store on MySQL 8. Runs when PLUGBOARD_TEST_MYSQL_URL names an empty database it
// may write to (CI's MySQL service; `pnpm test:mysql`); skipped otherwise, except that
// `test:mysql` itself fails without the URL so CI cannot pass by skipping.

import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  connectionRow,
  connectorRow,
  runStoreContractTests,
} from "../core/testing/store-contract.ts";
import { mysqlDdl } from "./ddl.test-helper.ts";
import { drizzleStore } from "./store.ts";
import { runDrizzleStoreTests } from "./store-tests.ts";

const url = process.env.PLUGBOARD_TEST_MYSQL_URL;
if (!url && process.env.npm_lifecycle_event === "test:mysql") {
  throw new Error("Set PLUGBOARD_TEST_MYSQL_URL to run the MySQL tests");
}

// A process time zone other than UTC, so the tests show timestamps are stored in UTC regardless.
process.env.TZ = "Asia/Kolkata";

const TABLES = ["pb_connector", "pb_connection", "pb_skill", "pb_skill_file", "pb_access_token"];

describe.skipIf(!url)("drizzleStore on MySQL", () => {
  const pool = mysql.createPool({
    uri: url ?? "",
    connectionLimit: 12,
    // The test server is a local container without TLS; MySQL 8's default password plugin
    // then needs the server's public key on the first connection.
    allowPublicKeyRetrieval: true,
  });
  const db = drizzle({ client: pool });

  beforeAll(async () => {
    for (const table of TABLES) await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
    for (const statement of await mysqlDdl()) await pool.query(statement);
  }, 120_000);
  afterAll(() => pool.end());

  async function makeStore() {
    for (const table of TABLES) await pool.query(`DELETE FROM \`${table}\``);
    return drizzleStore(db, { dialect: "mysql" });
  }

  runStoreContractTests(makeStore);
  runDrizzleStoreTests(makeStore);

  test("stores timestamps as datetime(3) in UTC", async () => {
    const store = await makeStore();
    const connector = await store.connectors.create(connectorRow());
    const cnx = await store.connections.upsertPending(connectionRow(connector.id));
    await store.connections.update("org_a", cnx.id, {
      expiresAt: new Date("2027-01-01T00:00:00.123Z"),
    });
    const [rows] = await pool.query(
      "SELECT DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s.%f') AS e FROM pb_connection WHERE id = ?",
      [cnx.id],
    );
    expect((rows as { e: string }[])[0]?.e).toBe("2027-01-01 00:00:00.123000");
  });
});
