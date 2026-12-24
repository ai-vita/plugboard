// Shared domain types of contracts.md §1, the row types of data-model.md, and the
// types of integration.md, skills.md §4 and runtime.md that several modules use.
// Changing one needs the same change in contracts.md (AGENTS.md).

import type { Client, FetchLike, StoredOAuthTokens } from "@modelcontextprotocol/client";
import type { AuthRequiredDetails } from "./errors.ts";
import type { RuntimeAuthProvider } from "./oauth/runtime-provider.ts";

// ---------------------------------------------------------------------------
// Domain types (contracts.md §1)

export type Tier = "allow" | "ask" | "block";
export type Sharing = "shared" | "personal" | "both";
export type ConnectionScope = "shared" | "personal";
export type ConnectionStatus = "pending" | "active" | "needs_reauth";
export type AuthType = "none" | "headers" | "oauth";
export type ConnectorSource = "curated" | "registry" | "custom";

export interface Policy {
  /** Connector-wide default; absent = the hint rule (connections.md §3). */
  default?: Tier;
  /** Keyed by the server's own tool name. */
  tools?: Record<string, Tier>;
  /** Default "list" (gateway.md §4). */
  gatewayAsk?: "list" | "hide";
}

/** Based on the MCP registry's KeyValueInput, so registry entries map directly. */
export interface HeaderDecl {
  name: string;
  description?: string;
  /** Default true. */
  isRequired?: boolean;
  /** Default true. */
  isSecret?: boolean;
  /** Template such as "Bearer {api_key}"; absent = the user enters the whole value. */
  value?: string;
  variables?: Record<
    string,
    { description?: string; isRequired?: boolean; isSecret?: boolean; default?: string }
  >;
}

export interface CatalogEntry {
  /** Matches the slug rule (contracts.md §3), unique; the default connector slug. */
  id: string;
  title: string;
  description: string;
  /** https Streamable HTTP endpoint. */
  url: string;
  iconUrl?: string;
  homepage?: string;
  /** What the curated entry was verified with. */
  auth: AuthType;
  /** When auth = "headers". */
  headers?: HeaderDecl[];
  /** The authorization server supports neither CIMD nor open DCR. */
  requiresPreregisteredClient?: boolean;
  /** Suggested default, "both" when absent. */
  sharing?: Sharing;
  tags?: string[];
}

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  title?: string;
}

/** MCP tool definition as listed by the server. */
export interface ToolDef {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations;
}

export interface ToolCache {
  tools: ToolDef[];
  /** ISO 8601. */
  fetchedAt: string;
}

// ---------------------------------------------------------------------------
// Secrets

/**
 * An encryption envelope (`pb1.<kid>.<iv>.<ciphertext>.<tag>`, auth.md §3.1) whose plaintext
 * is JSON of `T`. Stores keep it as opaque text; only the core encrypts and decrypts, because
 * the AAD names the row (`connection-secrets:<id>`, `connector-client:<id>`). The brand is
 * required, so a plain string (say, unencrypted JSON) is not assignable: only `encryptJson`
 * makes one, and a store declares its column with this type.
 */
declare const encrypted: unique symbol;
export type Encrypted<T> = string & { readonly [encrypted]: T };

export interface ConnectionSecrets {
  /** Exactly what the MCP SDK passes to saveTokens (issuer-stamped). */
  tokens?: StoredOAuthTokens;
  /** The OAuth client used at connect; runtime refreshes with exactly this one (auth.md §1.2). */
  client?: {
    kind: "preregistered" | "cimd" | "dcr";
    issuer: string;
    client_id: string;
    /** DCR or pre-registered confidential client. */
    client_secret?: string;
    /** A DCR client's registered method, so a refresh authenticates the way it was registered. */
    token_endpoint_auth_method?: string;
  };
  /** Rendered header values (auth.md §2). */
  headers?: Record<string, string>;
}

/** Admin-entered pre-registered client, bound to its issuer. */
export interface ConnectorClient {
  issuer: string;
  clientId: string;
  clientSecret?: string;
}

// ---------------------------------------------------------------------------
// Rows (data-model.md), camelCase. Timestamps are Dates; encrypted columns are envelopes.

