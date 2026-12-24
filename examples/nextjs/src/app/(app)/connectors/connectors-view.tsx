"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type CreateConnectorInput,
  useCatalog,
  useConnect,
  useConnectorMutations,
  useConnectors,
} from "plugboard/react";
import type { FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** A minimal page on the Plugboard hooks; the registry components replace it (#18). */
export function ConnectorsView({ canManage }: { canManage: boolean }) {
  const { data: connectors, error } = useConnectors();
  const { result } = useConnect();

  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold">Connectors</h1>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}
      {/* A return from the authorization server that no longer says which connector it was for. */}
      {result?.status === "error" && !result.connectorId && (
        <p role="alert" className="text-sm text-destructive">
          Connecting failed: {result.code}. Open the connector and connect it again.
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Installed</CardTitle>
          <CardDescription>Open a connector to connect it and see its tools.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul aria-label="Installed connectors" className="grid gap-2 text-sm">
            {connectors?.map((connector) => {
              const connected = [connector.shared, connector.personal].some(
                (connection) => connection?.status === "active",
              );
              return (
                <li key={connector.id} className="flex items-center justify-between gap-4">
                  <Link href={`/connectors/${connector.id}`} className="underline">
                    {connector.title}
                  </Link>
                  <span className="text-muted-foreground">
                    {connected ? "Connected" : "Not connected"}
                  </span>
                </li>
              );
            })}
            {connectors?.length === 0 && (
              <li className="text-muted-foreground">
                No connectors yet.{!canManage && " An admin of the organization can add one."}
              </li>
            )}
          </ul>
        </CardContent>
      </Card>
      {canManage && <AddConnector />}
    </div>
  );
}

function AddConnector() {
  const router = useRouter();
  const { data: catalog, error: catalogError } = useCatalog();
  const { create, isPending, error: createError } = useConnectorMutations();
  const error = createError ?? catalogError;

  function install(input: CreateConnectorInput) {
    create(input).then(
      (connector) => router.push(`/connectors/${connector.id}`),
      () => {}, // shown from `error`
    );
  }

  function installUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    install({ title: String(form.get("title")), url: String(form.get("url")) });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Add a connector</CardTitle>
        <CardDescription>A remote MCP server, by its URL or from the catalog.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
        <form onSubmit={installUrl} className="flex flex-wrap items-end gap-2">
          <div className="grid flex-1 gap-2">
            <Label htmlFor="connector-title">Title</Label>
            <Input id="connector-title" name="title" required />
          </div>
          <div className="grid flex-2 gap-2">
            <Label htmlFor="connector-url">URL</Label>
            <Input
              id="connector-url"
              name="url"
              type="url"
              placeholder="https://mcp.example.com/mcp"
              required
            />
          </div>
          <Button type="submit" disabled={isPending}>
            Add
          </Button>
        </form>
        <ul aria-label="Catalog" className="grid gap-3 text-sm">
          {catalog?.map((entry) => (
            <li key={entry.id} className="flex items-center justify-between gap-4">
              <span>
                {entry.title} <span className="text-muted-foreground">{entry.description}</span>
              </span>
              <Button
                size="sm"
                variant="outline"
                aria-label={`Install ${entry.title}`}
                disabled={isPending}
                onClick={() => install({ catalogId: entry.id })}
              >
                Install
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
