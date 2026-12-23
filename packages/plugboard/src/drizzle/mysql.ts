// MySQL and TiDB tables of data-model.md. A host adds them to its drizzle-kit schema
// (integration.md §6); `drizzleStore(db, { dialect: "mysql" })` reads and writes them.
//
// Timestamps are datetime(3) in UTC (Drizzle writes and reads them as UTC strings), which
// avoids timestamp's 2038 limit. Identifier columns use utf8mb4_bin: the default collation is
// case- and accent-insensitive, so host user ids that differ only in case would match each other.
// utf8mb4_bin still ignores trailing spaces (data-model.md §6).

import {
  boolean,
  customType,
  datetime,
  index,
  int,
  json,
  mediumtext,
  mysqlTable,
  primaryKey,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import type {
  ConnectionSecrets,
  ConnectorClient,
  Encrypted,
  HeaderDecl,
  Policy,
  SkillSource,
  ToolCache,
} from "../core/types.ts";
import { AUTH_TYPES, fromBuffer, SHARING, SOURCES, STATUSES, toBuffer } from "./enums.ts";

/** An exact-match string column: `varchar` or `char` with the binary collation. */
const exact = customType<{ data: string; config: { length: number; fixed?: boolean } }>({
  dataType: (config) =>
    `${config?.fixed ? "char" : "varchar"}(${config?.length ?? 255}) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
});

const id = (name: string) => exact(name, { length: 32 });
const hostId = (name: string) => exact(name, { length: 255 });
const at = (name: string) => datetime(name, { fsp: 3, mode: "date" });
const timestamps = {
  createdAt: at("created_at").notNull(),
  updatedAt: at("updated_at").notNull(),
};

const mediumblob = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "mediumblob",
  toDriver: toBuffer,
  fromDriver: fromBuffer,
});

export const mysqlConnector = mysqlTable(
  "pb_connector",
  {
    id: id("id").primaryKey(),
    orgId: hostId("org_id").notNull(),
    slug: exact("slug", { length: 24 }).notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    description: text("description"),
    iconUrl: text("icon_url"),
    catalogId: varchar("catalog_id", { length: 64 }),
    source: varchar("source", { length: 16, enum: SOURCES }).notNull(),
    url: text("url").notNull(),
    sharing: varchar("sharing", { length: 16, enum: SHARING }).notNull(),
    headers: json("headers").$type<HeaderDecl[]>(),
    policy: json("policy").$type<Policy>().notNull(),
    client: mediumtext("client").$type<Encrypted<ConnectorClient>>(),
    tools: json("tools").$type<ToolCache>(),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: hostId("created_by").notNull(),
    ...timestamps,
  },
  // The unique key leads with org_id, so it is also the org_id index.
  (t) => [uniqueIndex("pb_connector_org_slug_uq").on(t.orgId, t.slug)],
);

export const mysqlConnection = mysqlTable(
  "pb_connection",
  {
    id: id("id").primaryKey(),
    orgId: hostId("org_id").notNull(),
    connectorId: id("connector_id").notNull(),
    ownerUserId: hostId("owner_user_id"),
    ownerKey: hostId("owner_key").notNull(),
    status: varchar("status", { length: 16, enum: STATUSES }).notNull(),
    authType: varchar("auth_type", { length: 16, enum: AUTH_TYPES }),
    secrets: mediumtext("secrets").$type<Encrypted<ConnectionSecrets>>(),
    expiresAt: at("expires_at"),
    accountLabel: varchar("account_label", { length: 255 }),
    version: int("version").notNull().default(0),
    credentialsVersion: int("credentials_version").notNull().default(0),
    createdBy: hostId("created_by").notNull(),
    ...timestamps,
  },
  // The unique key leads with connector_id, so it is also the connector_id index.
  (t) => [
    uniqueIndex("pb_connection_connector_owner_uq").on(t.connectorId, t.ownerKey),
    index("pb_connection_org_idx").on(t.orgId),
  ],
);

export const mysqlSkill = mysqlTable(
  "pb_skill",
  {
    id: id("id").primaryKey(),
    orgId: hostId("org_id").notNull(),
    ownerUserId: hostId("owner_user_id"),
    ownerKey: hostId("owner_key").notNull(),
    name: exact("name", { length: 64 }).notNull(),
    description: varchar("description", { length: 1024 }).notNull(),
    source: json("source").$type<SkillSource>().notNull(),
    revision: int("revision").notNull(),
    sizeBytes: int("size_bytes").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: hostId("created_by").notNull(),
    ...timestamps,
  },
  // The unique key leads with org_id, so it is also the org_id index.
  (t) => [uniqueIndex("pb_skill_org_owner_name_uq").on(t.orgId, t.ownerKey, t.name)],
);

export const mysqlSkillFile = mysqlTable(
  "pb_skill_file",
  {
    skillId: id("skill_id").notNull(),
    path: exact("path", { length: 512 }).notNull(),
    content: mediumblob("content").notNull(),
    size: int("size").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ name: "pb_skill_file_pk", columns: [t.skillId, t.path] })],
);

export const mysqlAccessToken = mysqlTable(
  "pb_access_token",
  {
    id: id("id").primaryKey(),
    orgId: hostId("org_id").notNull(),
    userId: hostId("user_id").notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    tokenPrefix: varchar("token_prefix", { length: 16 }).notNull(),
    tokenHash: exact("token_hash", { length: 64, fixed: true }).notNull(),
    expiresAt: at("expires_at"),
    lastUsedAt: at("last_used_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("pb_access_token_hash_uq").on(t.tokenHash),
    index("pb_access_token_org_user_idx").on(t.orgId, t.userId),
  ],
);
