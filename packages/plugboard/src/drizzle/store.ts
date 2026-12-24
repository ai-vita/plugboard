// The production Store (contracts.md §4) on Drizzle, for Postgres and MySQL/TiDB.
//
// Both dialects share one implementation: the tables have the same columns and TypeScript
// types, so the code is written against the Postgres definitions and runs the MySQL ones
// through the same query builder. Shared code must therefore use only builder methods both
// dialects have (no `.returning()` or `onConflict*`); the contract suite runs on both in CI.
// Only two things differ, each in `DialectOps`: reading a row back after a write (Postgres has
// RETURNING; MySQL locks the row and re-reads it in the same transaction, without relying on
// affected-row counts, which differ between MySQL drivers) and the skill file upsert.
//
// Unique keys are enforced by the database, never by a read-then-write check, so concurrent
// writers cannot both win; a violation becomes `conflict` with the contract's field. Inside a
// transaction, a statement that may fail that way runs in a savepoint, because Postgres aborts
// the whole transaction on any error and the caller may catch the conflict and go on.

import { type AnyColumn, and, eq, inArray, is, type SQL, sql } from "drizzle-orm";
import { MySqlDatabase } from "drizzle-orm/mysql-core";
import { PgDatabase, type PgQueryResultHKT, type PgTable } from "drizzle-orm/pg-core";
import { PlugboardError } from "../core/errors.ts";
import { newId } from "../core/ids.ts";
import { ownerKey, type Store, skillRef, staleSkill } from "../core/store.ts";
import type {
  AccessToken,
  Connection,
  ConnectionPatch,
  Connector,
  ConnectorPatch,
  Skill,
  SkillPatch,
} from "../core/types.ts";
import {
  mysqlAccessToken,
  mysqlConnection,
  mysqlConnector,
  mysqlSkill,
  mysqlSkillFile,
} from "./mysql.ts";
import { pgAccessToken, pgConnection, pgConnector, pgSkill, pgSkillFile } from "./pg.ts";

export type DrizzleDialect = "pg" | "mysql";

export interface DrizzleStoreOptions {
  dialect: DrizzleDialect;
}

// Hosts pass their own database, typed with their own schema; any schema will do.
// biome-ignore lint/suspicious/noExplicitAny: the host's schema type is not ours to constrain.
type AnyPgDatabase = PgDatabase<any, any, any>;
// biome-ignore lint/suspicious/noExplicitAny: as above.
type AnyMySqlDatabase = MySqlDatabase<any, any, any, any>;

/** The internal view of either database: written against the Postgres query builder. */
type Db = PgDatabase<PgQueryResultHKT, Record<string, never>>;

const pgTables = {
  connector: pgConnector,
  connection: pgConnection,
  skill: pgSkill,
  skillFile: pgSkillFile,
  accessToken: pgAccessToken,
};
type Tables = typeof pgTables;
// Same column keys and TypeScript types as the Postgres tables (checked by the tests).
const mysqlTables = {
  connector: mysqlConnector,
  connection: mysqlConnection,
  skill: mysqlSkill,
  skillFile: mysqlSkillFile,
  accessToken: mysqlAccessToken,
} as unknown as Tables;

/** Keys a patch may set (contracts.md §1); a store ignores every other key. */
const CONNECTOR_PATCH = [
  "slug",
  "title",
  "description",
  "iconUrl",
  "catalogId",
  "source",
  "url",
  "sharing",
  "headers",
  "policy",
  "client",
  "tools",
  "enabled",
] as const satisfies readonly (keyof ConnectorPatch)[];
const CONNECTION_PATCH = [
  "status",
  "authType",
  "secrets",
  "expiresAt",
  "accountLabel",
  "credentialsVersion",
] as const satisfies readonly (keyof ConnectionPatch)[];
const SKILL_PATCH = [
  "name",
  "description",
  "source",
  "revision",
  "sizeBytes",
  "enabled",
] as const satisfies readonly (keyof SkillPatch)[];

function pick<T extends object>(patch: T, allowed: readonly string[]): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([k, v]) => v !== undefined && allowed.includes(k)),
  ) as Partial<T>;
}

/** Unique index name to the contract's `conflict` field. */
const UNIQUE_FIELDS: Record<string, string> = {
  pb_connector_org_slug_uq: "slug",
  pb_skill_org_owner_name_uq: "name",
  pb_access_token_hash_uq: "tokenHash",
  pb_connection_connector_owner_uq: "ownerUserId",
};

