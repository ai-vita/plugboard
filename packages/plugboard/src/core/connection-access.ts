// Owner: #32 (connections). Which action and resource managing a connection is (integration.md §5),
// for connecting it (modules/oauth.ts) and for renaming and disconnecting it
// (modules/connections.ts).

import type { Action, ConnectionScope, ResourceRef } from "./types.ts";

export const manageAction = (scope: ConnectionScope): Action =>
  scope === "shared" ? "connection.shared.manage" : "connection.personal.manage";

export const connectionRef = (
  connectorId: string,
  scope: ConnectionScope,
  ownerUserId: string | null,
): ResourceRef => ({ type: "connection", connectorId, scope, ownerUserId });
