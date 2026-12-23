// Owner: #16 (tool policy). Implements the routes of the route table whose module is "policy":
// admins set a connector's tool policy (connections.md §3, http-api.md §1). The generated route
// wrapper is enough, so the module has no routes.

import { PlugboardError } from "../errors.ts";
import type { Module } from "../module.ts";
import { policySchema } from "../schemas.ts";
import type { Policy } from "../types.ts";

/**
 * Validates a policy for `caps.api` callers, who skip the handler's parsing. Unknown tool names
 * are kept, so a tool that disappears from the server and comes back keeps its tier.
 */
function parsePolicy(value: unknown): Policy {
  const result = policySchema.safeParse(value);
  if (!result.success) {
    throw new PlugboardError("validation", "Invalid policy", {
      issues: result.error.issues.map((issue) => ({ ...issue, path: ["policy", ...issue.path] })),
    });
  }
  return result.data;
}

export const policyModule: Module = {
  routes: [],
  api: ({ store, authorize }) => ({
    connectors: {
      async setPolicy(ctx, input) {
        if (typeof input?.id !== "string") {
          throw new PlugboardError("validation", "Invalid input", {
            issues: [{ code: "invalid_type", path: ["id"], message: "Expected a connector id" }],
          });
        }
        // Authorize before loading, so a member gets forbidden, not a hint about which ids exist.
        // A connector ref needs only the id, so one check serves hosts that authorize per connector.
        await authorize(ctx, "connector.manage", { type: "connector", id: input.id });
        const connector = await store.connectors.get(ctx.orgId, input.id);
        if (!connector) throw new PlugboardError("not_found", "Connector not found");

        // PUT replaces the whole policy; an absent key means "use the rule" (connections.md §3).
        const policy = parsePolicy(input.policy);
        const updated = await store.connectors.update(ctx.orgId, connector.id, { policy });
        return updated.policy;
      },
    },
  }),
};
