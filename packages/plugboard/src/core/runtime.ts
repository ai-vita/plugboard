// Owner: the runtime issue (#9). `caps.runtime` and `caps.connect` (runtime.md §1).

import { notImplemented } from "./errors.ts";
import type { ModuleDeps, RuntimeApi } from "./module.ts";

/** Everything a module gets except the runtime itself, which this builds. */
export type RuntimeDeps = Omit<ModuleDeps, "runtime">;

export function createRuntime(_deps: RuntimeDeps): RuntimeApi {
  return notImplemented("createRuntime");
}
