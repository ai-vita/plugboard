// The public surface of `plugboard`: `plugboard()`, the shared types and errors. The core must
// not import TanStack, React or Drizzle.

export type { Api } from "./api.ts";
export type { Caps, PlugboardConfig, RequestHandler, ResolvedConfig } from "./config.ts";
export type { AuthRequiredDetails, ErrorBody, ErrorCode, ErrorDetailsMap } from "./errors.ts";
export { ERROR_STATUS, isAuthRequired, isPlugboardError, PlugboardError } from "./errors.ts";
export { plugboard } from "./plugboard.ts";
export { PlugboardConfigError } from "./resolve-config.ts";
export type { Store } from "./store.ts";
export { resolveTier } from "./tool-policy.ts";
export type * from "./types.ts";
export type * from "./views.ts";
