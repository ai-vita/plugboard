# Manual verification

Checks that need real accounts, a real model key or a human client, so CI cannot run them ([design/testing.md](design/testing.md) §4). The owner runs them and records the results in the `needs-owner` issue (#34). Each issue that adds such a check adds its steps here.

## Set up the example

1. In the repository root: `corepack enable`, then `pnpm install`.
2. Copy `examples/nextjs/.env.example` to `examples/nextjs/.env.local` and set:
   - `PLUGBOARD_SECRET`: the output of `openssl rand -base64 32`. Keep it: without it, the stored connections cannot be read again.
   - `PLUGBOARD_MODEL`: `anthropic:<model>` with `ANTHROPIC_API_KEY`, or `openai:<model>` with `OPENAI_API_KEY`.
3. `pnpm dev`, and open http://localhost:3000. Use this address and not `127.0.0.1`, because the vendor sends the browser back to it. If Next.js picks another port, set `BETTER_AUTH_URL` to that address and start again.
4. Sign up and create an organization.

## Notion and Linear with a real model

For Notion, then for Linear:

1. Open **Connectors** and press **Install** next to the vendor.
2. Next to **Your connection**, press **Connect**, sign in at the vendor and allow access. Expected: the browser comes back to the connector's page, which says **Connected** and lists the tools, each with Allow or Ask.
3. Open **Chat** and ask for something that only reads, such as "Find my Notion page about the roadmap" or "List my open Linear issues". Expected: "Called notion_…" or "Called linear_…", and an answer with your data.
4. Ask for a change to something that you can throw away, such as "Create a Linear issue called Plugboard test". Expected: **Approve** and **Deny** with the arguments, and no change at the vendor yet. Press **Deny**: nothing changes. Ask again and press **Approve**: the change is there.
5. On the connector's page, press **Disconnect**, and ask the question of step 3 again. Expected: the chat shows a link to connect the vendor, and connecting there makes the question work again.

If connecting works but the chat has no working tools of the vendor, look for `[plugboard] could not list the tools` in the server log. A server that answers the newer protocol's probe with 403 or a 5xx status connects on the connector's page and fails in the chat ([design/runtime.md](design/runtime.md) §2); record which server it was.