export interface Connector {
  id: string;
  orgId: string;
  slug: string;
  title: string;
  description: string | null;
  iconUrl: string | null;
  catalogId: string | null;
  source: ConnectorSource;
  url: string;
  sharing: Sharing;
  headers: HeaderDecl[] | null;
  policy: Policy;
  client: Encrypted<ConnectorClient> | null;
  tools: ToolCache | null;
  enabled: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface Connection {
  id: string;
  orgId: string;
  connectorId: string;
  /** null for the shared connection. */
  ownerUserId: string | null;
  status: ConnectionStatus;
  authType: AuthType | null;
  secrets: Encrypted<ConnectionSecrets> | null;
  expiresAt: Date | null;
  accountLabel: string | null;
  /** Incremented by the store on every update; compare-and-swap (auth.md §3.3). */
  version: number;
  /** Incremented by the caller when credentials change (connect, new header values). */
  credentialsVersion: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export type SkillSource =
  | { type: "github"; repo: string; path: string; ref: string; commit: string }
  | { type: "upload" }
  | { type: "authored" };

export interface Skill {
  id: string;
  orgId: string;
  /** null for organization skills. */
  ownerUserId: string | null;
  name: string;
  description: string;
  source: SkillSource;
  revision: number;
  sizeBytes: number;
  enabled: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SkillFileEntry {
  skillId: string;
  path: string;
  content: Uint8Array;
  size: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AccessToken {
  id: string;
  orgId: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  /** SHA-256 hex of the token. */
  tokenHash: string;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

type Generated = "id" | "createdAt" | "updatedAt";

/**
 * `client` and `secrets` are null at create: their AAD names the row id, which the store
 * generates, so the core encrypts them in an update afterwards.
 */
export type NewConnector = Omit<Connector, Generated | "client"> & { client: null };
/** The store starts `version` and `credentialsVersion` at 0. */
export type NewConnection = Omit<
  Connection,
  Generated | "version" | "credentialsVersion" | "secrets"
> & { secrets: null };
export type NewSkill = Omit<Skill, Generated>;
export type NewAccessToken = Omit<AccessToken, Generated>;

/** Fields an update may change; ids, scoping and the store's own counters stay fixed. */
export type ConnectorPatch = Partial<Omit<Connector, Generated | "orgId" | "createdBy">>;
export type ConnectionPatch = Partial<
  Omit<Connection, Generated | "orgId" | "connectorId" | "ownerUserId" | "version" | "createdBy">
>;
export type SkillPatch = Partial<Omit<Skill, Generated | "orgId" | "ownerUserId" | "createdBy">>;

export type ResourceRef =
  | { type: "connector"; id: string }
  | { type: "connection"; connectorId: string; scope: ConnectionScope; ownerUserId: string | null }
  | { type: "skill"; id: string; ownerUserId: string | null }
  | { type: "token"; id: string; userId: string };

export type McpClient = Client;

// ---------------------------------------------------------------------------
// Host context and permissions (integration.md §4, §5)

export type Role = "admin" | "member";

export interface Context {
  userId: string;
  orgId: string;
  role: Role;
}

export type Action =
  | "catalog.read"
  | "connector.read"
  | "connector.manage"
  | "connection.shared.manage"
  | "connection.personal.manage"
  | "skill.read"
  | "skill.org.manage"
  | "skill.personal.manage"
  | "token.manage";

// ---------------------------------------------------------------------------
// Skill files (skills.md §4)

export interface SkillRef {
  id: string;
  orgId: string;
  ownerUserId: string | null;
  name: string;
}

export interface SkillFiles {
  list(skill: SkillRef): Promise<{ path: string; size: number }[]>;
  read(skill: SkillRef, path: string): Promise<Uint8Array | null>;
  write(skill: SkillRef, path: string, content: Uint8Array): Promise<void>;
  /** No path = every file of the skill. */
  delete(skill: SkillRef, path?: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Runtime (runtime.md §1, §4)

export interface Runtime {
  orgId: string;
  userId: string | null;
  /** One per contributing connector (connections.md §1). */
  connections: RuntimeConnection[];
  lookup(
    exposedName: string,
  ): { connection: RuntimeConnection; serverToolName: string } | undefined;
}

export interface RuntimeConnection {
  connector: { id: string; slug: string; title: string };
  connectionId: string | null;
  /** With `connectionId`, the key for caching clients; null without a connection row. */
  credentialsVersion: number | null;
  /** The connector's policy, for `gatewayAsk` (gateway.md §4). */
  policy: Policy;
  state: "ready" | "auth_required";
  /** When state = "auth_required". */
  authRequired?: AuthRequiredDetails;
  /** When state = "ready". */
  transport?: {
    url: string;
    /** Checked fetch; adds API-key headers when auth_type = headers. */
    fetch: FetchLike;
    /** Runtime-mode auth provider (auth.md §1.4) when auth_type = oauth. */
    authProvider?: RuntimeAuthProvider;
    /**
     * Removes the credentials that `fetch`, or a client that `caps.connect` returned for this
     * connection, sent from an error text.
     */
    redact(text: string): string;
  };
  cachedTools: ToolDef[];
  /** resolveTier with this connector's policy. */
  tier(tool: ToolDef): Tier;
  /** Undefined for a tool that is left out because its name is taken (runtime.md §1). */
  exposedName(serverToolName: string): string | undefined;
  /** updateToolCache after a live listing (connections.md §2); logs a failure, never throws. */
  noteTools(tools: ToolDef[]): Promise<void>;
}

export interface ToolCallEvent {
  orgId: string;
  userId: string | null;
  connectorId: string;
  connectionId: string | null;
  /** Server tool name. */
  tool: string;
  exposedName: string;
  via: "harness" | "gateway";
  /** The arguments; the host decides what to store. */
  input: unknown;
  ok: boolean;
  error?: { code: string; message: string };
  durationMs: number;
}

// ---------------------------------------------------------------------------
// Shared utilities (contracts.md §5, §6)

/** From `createCrypto` (auth.md §3.1). Not named Crypto, which is WebCrypto's global type. */
export interface Cipher {
  encrypt(plaintext: string, aad: string): string;
  decrypt(envelope: string, aad: string): string;
}

/**
 * What a checked fetch is for; it picks the total timeout and the response limit (security.md §1).
 * `download` is for archives the caller streams and limits itself, such as skill tarballs.
 */
export type FetchPurpose = "mcp" | "discovery" | "metadata" | "download";

/** The only fetch that touches a user- or server-supplied URL (security.md §1). */
export type CheckedFetch = (
  input: string | URL,
  init: RequestInit & { purpose: FetchPurpose },
) => Promise<Response>;

export type { AuthRequiredDetails };
