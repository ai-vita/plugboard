// Owner: the access-token issue (#23). The one place gateway tokens are resolved (gateway.md §2, §7).

import { notImplemented } from "./errors.ts";
import type { ModuleDeps } from "./module.ts";

export interface GatewayContext {
  orgId: string;
  userId: string;
  tokenId: string;
}

/** The caller of a gateway request, or null when the token is missing, unknown or expired. */
export async function resolveGatewayContext(
  _req: Request,
  _deps: ModuleDeps,
): Promise<GatewayContext | null> {
  return notImplemented("resolveGatewayContext");
}