/**
 * The unique index a driver error violated, or null. Drizzle wraps driver errors, so this
 * walks the cause chain; it knows Postgres (SQLSTATE 23505, from pg, postgres.js and PGlite)
 * and MySQL/TiDB (ER_DUP_ENTRY, errno 1062), and finds the index by name in the error text.
 */
export function violatedUniqueIndex(error: unknown): string | null {
  let e: unknown = error;
  for (let depth = 0; depth < 8 && e && typeof e === "object"; depth++) {
    const err = e as Record<string, unknown>;
    if (err.code === "23505" || err.code === "ER_DUP_ENTRY" || err.errno === 1062) {
      const text = [err.constraint, err.constraint_name, err.sqlMessage, err.message]
        .filter((v) => typeof v === "string")
        .join(" ");
      return Object.keys(UNIQUE_FIELDS).find((name) => text.includes(name)) ?? null;
    }
    e = err.cause;
  }
  return null;
}

function asConflict(error: unknown): unknown {
  const index = violatedUniqueIndex(error);
  const field = index ? UNIQUE_FIELDS[index] : undefined;
  if (!field) return error;
  return new PlugboardError("conflict", `${field} is taken`, { field });
}

const notFound = (what: string) => new PlugboardError("not_found", `${what} not found`);

type ConnectorRow = Tables["connector"]["$inferSelect"];
type ConnectionRow = Tables["connection"]["$inferSelect"];
type SkillRow = Tables["skill"]["$inferSelect"];
type TokenRow = Tables["accessToken"]["$inferSelect"];

const toConnector = (row: ConnectorRow): Connector => row;
function toConnection({ ownerKey: _, ...row }: ConnectionRow): Connection {
  return row;
}
function toSkill({ ownerKey: _, ...row }: SkillRow): Skill {
  return row;
}
const toToken = (row: TokenRow): AccessToken => row;

interface Expected {
  counter: "version" | "revision";
  value: number;
}

interface DialectOps {
  /** Inserts one row of a table with an `id` primary key and returns it as stored. */
  insert<T extends Tables["connector" | "connection" | "skill" | "accessToken"]>(
    db: Db,
    table: T,
    values: T["$inferInsert"] & { id: string },
  ): Promise<T["$inferSelect"]>;
  /**
   * Updates the row `byId` selects and returns it as stored, or "missing" when `byId` matches
   * nothing. With `expected`, updates only when that counter of the stored row (`version` of a
   * connection, `revision` of a skill) has that value, else returns "stale".
   */
  update<T extends Tables["connector" | "connection" | "skill"]>(
    db: Db,
    table: T,
    set: Partial<T["$inferInsert"]> | Record<string, unknown>,
    byId: SQL,
    expected?: Expected,
  ): Promise<T["$inferSelect"] | "missing" | "stale">;
  upsertFile(db: Db, values: Tables["skillFile"]["$inferInsert"]): Promise<void>;
}

const pgOps: DialectOps = {
  async insert(db, table, values) {
    const [row] = await db
      .insert(table as PgTable)
      .values(values)
      .returning();
    return row as never;
  },
  async update(db, table, set, byId, expected) {
    const where = expected
      ? and(
          byId,
          eq(
            (table as unknown as Record<string, AnyColumn>)[expected.counter] as AnyColumn,
            expected.value,
          ),
        )
      : byId;
    // One statement, so the compare-and-swap is atomic.
    const [row] = await db
      .update(table as PgTable)
      .set(set)
      .where(where)
      .returning();
    if (row) return row as never;
    if (!expected) return "missing";
    const [exists] = await db
      .select({ one: sql`1` })
      .from(table as PgTable)
      .where(byId);
    return exists ? "stale" : "missing";
  },
  async upsertFile(db, values) {
    await db
      .insert(pgSkillFile)
      .values(values)
      .onConflictDoUpdate({
        target: [pgSkillFile.skillId, pgSkillFile.path],
        set: { content: values.content, size: values.size, updatedAt: values.updatedAt },
      });
  },
};

