import { mkdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import * as schema from "./schema";

function createDb() {
  const dataDir = path.resolve(
    /* turbopackIgnore: true */ process.cwd(),
    // `||`: an empty value, as a copied .env.example gives, must not mean the app folder.
    process.env.PLUGBOARD_DATA_DIR || ".data/pglite",
  );
  mkdirSync(dataDir, { recursive: true });
  return drizzle({ client: new PGlite(dataDir), schema });
}

export type Db = ReturnType<typeof createDb>;

// PGlite keeps one in-process Postgres per data directory, and two instances on one directory
// corrupt it. Next.js loads this module more than once (instrumentation, route bundles, dev
// reloads) and imports it in build workers, so the database opens lazily, once per process,
// and lives on globalThis.
const globalForDb = globalThis as typeof globalThis & {
  plugboardExampleDb?: { db: Db; migrated?: Promise<void> };
};

function state() {
  globalForDb.plugboardExampleDb ??= { db: createDb() };
  return globalForDb.plugboardExampleDb;
}

export function getDb(): Db {
  return state().db;
}

/** Applies the migrations in `drizzle/` once per process (instrumentation.ts calls it at start). */
export function migrateDb(): Promise<void> {
  const s = state();
  s.migrated ??= migrate(s.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return s.migrated;
}
