// Owner: the OAuth connect issue (#6). Choosing the OAuth client at connect (auth.md §1.2) and the
// client ID metadata document that CIMD points to.

import {
  type AuthorizationServerMetadata,
  type OAuthClientMetadata,
  RegistrationRejectedError,
} from "@modelcontextprotocol/client";
import type { ResolvedConfig } from "../config.ts";
import { aad, decryptJson } from "../encrypted.ts";
import { PlugboardError } from "../errors.ts";
import type {
  Cipher,
  Connection,
  ConnectionSecrets,
  Connector,
  ConnectorClient,
} from "../types.ts";
import type { FlowClient } from "./flow-cookie.ts";

/** Issuers name the same server when they differ only by one trailing slash (RFC 8414 §3.3). */
export function issuersMatch(a: string, b: string): boolean {
  return (
    a === b ||
    (a.endsWith("/") && a.slice(0, -1) === b) ||
    (b.endsWith("/") && b.slice(0, -1) === a)
  );
}

const callbackUrl = (config: ResolvedConfig) =>
  `${config.baseURL}${config.basePath}/oauth/callback`;
export const clientDocumentUrl = (config: ResolvedConfig) =>
  `${config.baseURL}${config.basePath}/oauth/client.json`;
export { callbackUrl };

/** The CIMD document served at `GET /oauth/client.json` (auth.md §1.2). */
export function clientMetadataDocument(config: ResolvedConfig): Record<string, unknown> {
  return {
    client_id: clientDocumentUrl(config),
    client_name: config.appName,
    client_uri: config.baseURL,
    redirect_uris: [callbackUrl(config)],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** The provider's `clientMetadata`: the CIMD document's fields plus `application_type` (auth.md §1.4). */
export function clientMetadata(config: ResolvedConfig): OAuthClientMetadata {
  const { client_id: _clientId, ...fields } = clientMetadataDocument(config);
  return { ...fields, application_type: "web" } as OAuthClientMetadata;
}

/** A pre-registered client for this issuer: from `config.clients`, else the connector's own. */
export function preregisteredClient(
  config: ResolvedConfig,
  crypto: Cipher,
  connector: Connector,
  issuer: string,
): ConnectorClient | null {
  for (const [key, client] of Object.entries(config.clients ?? {})) {
    if (issuersMatch(key, issuer)) return { issuer, ...client };
  }
  if (connector.client) {
    const stored = decryptJson(crypto, connector.client, aad.connectorClient(connector.id));
    if (issuersMatch(stored.issuer, issuer)) return stored;
  }
  return null;
}

/** 4xx answers that say "not now" instead of "no": a later attempt may succeed. */
const TRANSIENT_STATUSES: readonly number[] = [408, 425, 429];

/**
 * Whether the authorization server refused to register a client, as vendors do that accept only
 * approved ones: then an admin is asked for a pre-registered client (auth.md §1.2). A network or server
 * error is not a refusal.
 */
export function isRegistrationRefused(error: unknown): error is RegistrationRejectedError {
  return (
    error instanceof RegistrationRejectedError &&
    error.status >= 400 &&
    error.status < 500 &&
    !TRANSIENT_STATUSES.includes(error.status)
  );
}

export interface ChosenClient {
  /** What the flow cookie and later `secrets.client` record. Set once the SDK has the client. */
  client: FlowClient | null;
  kind: FlowClient["kind"];
  /** `clientMetadataUrl` for the provider, only for CIMD. */
  clientMetadataUrl?: string;
}

/**
 * Chooses the OAuth client in the order of MCP spec 2026-07-28 (auth.md §1.2): pre-registered,
 * CIMD, DCR (reusing the connection's own DCR client for the same issuer), else
 * `client_registration_required`. For CIMD and a new DCR registration `client` is null: the SDK
 * fills it in through `saveClientInformation`.
 */
export function chooseClient(input: {
  config: ResolvedConfig;
  crypto: Cipher;
  connector: Connector;
  connection: Connection;
  issuer: string;
  metadata: AuthorizationServerMetadata | undefined;
}): ChosenClient {
  const { config, crypto, connector, connection, issuer, metadata } = input;
  const pre = preregisteredClient(config, crypto, connector, issuer);
  if (pre) {
    return {
      kind: "preregistered",
      client: {
        kind: "preregistered",
        issuer,
        client_id: pre.clientId,
        ...(pre.clientSecret !== undefined && { client_secret: pre.clientSecret }),
      },
    };
  }
  if (
    new URL(config.baseURL).protocol === "https:" &&
    metadata?.client_id_metadata_document_supported === true
  ) {
    return { kind: "cimd", client: null, clientMetadataUrl: clientDocumentUrl(config) };
  }
  if (metadata?.registration_endpoint) {
    const stored: ConnectionSecrets | null = connection.secrets
      ? decryptJson(crypto, connection.secrets, aad.connectionSecrets(connection.id))
      : null;
    const own = stored?.client;
    if (own?.kind === "dcr" && issuersMatch(own.issuer, issuer))
      return { kind: "dcr", client: own };
    return { kind: "dcr", client: null };
  }
  throw new PlugboardError(
    "client_registration_required",
    "The authorization server needs a pre-registered OAuth client",
    { issuer },
  );
}
