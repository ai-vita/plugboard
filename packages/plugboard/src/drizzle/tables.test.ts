import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig as getMySqlTableConfig } from "drizzle-orm/mysql-core";
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core";
import { expect, test } from "vitest";
import * as mysql from "./mysql.ts";
import * as pg from "./pg.ts";

const pairs = [
  [pg.pgConnector, mysql.mysqlConnector],
  [pg.pgConnection, mysql.mysqlConnection],
  [pg.pgSkill, mysql.mysqlSkill],
  [pg.pgSkillFile, mysql.mysqlSkillFile],
  [pg.pgAccessToken, mysql.mysqlAccessToken],
] as const;

// The store runs both dialects through one implementation written against the Postgres
// tables, so the two definitions must stay in step.
test.each(pairs)("%s has the same columns, keys and indexes in both dialects", (p, m) => {
  expect(getTableName(m)).toBe(getTableName(p));
  const columns = (t: typeof p | typeof m) =>
    Object.fromEntries(
      Object.entries(getTableColumns(t)).map(([key, c]) => [
        key,
        { name: c.name, notNull: c.notNull, primary: c.primary, hasDefault: c.hasDefault },
      ]),
    );
  expect(columns(m)).toEqual(columns(p));
  const pc = getPgTableConfig(p);
  const mc = getMySqlTableConfig(m);
  const indexes = (list: { config: { name?: string; unique?: boolean; columns: unknown[] } }[]) =>
    list
      .map((i) => ({
        name: i.config.name,
        unique: i.config.unique ?? false,
        columns: (i.config.columns as { name: string }[]).map((c) => c.name),
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  expect(indexes(mc.indexes)).toEqual(indexes(pc.indexes));
  const pks = (list: { getName(): string; columns: { name: string }[] }[]) =>
    list.map((k) => ({ name: k.getName(), columns: k.columns.map((c) => c.name) }));
  expect(pks(mc.primaryKeys)).toEqual(pks(pc.primaryKeys));
});

test("every table is named with the pb_ prefix", () => {
  for (const [p] of pairs) expect(getTableName(p)).toMatch(/^pb_/);
});
