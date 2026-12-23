// The public surface of `plugboard` so far: the shared types and errors. `plugboard()` itself
// comes with the core issue (#2). The core must not import TanStack, React or Drizzle.

export type { Api } from "./api.ts";
export type { Caps, PlugboardConfig, RequestHandler, ResolvedConfig } from "./config.ts";
export type { AuthRequiredDetails, ErrorBody, ErrorCode, ErrorDetailsMap } from "./errors.ts";
export { ERROR_STATUS, isAuthRequired, isPlugboardError, PlugboardError } from "./errors.ts";
export type { Store } from "./store.ts";
export type * from "./types.ts";
export type * from "./views.ts";
