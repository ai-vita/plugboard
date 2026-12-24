// The permission helper (integration.md §5): default rules by role, the host's `authorize`
// override, and the "own only" rule that no override can lift.

import type { ResolvedConfig } from "./config.ts";
import { PlugboardError } from "./errors.ts";
import type { Action, Context, ResourceRef, Role } from "./types.ts";

/** Who may take each action by default (integration.md §5). */
export const DEFAULT_ROLES: Readonly<Record<Action, readonly Role[]>> = {
  "catalog.read": ["admin", "member"],
  "connector.read": ["admin", "member"],
  "connector.manage": ["admin"],
  "connection.shared.manage": ["admin"],
  "connection.personal.manage": ["admin", "member"],
  "skill.read": ["admin", "member"],
  "skill.org.manage": ["admin"],
  "skill.personal.manage": ["admin", "member"],
  "token.manage": ["admin", "member"],
};

/**
 * The structural rules: a caller never acts on another user's personal connection, personal skill
 * or token (any role), and a scoped action must match the scope of its resource, so a module that
 * picks the wrong action cannot let a member manage an organization row.
 */
function violatesOwnership(ctx: Context, action: Action, resource?: ResourceRef): boolean {
  if (!resource) return false;
  switch (resource.type) {
    case "connection": {
      if (resource.scope === "personal") {
        return action === "connection.shared.manage" || resource.ownerUserId !== ctx.userId;
      }
      return action === "connection.personal.manage" || resource.ownerUserId !== null;
    }
    case "skill": {
      if (resource.ownerUserId !== null) {
        return action === "skill.org.manage" || resource.ownerUserId !== ctx.userId;
      }
      return action === "skill.personal.manage";
    }
    case "token":
      return resource.userId !== ctx.userId;
    case "connector":
      return false;
  }
}

/**
 * An empty or missing user id would own the shared rows: stores keep them under the owner key ""
 * (data-model.md §2), so its "personal" connection is the organization's. Missing is possible in a
 * host that is not type-checked.
 */
const identified = (ctx: Context) => Boolean(ctx.userId && ctx.orgId);

export type Authorize = (ctx: Context, action: Action, resource?: ResourceRef) => Promise<void>;

/**
 * `deps.authorize`: resolves when allowed, otherwise throws `forbidden { action }`. The "own only"
 * rule runs first and holds whatever `config.authorize` returns; `config.authorize`, when given,
 * replaces only the role check.
 */
export function createAuthorize(config: Pick<ResolvedConfig, "authorize">): Authorize {
  return async (ctx, action, resource) => {
    const allowed =
      identified(ctx) &&
      !violatesOwnership(ctx, action, resource) &&
      (config.authorize
        ? (await config.authorize(ctx, action, resource)) === true
        : Object.hasOwn(DEFAULT_ROLES, action) && DEFAULT_ROLES[action].includes(ctx.role));
    if (!allowed) throw new PlugboardError("forbidden", `Not allowed: ${action}`, { action });
  };
}
