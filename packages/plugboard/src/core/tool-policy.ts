// Tool policy (connections.md §3): the tier of one tool under one connector's policy. Pure, so the
// runtime, the gateway and the policy UI all decide a tool's tier the same way.

import type { Policy, Tier, ToolDef } from "./types.ts";

const TIERS: ReadonlySet<unknown> = new Set<Tier>(["allow", "ask", "block"]);

function isTier(value: unknown): value is Tier {
  return TIERS.has(value);
}

/**
 * The tier of `tool` under `policy`:
 *
 * 1. `policy.tools[tool.name]` if set;
 * 2. else `policy.default` if set;
 * 3. else `allow` if the server declares `annotations.readOnlyHint === true`, otherwise `ask`.
 *
 * Only own keys of `policy.tools` count, so a tool named `constructor` or `toString` never picks
 * up an inherited property. A `tools` entry or `default` whose value is not a tier (a row written
 * around the policy route's validation) counts as unset and falls through to the next step.
 */
export function resolveTier(policy: Policy, tool: Pick<ToolDef, "name" | "annotations">): Tier {
  const tools = policy.tools;
  if (tools && Object.hasOwn(tools, tool.name)) {
    const tier = tools[tool.name];
    if (isTier(tier)) return tier;
  }
  if (isTier(policy.default)) return policy.default;
  return tool.annotations?.readOnlyHint === true ? "allow" : "ask";
}