const mysqlOps: DialectOps = {
  async insert(db, table, values) {
    await db.insert(table as PgTable).values(values);
    const [row] = await db
      .select()
      .from(table as PgTable)
      .where(eq(table.id, values.id));
    return row as never;
  },
  update(db, table, set, byId, expected) {
    // A locking read sees the latest committed row (not the transaction's snapshot) and holds
    // it until commit, so the check, the write and the read-back see one version of the row.
    return db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(table as PgTable)
        .where(byId)
        .for("update");
      if (!before) return "missing";
      if (expected && (before as Record<string, unknown>)[expected.counter] !== expected.value) {
        return "stale";
      }
      await tx
        .update(table as PgTable)
        .set(set)
        .where(byId);
      const [row] = await tx
        .select()
        .from(table as PgTable)
        .where(byId);
      return row as never;
    });
  },
  async upsertFile(db, values) {
    await (db as unknown as AnyMySqlDatabase)
      .insert(mysqlSkillFile)
      .values(values)
      .onDuplicateKeyUpdate({
        set: { content: values.content, size: values.size, updatedAt: values.updatedAt },
      });
  },
};

/**
 * A `Store` on a Drizzle database whose schema includes the tables of `plugboard/drizzle`
 * for the same dialect (data-model.md, integration.md §6).
 */
export function drizzleStore(db: AnyPgDatabase, options: { dialect: "pg" }): Store;
export function drizzleStore(db: AnyMySqlDatabase, options: { dialect: "mysql" }): Store;
export function drizzleStore(
  db: AnyPgDatabase | AnyMySqlDatabase,
  options: DrizzleStoreOptions,
): Store {
  const expected = options.dialect === "pg" ? PgDatabase : MySqlDatabase;
  if (!is(db, expected)) {
    throw new TypeError(`drizzleStore: the database is not a ${options.dialect} Drizzle database`);
  }
  return createStore(
    db as unknown as Db,
    options.dialect === "pg" ? pgTables : mysqlTables,
    options.dialect === "pg" ? pgOps : mysqlOps,
    false,
  );
}

