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
2. Next to **Your connection**, press **Connect**, sign in at the vendor and allow access. Expected: the browser comes back to the connector's page, which says **Connected** and lists the tools, each with **Default (Allow)** or **Default (Ask)**.
3. Open **Chat** and ask for something that only reads, such as "Find my Notion page about the roadmap" or "List my open Linear issues". Expected: "Called notion_…" or "Called linear_…", and an answer with your data.
4. Ask for a change to something that you can throw away, such as "Create a Linear issue called Plugboard test". Expected: **Approve** and **Deny** with the arguments, and no change at the vendor yet. Press **Deny**: nothing changes. Ask again and press **Approve**: the change is there.
5. On the connector's page, press **Disconnect** next to **Your connection** and confirm, and ask the question of step 3 again. Expected: the chat shows a link to connect the vendor, and connecting there makes the question work again.

If connecting works but the chat has no working tools of the vendor, look for `[plugboard] could not list the tools` in the server log. A server that answers the newer protocol's probe with 403 or a 5xx status connects on the connector's page and fails in the chat ([design/runtime.md](design/runtime.md) §2); record which server it was.

## Skills with a real model

1. Open **Skills**. Under **Write a skill**, enter the name `release-notes` and the description "How we write release notes. Use it when asked for release notes.", and press **Create**. Expected: the skill's page with a `SKILL.md`.
2. Replace the last line of `SKILL.md` with "Read references/style.md first. End every release note with the word PLUGBOARD." and press **Save**. Under **New file**, add `references/style.md`, write "One line per change.", and press **Save**.
3. Open **Chat** and ask: "Write release notes for: fixed the login page, added dark mode". Expected: "Called load_skill" and "Called read_skill_resource", then notes with one line per change that end with PLUGBOARD.
4. On **Skills**, press **Turn off** next to the skill and ask again. Expected: no skill is loaded.

## Search on skills.sh

The search uses an endpoint that skills.sh does not document ([design/skills.md](design/skills.md) §3), and no test reaches the real one.

1. Open **Skills**, enter `pdf` under **Search skills.sh**, and press **Search**. Expected: results with a name, a repository and a number of installs.
2. Press **Install** next to one that you trust. Expected: "Installed …", and the skill is in the list with "From GitHub: …".
3. Open the skill and press **Check for updates**. Expected: "Up to date."

If the search fails, or a result cannot be installed, record the message and the skill's name.

## The gateway in Claude Code and Cursor

CI calls the gateway with the MCP SDK's client. These steps check the two real clients, each with its own model.

1. Connect Linear or Notion as [above](#notion-and-linear-with-a-real-model), and leave the example running.
2. Open **Access tokens**, enter a name and press **Create token**. Expected: the token, a Claude Code command and a Cursor configuration, which are gone after **Done**.
3. **Claude Code:** run the command in an empty folder, start `claude` there and enter `/mcp`. Expected: `plugboard` is connected and has the vendor's tools, such as `linear_list_issues`.
4. Ask for something that only reads, such as "List my open Linear issues". Expected: Claude Code calls the `plugboard` tool, which it may ask you to allow, and the answer has your data.
5. Ask for a change to something that you can throw away, such as "Create a Linear issue called Plugboard gateway test". Expected: Claude Code asks before it calls the tool; choose only answers for this one call. Refuse: nothing changes at the vendor. Ask again and allow it: the change is there.
6. On the connector's page, press **Disconnect** next to **Your connection** and confirm, and ask the question of step 4 in a new session, so that the model cannot answer from the old one. Expected: the answer says to connect your account, with a link to the connector's page. Connect again there.
7. **Cursor** (called Grok Build since November 2026): create a second token, and add its configuration to `~/.cursor/mcp.json`. Open **Customize** in the sidebar. Expected: `plugboard` is in the list, with the same tools. If it isn't, look at **MCP Logs** in the Output panel.
8. Repeat steps 4 and 5 in Cursor.
9. Delete both tokens on **Access tokens**, and ask the question of step 4 in a new session of both clients. Expected: both fail to use the tool. Then run `claude mcp remove plugboard` in the folder of step 3, and take `plugboard` out of `~/.cursor/mcp.json`.

Record the version of each client. In step 5, record it when a client calls the tool without asking: the gateway marks Ask tools with `destructiveHint: true` and relies on the client to ask ([design/gateway.md](design/gateway.md) §4).
