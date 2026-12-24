"use client";

import {
  type ConnectionScope,
  type ConnectionView,
  useConnect,
  useConnector,
  useConnectorMutations,
  useConnectorTools,
} from "plugboard/react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const scopes: { scope: ConnectionScope; label: string }[] = [
  { scope: "personal", label: "Your connection" },
  { scope: "shared", label: "Organization connection" },
];

const tierLabels = { allow: "Allow", ask: "Ask", block: "Block" };

function statusOf(connection: ConnectionView | null): string {
  if (connection?.status === "needs_reauth") return "Needs a new sign-in";
  if (connection?.status !== "active") return "Not connected";
  return connection.accountLabel ? `Connected as ${connection.accountLabel}` : "Connected";
}

/** A minimal page on the Plugboard hooks; the registry components replace it (#18). */
export function ConnectorView({ id, canManage }: { id: string; canManage: boolean }) {
  const { data: connector, error: loadError } = useConnector(id);
  const tools = useConnectorTools(id);
  const { connect, result, isPending: connecting, error: connectError } = useConnect();
  const { disconnect, isPending: disconnecting, error: disconnectError } = useConnectorMutations();

  if (!connector) {
    return (
      <p role={loadError && "alert"} className="text-sm text-muted-foreground">
        {loadError ? loadError.message : "Loading…"}
      </p>
    );
  }

  const busy = connecting || disconnecting;
  const error = connectError ?? disconnectError;
  const ignore = () => {}; // the hooks keep the error of a failed call, shown below

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold">{connector.title}</h1>
        <p className="text-sm text-muted-foreground">{connector.url}</p>
      </div>
      {/* The result outlives a navigation to another connector's page. */}
      {result?.status === "error" && result.connectorId === id && (
        <p role="alert" className="text-sm text-destructive">
          Connecting failed: {result.code}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Connections</CardTitle>
          <CardDescription>
            Your runs use your connection first, then the organization&apos;s.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul aria-label="Connections" className="grid gap-3 text-sm">
            {scopes.map(({ scope, label }) => {
              const connection = connector[scope];
              const offered = connector.sharing === "both" || connector.sharing === scope;
              // A connection of a scope that was turned off later can still be removed.
              if (!offered && !connection) return null;
              const allowed = scope === "personal" || canManage;
              return (
                <li key={scope} className="flex items-center justify-between gap-4">
                  <span>
                    {label}: <span className="text-muted-foreground">{statusOf(connection)}</span>
                  </span>
                  {allowed && (
                    <span className="flex gap-2">
                      {offered && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => connect(id, { scope }).catch(ignore)}
                        >
                          {connection?.status === "active" ? "Reconnect" : "Connect"}
                        </Button>
                      )}
                      {connection && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => disconnect(id, scope).catch(ignore)}
                        >
                          Disconnect
                        </Button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tools</CardTitle>
          <CardDescription>
            In chat, their names start with <code>{connector.slug}_</code>. A tool marked Ask waits
            for your approval before each call.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {tools.error && (
            <p role="alert" className="text-sm text-destructive">
              {tools.error.message}
            </p>
          )}
          <ul aria-label="Tools" className="grid gap-2 text-sm">
            {tools.data?.tools.map((tool) => (
              <li key={tool.name} className="flex items-center justify-between gap-4">
                <span>
                  <code>{tool.name}</code>{" "}
                  <span className="text-muted-foreground">{tool.description}</span>
                </span>
                <span>{tierLabels[tool.tier]}</span>
              </li>
            ))}
            {tools.data?.tools.length === 0 && (
              <li className="text-muted-foreground">Connect to list the tools.</li>
            )}
          </ul>
          <div>
            <Button
              size="sm"
              variant="outline"
              disabled={tools.isFetching}
              onClick={() => void tools.refresh()}
            >
              Refresh
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
