// What the HTTP API and `caps.api` return (contracts.md §1.1). Secrets are never part of a view.

import type {
  AuthType,
  ConnectionScope,
  ConnectionStatus,
  ConnectorSource,
  HeaderDecl,
  Policy,
  Sharing,
  Skill,
} from "./types.ts";

export interface ConnectionView {
  id: string;
  scope: ConnectionScope;
  status: ConnectionStatus;
  authType: AuthType | null;
  accountLabel: string | null;
  /** ISO 8601. */
  expiresAt: string | null;
  updatedAt: string;
}

export interface ConnectorView {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  iconUrl: string | null;
  source: ConnectorSource;
  catalogId: string | null;
  url: string;
  sharing: Sharing;
  enabled: boolean;
  /** Declarations only, never values. */
  headers: HeaderDecl[] | null;
  /** Members may read it. */
  policy: Policy;
  /** Admins only; null for members. */
  client: { issuer: string; clientId: string } | null;
  /** The organization's shared connection. */
  shared: ConnectionView | null;
  /** The caller's personal connection. */
  personal: ConnectionView | null;
  toolsFetchedAt: string | null;
}

export interface RegistryResult {
  name: string;
  title: string | null;
  description: string | null;
  url: string;
  headers: HeaderDecl[] | null;
  repositoryUrl: string | null;
  verified: false;
}

export interface SkillView {
  id: string;
  scope: "org" | "personal";
  name: string;
  description: string;
  source: Skill["source"];
  revision: number;
  sizeBytes: number;
  enabled: boolean;
  updatedAt: string;
}

export interface TokenView {
  id: string;
  name: string;
  tokenPrefix: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}
