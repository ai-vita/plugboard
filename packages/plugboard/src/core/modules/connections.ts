// Owner: #32 (connections). Implements the routes of the route table whose module is
// "connections": a connector's tools, and renaming and disconnecting a connection
// (connections.md §2, §4; http-api.md §1). The generated route wrappers are enough, so the module
// has no routes.

import type { Api } from "../api.ts";
import { connectionRef, manageAction } from "../connection-access.ts";
import { connectionView } from "../connector-view.ts";
import { PlugboardError } from "../errors.ts";
import type { Module, ModuleDeps } from "../module.ts";
import { accountLabelSchema } from "../schemas.ts";
import type { Connection, ConnectionScope, Context } from "../types.ts";

/**
 * The organization's shared connection, or the caller's own, after checking that the caller may
 * manage it. A personal scope always means the caller, so no input can name another member's.
 */
async function loadManaged(
  deps: ModuleDeps,
  ctx: Context,
  connectorId: string,
  scope: ConnectionScope,
): Promise<Connection> {
  const ownerUserId = scope === "shared" ? null : ctx.userId;
  // Authorized before loading, so a member gets forbidden, not a hint about what exists.
  await deps.authorize(ctx, manageAction(scope), connectionRef(connectorId, scope, ownerUserId));
  const row = await deps.store.connections.find(ctx.orgId, connectorId, ownerUserId);
  if (!row) throw new PlugboardError("not_found", "Connection not found");
  return row;
}

function connectionsApi(deps: ModuleDeps): Partial<Api["connections"]> {
  const { store } = deps;
  return {
    async update(ctx, input) {
      // `caps.api` callers skip the route schemas.
      const label = accountLabelSchema.safeParse(input.accountLabel);
      if (!label.success) {
        throw new PlugboardError("validation", "Invalid account label", {
          issues: label.error.issues.map((issue) => ({ ...issue, path: ["accountLabel"] })),
        });
      }
      const row = await loadManaged(deps, ctx, input.id, input.scope);
      // No expected version: a rename never conflicts, and a token refresh that runs meanwhile
      // writes again (auth.md §3.3).
      const updated = await store.connections.update(ctx.orgId, row.id, {
        accountLabel: label.data,
      });
      if (!updated) throw new PlugboardError("not_found", "Connection not found");
      return connectionView(updated);
    },

    async delete(ctx, input) {
      const row = await loadManaged(deps, ctx, input.id, input.scope);
      // The secrets go with the row; nothing is revoked at the vendor (http-api.md §1).
      await store.connections.delete(ctx.orgId, row.id);
    },
  };
}

export const connectionsModule: Module = {
  routes: [],
  api: (deps) => ({ connections: connectionsApi(deps) }),
};
