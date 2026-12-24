import { definePlugin, type HarnessPlugin, type PluginSetupContext } from "@tanstack/ai-harness";
import type { Caps } from "../core/config.ts";
import { ServerFault } from "../core/errors.ts";
import { turnTools } from "./tools.ts";

export interface PlugboardPluginOptions {
  /**
   * Offer the organization's and the user's skills (skills.md §7). Default true. It has no effect
   * yet: skills come with #21.
   */
  skills?: boolean;
}

/**
 * A TanStack harness plugin that gives each turn the connectors of its organization
 * (`ctx.turn.run.tenantId`) and user (`ctx.turn.run.user`), as runtime.md §2 describes:
 *
 * ```ts
 * defineHarness({ plugins: () => [plugboardPlugin(caps)] });
 * ```
 *
 * Everything is resolved per turn, because different members can send turns to one session. A turn
 * without a tenant gets nothing.
 */
export function plugboardPlugin(caps: Caps, _options: PlugboardPluginOptions = {}): HarnessPlugin {
  return definePlugin({
    name: "plugboard",
    lifetime: "turn",
    async setup(ctx: PluginSetupContext) {
      const run = ctx.turn?.run;
      if (!run?.tenantId) return;
      const who = { orgId: run.tenantId, userId: run.user?.id ?? null };
      // The harness shows the message of a failed setup to every client of the session, so a store
      // failure goes to the log only.
      const runtime = await ServerFault.tag(() => caps.runtime(who)).catch((error: unknown) => {
        ctx.logger.error("[plugboard] could not load the connectors of a turn", {
          error: error instanceof ServerFault ? error.cause : error,
        });
        throw error;
      });
      const tools = await turnTools({
        caps,
        runtime,
        signal: run.signal,
        session: ctx.session,
        logger: ctx.logger,
      });
      // Not `tools`: there, one name that the host's own tools also use fails the whole turn.
      // `discoverTools` leaves that tool out, with a warning. The skills middleware (#21) joins it
      // here, unless `options.skills === false`.
      return { discoverTools: () => tools };
    },
  });
}
