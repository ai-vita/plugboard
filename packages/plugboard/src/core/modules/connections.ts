// Owner: #32 (connections). Implements the routes of the route table whose module is
// "connections": a connector's tools, and renaming and disconnecting a connection
// (connections.md §2, §4; http-api.md §1). The generated route wrappers are enough, so the module
// has no routes.

import type { Api } from "../api.ts";
import { connectionRef, manageAction } from "../connection-access.ts";
import { connectionView } from "../connector-view.ts";
import { PlugboardError } from "../errors.ts";
import { listThroughCaller } from "../live-tools.ts";
import type { Module, ModuleDeps } from "../module.ts";
import { accountLabelSchema } from "../schemas.ts";
import { updateToolCache } from "../tool-cache.ts";
import { resolveTier } from "../tool-policy.ts";
import type { Connection, ConnectionScope, Connector, Context } from "../types.ts";

async function loadConnector(deps: ModuleDeps, ctx: Context, id: string): Promise<Connector> {
  const connector = await deps.store.connectors.get(ctx.orgId, id);
  if (!connector) throw new PlugboardError("not_found", "Connector not found");
  return connector;
}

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
    async tools(ctx, input) {
      await deps.authorize(ctx, "connector.read", { type: "connector", id: input.id });
      let connector = await loadConnector(deps, ctx, input.id);
      if (input.refresh) {
        const tools = await listThroughCaller(deps, ctx, connector);
        await updateToolCache(store, ctx.orgId, connector.id, tools);
        // The answer is the cache as it is now, with a policy that may have changed meanwhile.
        connector = await loadConnector(deps, ctx, connector.id);
      }
      const { policy, tools: cache } = connector;
      return {
        tools: (cache?.tools ?? []).map((tool) => ({ ...tool, tier: resolveTier(policy, tool) })),
        fetchedAt: cache?.fetchedAt ?? null,
      };
    },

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
