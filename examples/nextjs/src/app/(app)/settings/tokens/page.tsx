import type { ReactNode } from "react";

import { NoOrganization } from "@/components/no-organization";
import { PlugboardAccessTokens } from "@/components/plugboard-access-tokens";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { activeOrganization } from "@/lib/org";
import { requireSession } from "@/lib/session";

export default async function TokensPage() {
  const org = await activeOrganization(await requireSession());
  if (!org) return <NoOrganization>Access tokens belong to an organization.</NoOrganization>;
  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold">Access tokens</h1>
      <PlugboardAccessTokens />
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Connect a client</h2>
          </CardTitle>
          <CardDescription>
            A token gives a client the connectors of {org.name} that you can use. A new token is
            shown with the command and the configuration for these clients.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <Client name="Claude Code">
            <li>
              Run the command in the folder of your project, or add <Code>--scope user</Code> to it
              to have the tools in every project.
            </li>
            <li>
              Start Claude Code and enter <Code>/mcp</Code>: <Code>plugboard</Code> is connected.
            </li>
          </Client>
          <Client name="Cursor (now Grok Build)">
            <li>
              Put the configuration in <Code>~/.cursor/mcp.json</Code>. If the file has servers
              already, add <Code>plugboard</Code> next to them under <Code>mcpServers</Code>.
            </li>
            <li>
              Open <strong>Customize</strong> in the sidebar: <Code>plugboard</Code> is in the list.
              Turn it on if it is off.
            </li>
          </Client>
          <p className="text-muted-foreground">
            A client whose token is deleted or expired can no longer use the connectors. To give it
            a new one, run <Code>claude mcp remove plugboard</Code> before the new command, or
            replace <Code>plugboard</Code> in <Code>mcp.json</Code>.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function Client({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="font-medium">{name}</h3>
      <ol className="list-decimal space-y-1 pl-5">{children}</ol>
    </section>
  );
}

function Code({ children }: { children: string }) {
  return <code className="rounded bg-muted px-1 py-0.5 text-xs">{children}</code>;
}