function createStore(db: Db, t: Tables, ops: DialectOps, inTransaction: boolean): Store {
  /** Runs `fn` atomically: a transaction, or a savepoint inside one. */
  const atomic = <T>(fn: (db: Db) => Promise<T>): Promise<T> =>
    db.transaction((tx) => fn(tx as unknown as Db));

  /**
   * Runs a write that may violate a unique key, mapping that to `conflict`. Inside a
   * transaction it runs in a savepoint, so the transaction survives a caught conflict.
   */
  async function unique<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    try {
      return await (inTransaction ? atomic(fn) : fn(db));
    } catch (error) {
      throw asConflict(error);
    }
  }

  const connectorById = (orgId: string, id: string) =>
    and(eq(t.connector.id, id), eq(t.connector.orgId, orgId)) as SQL;
  const connectionById = (orgId: string, id: string) =>
    and(eq(t.connection.id, id), eq(t.connection.orgId, orgId)) as SQL;
  const skillById = (orgId: string, id: string) =>
    and(eq(t.skill.id, id), eq(t.skill.orgId, orgId)) as SQL;

  /** With `latest`, a locking read: the newest committed row, not a transaction's snapshot. */
  async function findConnection(
    db: Db,
    orgId: string,
    connectorId: string,
    owner: string | null,
    latest = false,
  ) {
    const query = db
      .select()
      .from(t.connection)
      .where(
        and(
          eq(t.connection.orgId, orgId),
          eq(t.connection.connectorId, connectorId),
          eq(t.connection.ownerKey, ownerKey(owner)),
        ),
      );
    const [row] = await (latest ? query.for("share") : query);
    return row ? toConnection(row) : null;
  }

  /**
   * Deletes exactly the skills it returns refs for: a skill created between the read and the
   * delete stays, rather than being deleted without a ref and leaving its files behind.
   */
  async function deleteSkills(db: Db, where: SQL | undefined) {
    const rows = await db.select().from(t.skill).where(where);
    if (rows.length > 0) {
      await db.delete(t.skill).where(
        inArray(
          t.skill.id,
          rows.map((row) => row.id),
        ),
      );
    }
    return rows.map((row) => skillRef(toSkill(row)));
  }

  return {
    connectors: {
      async list(orgId) {
        const rows = await db.select().from(t.connector).where(eq(t.connector.orgId, orgId));
        return rows.map(toConnector);
      },
      async get(orgId, id) {
        const [row] = await db.select().from(t.connector).where(connectorById(orgId, id));
        return row ? toConnector(row) : null;
      },
      async create(row) {
        const now = new Date();
        const values = { ...row, id: newId("con"), createdAt: now, updatedAt: now };
        return toConnector(await unique((db) => ops.insert(db, t.connector, values)));
      },
      async update(orgId, id, patch) {
        const set = { ...pick(patch, CONNECTOR_PATCH), updatedAt: new Date() };
        const row = await unique((db) =>
          ops.update(db, t.connector, set, connectorById(orgId, id)),
        );
        if (row === "missing" || row === "stale") throw notFound("connector");
        return toConnector(row);
      },
      async delete(orgId, id) {
        await atomic(async (db) => {
          const [row] = await db
            .select({ id: t.connector.id })
            .from(t.connector)
            .where(connectorById(orgId, id));
          if (!row) return;
          await db
            .delete(t.connection)
            .where(and(eq(t.connection.orgId, orgId), eq(t.connection.connectorId, id)));
          await db.delete(t.connector).where(connectorById(orgId, id));
        });
      },
    },

    connections: {
      async listByConnector(orgId, connectorId) {
        const rows = await db
          .select()
          .from(t.connection)
          .where(and(eq(t.connection.orgId, orgId), eq(t.connection.connectorId, connectorId)));
        return rows.map(toConnection);
      },
      async listForUser(orgId, userId) {
        const owners = userId === null ? [""] : ["", userId];
        const rows = await db
          .select()
          .from(t.connection)
          .where(and(eq(t.connection.orgId, orgId), inArray(t.connection.ownerKey, owners)));
        return rows.map(toConnection);
      },
      async get(orgId, id) {
        const [row] = await db.select().from(t.connection).where(connectionById(orgId, id));
        return row ? toConnection(row) : null;
      },
      find: (orgId, connectorId, ownerUserId) =>
        findConnection(db, orgId, connectorId, ownerUserId),
      async upsertPending(row) {
        const now = new Date();
        const values = {
          ...row,
          id: newId("cnx"),
          ownerKey: ownerKey(row.ownerUserId),
          version: 0,
          credentialsVersion: 0,
          createdAt: now,
          updatedAt: now,
        };
        try {
          // The share lock on the connector keeps a concurrent connectors.delete from
          // removing it between the check and the insert, which would orphan the row.
          return await atomic(async (tx) => {
            const [connector] = await tx
              .select({ id: t.connector.id })
              .from(t.connector)
              .where(connectorById(row.orgId, row.connectorId))
              .for("share");
            if (!connector) throw notFound("connector");
            const existing = await findConnection(tx, row.orgId, row.connectorId, row.ownerUserId);
            if (existing) return existing;
            return toConnection(await ops.insert(tx, t.connection, values));
          });
        } catch (error) {
          if (violatedUniqueIndex(error) !== "pb_connection_connector_owner_uq") throw error;
          // A concurrent call created the row first: return that one, as the contract says.
          // The read must be a locking one: in a MySQL transaction a plain read would see the
          // snapshot from before the other call committed.
          const winner = await findConnection(
            db,
            row.orgId,
            row.connectorId,
            row.ownerUserId,
            true,
          );
          if (winner) return winner;
          throw asConflict(error);
        }
      },
      async update(orgId, id, patch, expectedVersion) {
        const set = {
          ...pick(patch, CONNECTION_PATCH),
          version: sql`${t.connection.version} + 1`,
          updatedAt: new Date(),
        };
        const expected =
          expectedVersion === undefined
            ? undefined
            : ({ counter: "version", value: expectedVersion } as const);
        const row = await unique((db) =>
          ops.update(db, t.connection, set, connectionById(orgId, id), expected),
        );
        if (row === "missing") throw notFound("connection");
        if (row === "stale") return null;
        return toConnection(row);
      },
      async delete(orgId, id) {
        await db.delete(t.connection).where(connectionById(orgId, id));
      },
    },

    skills: {
      async list(orgId, userId) {
        const owners = userId === null ? [""] : ["", userId];
        const rows = await db
          .select()
          .from(t.skill)
          .where(and(eq(t.skill.orgId, orgId), inArray(t.skill.ownerKey, owners)));
        return rows.map(toSkill);
      },
      async get(orgId, id) {
        const [row] = await db.select().from(t.skill).where(skillById(orgId, id));
        return row ? toSkill(row) : null;
      },
      async create(row) {
        const now = new Date();
        const values = {
          ...row,
          id: newId("skl"),
          ownerKey: ownerKey(row.ownerUserId),
          createdAt: now,
          updatedAt: now,
        };
        return toSkill(await unique((db) => ops.insert(db, t.skill, values)));
      },
      async update(orgId, id, patch, expectedRevision) {
        const set = { ...pick(patch, SKILL_PATCH), updatedAt: new Date() };
        const expected =
          expectedRevision === undefined
            ? undefined
            : ({ counter: "revision", value: expectedRevision } as const);
        const row = await unique((db) =>
          ops.update(db, t.skill, set, skillById(orgId, id), expected),
        );
        if (row === "missing") throw notFound("skill");
        if (row === "stale") throw staleSkill();
        return toSkill(row);
      },
      async delete(orgId, id) {
        await db.delete(t.skill).where(skillById(orgId, id));
      },
    },

    skillFiles: {
      async list(skillId) {
        const rows = await db
          .select({ path: t.skillFile.path, size: t.skillFile.size })
          .from(t.skillFile)
          .where(eq(t.skillFile.skillId, skillId));
        // By code unit, like the in-memory store, whatever the database collation.
        return rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      },
      async read(skillId, path) {
        const [row] = await db
          .select({ content: t.skillFile.content })
          .from(t.skillFile)
          .where(and(eq(t.skillFile.skillId, skillId), eq(t.skillFile.path, path)));
        return row ? row.content : null;
      },
      async write(skillId, path, content) {
        const now = new Date();
        await ops.upsertFile(db, {
          skillId,
          path,
          content,
          size: content.byteLength,
          createdAt: now,
          updatedAt: now,
        });
      },
      async delete(skillId, path) {
        await db
          .delete(t.skillFile)
          .where(
            path === undefined
              ? eq(t.skillFile.skillId, skillId)
              : and(eq(t.skillFile.skillId, skillId), eq(t.skillFile.path, path)),
          );
      },
    },

    tokens: {
      async list(orgId, userId) {
        const rows = await db
          .select()
          .from(t.accessToken)
          .where(and(eq(t.accessToken.orgId, orgId), eq(t.accessToken.userId, userId)));
        return rows.map(toToken);
      },
      async create(row) {
        const now = new Date();
        const values = { ...row, id: newId("pat"), createdAt: now, updatedAt: now };
        return toToken(await unique((db) => ops.insert(db, t.accessToken, values)));
      },
      async findByHash(hash) {
        const [row] = await db
          .select()
          .from(t.accessToken)
          .where(eq(t.accessToken.tokenHash, hash));
        return row ? toToken(row) : null;
      },
      async touch(id, at) {
        await db
          .update(t.accessToken)
          .set({ lastUsedAt: at, updatedAt: new Date() })
          .where(eq(t.accessToken.id, id));
      },
      async delete(orgId, userId, id) {
        await db
          .delete(t.accessToken)
          .where(
            and(
              eq(t.accessToken.id, id),
              eq(t.accessToken.orgId, orgId),
              eq(t.accessToken.userId, userId),
            ),
          );
      },
    },

    async purge({ orgId, userId }) {
      if ((orgId === undefined && userId === undefined) || orgId === "" || userId === "") {
        throw new PlugboardError("validation", "purge needs a non-empty orgId, userId or both", {
          issues: [],
        });
      }
      return atomic(async (db) => {
        if (userId === undefined) {
          // A whole organization (orgId is set here).
          const org = orgId as string;
          await db.delete(t.connection).where(eq(t.connection.orgId, org));
          await db.delete(t.connector).where(eq(t.connector.orgId, org));
          const skills = await deleteSkills(db, eq(t.skill.orgId, org));
          await db.delete(t.accessToken).where(eq(t.accessToken.orgId, org));
          return { skills };
        }
        // What the user owns, in every organization or in one. Shared rows stay.
        const inOrg = (column: AnyColumn) => (orgId === undefined ? undefined : eq(column, orgId));
        await db
          .delete(t.connection)
          .where(and(eq(t.connection.ownerUserId, userId), inOrg(t.connection.orgId)));
        const skills = await deleteSkills(
          db,
          and(eq(t.skill.ownerUserId, userId), inOrg(t.skill.orgId)),
        );
        await db
          .delete(t.accessToken)
          .where(and(eq(t.accessToken.userId, userId), inOrg(t.accessToken.orgId)));
        return { skills };
      });
    },

    transaction(fn) {
      return db.transaction((tx) => fn(createStore(tx as unknown as Db, t, ops, true)));
    },
  };
}
