import { createHarnessHost, defineHarness, membersOnly } from "@tanstack/ai-harness";
import { createHarnessHandler } from "@tanstack/ai-harness/server";
import { memoryPersistence } from "@tanstack/ai-persistence";
import { plugboardPlugin } from "plugboard/tanstack-ai";

import { getAuth } from "./auth";
import { createModel } from "./model";
import { activeOrganization } from "./org";
import { getCaps } from "./plugboard";
import { chatThreadId } from "./threads";

export type ExampleUser = { id: string; name: string; tenantId?: string };

function createHandler() {
  const members = membersOnly();
  const assistant = defineHarness({
    name: "plugboard-example/assistant",
    adapter: createModel(),
    systemPrompts: ["You are the assistant of the Plugboard example app. Answer briefly."],
    // The connectors of the run's organization and user, resolved again for every turn.
    plugins: () => [plugboardPlugin(getCaps())],
  });
  const host = createHarnessHost<ExampleUser>({
    // Sessions live in memory and end when the server restarts; the example keeps no chat history.
    persistence: memoryPersistence(),
    access: {
      // The run's user is the signed-in user; its tenant is the active organization, which is
      // what the Plugboard harness plugin reads as `ctx.turn.run.tenantId` (runtime.md §2). Chat
      // runs in an organization, so a user without one (or no longer a member) is refused.
      getUser: async ({ request }) => {
        const session = await getAuth().api.getSession({ headers: request.headers });
        if (!session) return null;
        const org = await activeOrganization(session);
        if (!org) return null;
        return { id: session.user.id, name: session.user.name, tenantId: org.id };
      },
      // The harness makes whoever opens a new thread its owner, and thread ids are predictable,
      // so a member may only use their own thread; another member could otherwise claim it first.
      rules: {
        ...members,
        isAllowed: (input) =>
          input.session.threadId === chatThreadId(input.user.tenantId ?? "", input.user.id) &&
          members.isAllowed(input),
      },
      // The model key belongs to the server, not to each user.
      allowServerEnvKeys: true,
    },
  });
  return createHarnessHandler({ host, harness: assistant });
}

// One host per process, also across dev reloads, so running sessions are not lost. It is created
// on the first request, so `next build` reads no model settings.
const globalForHarness = globalThis as typeof globalThis & {
  plugboardExampleHarness?: (request: Request) => Promise<Response>;
};

export function harnessHandler() {
  globalForHarness.plugboardExampleHarness ??= createHandler();
  return globalForHarness.plugboardExampleHarness;
}
