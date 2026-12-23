// Builds the API views of connectors and connections (contracts.md §1.1) from store rows.
// Owner: #8 (connectors). The connections module reuses `connectionView`.

import { aad, decryptJson } from "./encrypted.ts";
import type { Cipher, Connection, ConnectionScope, Connector } from "./types.ts";
import type { ConnectionView, ConnectorView } from "./views.ts";

/** A connection row as its view: never its secrets. */
export function connectionView(row: Connection): ConnectionView {
  const scope: ConnectionScope = row.ownerUserId === null ? "shared" : "personal";
  return {
    id: row.id,
    scope,
    status: row.status,
    authType: row.authType,
    accountLabel: row.accountLabel,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface ConnectorViewOptions {
  /** The caller's user id: picks the caller's personal connection out of `connections`. */
  userId: string;
  /** The connector's connections the caller may see (shared and the caller's personal). */
  connections: readonly Connection[];
  /**
   * Set only for callers allowed to manage the connector (admins by default): the view then
   * shows the pre-registered client's issuer and id, never its secret.
   */
  cipher?: Cipher;
}

/** A connector row as its view: header declarations without values, no client secret. */
export function connectorView(row: Connector, options: ConnectorViewOptions): ConnectorView {
  const mine = options.connections.filter((c) => c.connectorId === row.id);
  const shared = mine.find((c) => c.ownerUserId === null);
  const personal = mine.find((c) => c.ownerUserId === options.userId);
  let client: ConnectorView["client"] = null;
  if (options.cipher && row.client) {
    const { issuer, clientId } = decryptJson(
      options.cipher,
      row.client,
      aad.connectorClient(row.id),
    );
    client = { issuer, clientId };
  }
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    iconUrl: row.iconUrl,
    source: row.source,
    catalogId: row.catalogId,
    url: row.url,
    sharing: row.sharing,
    enabled: row.enabled,
    headers: row.headers ? structuredClone(row.headers) : null,
    policy: structuredClone(row.policy),
    client,
    shared: shared ? connectionView(shared) : null,
    personal: personal ? connectionView(personal) : null,
    toolsFetchedAt: row.tools?.fetchedAt ?? null,
  };
}
