# Agent

`plugboardPlugin` gives each turn of a [TanStack AI harness](https://tanstack.com/ai/latest/docs/harness/overview) the connectors and [skills](skills.md) of the organization and user that sent it.

## Install

```sh
npm install --save-exact @tanstack/ai@^1.16.0 @tanstack/ai-harness@0.10.0 @tanstack/ai-persistence@^1.2.0 @tanstack/ai-mcp@1.5.2 @tanstack/ai-skills@1.0.9
```

`--save-exact` keeps npm from saving ranges: the harness is experimental and a minor release can change its API. Plugboard is built and tested with 0.10, and each release of `ai-mcp` and `ai-skills` accepts one minor version of the harness, so even a patch release of them can ask for a newer harness than Plugboard accepts.

## Add the plugin

```ts
// lib/harness.ts
import { createHarnessHost, defineHarness, membersOnly } from "@tanstack/ai-harness";
import { createHarnessHandler } from "@tanstack/ai-harness/server";
import { memoryPersistence } from "@tanstack/ai-persistence";
import { plugboardPlugin } from "plugboard/tanstack-ai";
import { model } from "./model"; // your TanStack AI adapter
import { caps } from "./plugboard";

const assistant = defineHarness({
  name: "acme/assistant",
  adapter: model,
  plugins: () => [plugboardPlugin(caps)],
});

const host = createHarnessHost({
  persistence: memoryPersistence(), // sessions end with the process; use a store of your own
  access: {
    getUser: async ({ request }) => {
      const caller = await caps.config.getContext(request);
      return caller && { id: caller.userId, tenantId: caller.orgId };
    },
    rules: membersOnly(),
    allowServerEnvKeys: true,
  },
});

export const handler = createHarnessHandler({ host, harness: assistant });
```

```ts
// app/api/harness/[...path]/route.ts
import { handler } from "@/lib/harness";

export const GET = handler;
export const POST = handler;
```

**`tenantId` decides whose tools the agent gets.** Take it from a membership that you checked in this request, as `getContext` does, never from the browser. A turn without a `tenantId` gets no connectors and no skills; one without a user gets only shared connections and organization skills.

With `membersOnly()`, whoever first uses a thread id owns that thread. Choose ids that nobody can guess, or allow only the ids that belong to the caller, as the [example app](../../examples/nextjs/src/lib/harness.ts) does.

Connectors are read again for every turn, so a new connection or policy counts from the next message. A server that does not answer within 15 seconds does not hold up the turn: its last known tools are offered, and calls to them fail with an error that the model can read.

If one of your own tools has the same name as a connector's tool, yours is used.

## Approvals

An **Ask** tool pauses the run until a person decides. With TanStack's `useChat`, the page gets an interrupt of the kind `server-tool-approval` with the tool's name and arguments, and answers with `interrupt.resolveInterrupt(true)` or `(false)`. You build this part of the page; the example's [chat](../../examples/nextjs/src/app/(app)/chat/chat.tsx) shows a complete one.

## Ask a user to connect

When a tool needs an account that the user has not connected, the call fails, the model is told so, and the session publishes the event `harness.auth_required` with the connector's slug and your `connectUrl`. `useChat` does not carry that event; read it from the session's own events, as the example's [`sign-ins.ts`](../../examples/nextjs/src/app/(app)/chat/sign-ins.ts) does. The run does not wait: the user connects and sends the message again.

Set `connectUrl` to your page for a connector:

```ts
// lib/plugboard-connect-url.ts
import type { PlugboardConfig } from "plugboard";

export const connectUrl: PlugboardConfig["connectUrl"] = ({ id }) =>
  `${process.env.APP_URL}/connectors/${id}`;
```

## Log tool calls

Plugboard stores no record of calls. `onToolCall` gets every one, from the agent and from the gateway:

```ts
// lib/plugboard-log.ts
import type { PlugboardConfig } from "plugboard";

export const onToolCall: PlugboardConfig["onToolCall"] = (event) => {
  const { orgId, userId, via, exposedName, ok, error, durationMs } = event;
  console.info("tool call", { orgId, userId, via, exposedName, ok, code: error?.code, durationMs });
};
```

`event.input` has the arguments, which can hold personal data, so decide on purpose whether to keep them. The call waits for your function; one that throws is logged and does not fail the call.

## Other agent libraries

`caps.runtime` and `caps.connect` are what the plugin is built on, and they need no TanStack package. You apply the policy yourself:

```ts
// lib/list-tools.ts
import { caps } from "./plugboard";

export async function listTools(orgId: string, userId: string) {
  const { connections } = await caps.runtime({ orgId, userId });
  const tools = [];
  for (const conn of connections) {
    if (conn.state !== "ready") continue; // conn.authRequired says where to connect
    try {
      const client = await caps.connect(conn); // shared and cached: never close it
      for (const tool of (await client.listTools()).tools) {
        const tier = conn.tier(tool);
        const name = tier === "block" ? undefined : conn.exposedName(tool.name);
        if (name) tools.push({ name, tool, needsApproval: tier === "ask" });
      }
    } catch (error) {
      // One server that is down must not take the other tools away.
      console.warn(`could not list the tools of ${conn.connector.slug}`, error);
    }
  }
  return tools;
}
```

To run one, find it with `runtime.lookup(name)`, check its tier again, call `caps.connect` again and then `client.callTool`. `onToolCall` does not see these calls. [design/runtime.md](../design/runtime.md) §1 has the rules, errors included.
