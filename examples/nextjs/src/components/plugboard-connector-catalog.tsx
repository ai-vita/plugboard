"use client";

// `plugboard-connector-catalog` (client.md §2): `PlugboardConnectorCatalog` adds a connector from
// the curated catalog, the MCP registry or a URL, and `PlugboardConnectorList` shows the ones that
// the organization has. Data comes only through the connector hooks.

import {
  type ConnectorView,
  type CreateConnectorInput,
  describeConnectError,
  describeError,
  type HeaderDecl,
  useCatalog,
  useConnect,
  useConnectorMutations,
  useConnectors,
  useRegistrySearch,
} from "plugboard/react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
      {children}
    </span>
  );
}

function Icon({ url }: { url: string | null | undefined }) {
  if (!url) return null;
  return (
    <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-6 shrink-0" />
  );
}

// ---------------------------------------------------------------------------
// The organization's connectors

export interface PlugboardConnectorListProps {
  /**
   * Whether the member may manage the organization's connectors (`connector.manage`, an admin by
   * default). It only changes the text of an empty list; the server decides.
   */
  canManageOrg?: boolean;
  /** The page of a connector, with its detail. Without it, titles are not links. */
  connectorHref?: (connector: ConnectorView) => string;
  className?: string;
}

/** What the member's runs get from the connector: their own connection, or the organization's. */
function statusOf({ sharing, personal, shared }: ConnectorView): string {
  const usable = [sharing === "shared" ? null : personal, sharing === "personal" ? null : shared];
  if (usable.some((connection) => connection?.status === "active")) return "Connected";
  return usable.some((connection) => connection?.status === "needs_reauth")
    ? "Needs to be connected again"
    : "Not connected";
}

export function PlugboardConnectorList({
  canManageOrg = false,
  connectorHref,
  className,
}: PlugboardConnectorListProps) {
  const connectors = useConnectors();
  const { result } = useConnect();
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Connectors</CardTitle>
        <CardDescription>
          The apps whose tools the agent can use, with your account or the organization&apos;s.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {/* A sign-in that ended without saying which connector it was for. */}
        {result?.status === "error" && !result.connectorId && (
          <p role="alert" className="text-sm text-destructive">
            Connecting failed: {describeConnectError(result.code)}
          </p>
        )}
        {connectors.error && (
          <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
            Could not load the connectors: {describeError(connectors.error)}
            <Button type="button" variant="outline" size="sm" onClick={() => connectors.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {connectors.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading connectors…</p>
        ) : connectors.data?.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            There are no connectors yet.
            {!canManageOrg && " An admin of the organization can add one."}
          </p>
        ) : (
          <ul aria-label="Connectors" className="divide-y">
            {connectors.data?.map((connector) => {
              const href = connectorHref?.(connector);
              return (
                <li key={connector.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Icon url={connector.iconUrl} />
                  <div className="grid min-w-0 flex-1 gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {href === undefined ? (
                        <span className="font-medium">{connector.title}</span>
                      ) : (
                        <a href={href} className="font-medium underline">
                          {connector.title}
                        </a>
                      )}
                      {connector.source === "registry" && <Badge>Unverified</Badge>}
                      {!connector.enabled && <Badge>Off</Badge>}
                    </div>
                    {connector.description && (
                      <p className="line-clamp-2 text-sm text-muted-foreground">
                        {connector.description}
                      </p>
                    )}
                  </div>
                  <span className="text-sm text-muted-foreground">{statusOf(connector)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Adding a connector

export interface PlugboardConnectorCatalogProps {
  /** Called with the new connector, for example to open its page, where it is connected. */
  onInstalled?: (connector: ConnectorView) => void;
  className?: string;
}

type OnInstalled = PlugboardConnectorCatalogProps["onInstalled"];

/** One thing to install, with its own error next to the button. */
function Entry({
  title,
  label,
  description,
  iconUrl,
  badges,
  installed,
  input,
  onInstalled,
  children,
}: {
  title: string;
  /** What tells the button from the others of the page. */
  label: string;
  description: string | null;
  iconUrl?: string | undefined;
  badges?: ReactNode;
  installed: boolean;
  input: CreateConnectorInput;
  onInstalled: OnInstalled;
  children?: ReactNode;
}) {
  const { create, isPending, error } = useConnectorMutations();
  return (
    <li className="grid gap-2 py-3">
      <div className="flex items-start gap-3">
        <Icon url={iconUrl} />
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{title}</span>
            {badges}
            {installed && <Badge>Installed</Badge>}
          </div>
          {description && (
            <p className="line-clamp-2 text-sm text-muted-foreground">{description}</p>
          )}
          {children}
        </div>
        {/* A second one is possible, such as for another account of the organization. */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isPending}
          aria-label={installed ? `Install ${label} again` : `Install ${label}`}
          onClick={() => {
            create(input).then(onInstalled, () => {}); // a failure is shown below
          }}
        >
          {installed ? "Install again" : "Install"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {describeError(error)}
        </p>
      )}
    </li>
  );
}

function Curated({
  q,
  installed,
  onInstalled,
}: {
  q: string;
  installed: readonly ConnectorView[];
  onInstalled: OnInstalled;
}) {
  const catalog = useCatalog(q);
  if (catalog.error) {
    return (
      <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
        Could not load the catalog: {describeError(catalog.error)}
        <Button type="button" variant="outline" size="sm" onClick={() => catalog.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (catalog.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (catalog.data?.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing in the catalog matches.</p>;
  }
  return (
    <ul aria-label="Catalog" className="max-h-96 divide-y overflow-y-auto pr-2">
      {catalog.data?.map((entry) => (
        <Entry
          key={entry.id}
          title={entry.title}
          label={entry.title}
          description={entry.description}
          iconUrl={entry.iconUrl}
          installed={installed.some((connector) => connector.catalogId === entry.id)}
          input={{ catalogId: entry.id }}
          onInstalled={onInstalled}
        />
      ))}
    </ul>
  );
}

/** One page of the registry's results, and for the last page the button that asks for the next. */
function RegistryPage({
  q,
  cursor,
  isLast,
  onMore,
  installed,
  onInstalled,
}: {
  q: string;
  cursor: string | null;
  isLast: boolean;
  onMore(cursor: string): void;
  installed: readonly ConnectorView[];
  onInstalled: OnInstalled;
}) {
  const page = useRegistrySearch(q, cursor);
  const next = page.data?.nextCursor;
  return (
    <>
      {page.data?.items.map((result) => (
        <Entry
          key={result.name}
          title={result.title || result.name}
          label={`${result.title || result.name} from ${result.name}`}
          description={result.description}
          badges={<Badge>Unverified</Badge>}
          installed={installed.some(({ url }) => url === result.url)}
          input={{ registry: result }}
          onInstalled={onInstalled}
        >
          {/* The publisher and the address say more than a title that anyone can choose. */}
          <p className="text-xs break-all text-muted-foreground">
            {result.name} · {result.url}
            {result.repositoryUrl && (
              <>
                {" · "}
                <a
                  href={result.repositoryUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  Source code
                </a>
              </>
            )}
          </p>
        </Entry>
      ))}
      {page.error ? (
        <li role="alert" className="flex items-center gap-3 py-3 text-sm text-destructive">
          {describeError(page.error)}
          <Button type="button" variant="outline" size="sm" onClick={() => page.refetch()}>
            Try again
          </Button>
        </li>
      ) : page.isLoading ? (
        <li className="py-3 text-sm text-muted-foreground">Searching…</li>
      ) : isLast && next ? (
        <li className="py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => onMore(next)}>
            More results
          </Button>
        </li>
      ) : (
        cursor === null &&
        page.data?.items.length === 0 && (
          <li className="py-3 text-sm text-muted-foreground">
            No servers found that Plugboard can connect to.
          </li>
        )
      )}
    </>
  );
}

function Registry({
  q,
  installed,
  onInstalled,
}: {
  q: string;
  installed: readonly ConnectorView[];
  onInstalled: OnInstalled;
}) {
  const [cursors, setCursors] = useState<readonly (string | null)[]>([null]);
  // The host can turn the registry off, and then the route does not exist.
  const { error } = useRegistrySearch(q);
  if (error?.code === "not_found") return null;
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-medium">From the MCP registry</h3>
      <p className="text-sm text-muted-foreground">
        Anyone can publish there, and nobody has checked these servers. Install one only when you
        trust its publisher and its address.
      </p>
      <ul aria-label="Registry results" className="max-h-96 divide-y overflow-y-auto pr-2">
        {cursors.map((cursor, i) => (
          <RegistryPage
            key={cursor ?? ""}
            q={q}
            cursor={cursor}
            isLast={i === cursors.length - 1}
            onMore={(next) => setCursors([...cursors, next])}
            installed={installed}
            onInstalled={onInstalled}
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * The declaration of a header with a key, from its name and the format of its value. Null when
 * the format does not ask for anything: it would then be the same for everyone, and members can
 * read it.
 */
export function keyHeader(name: string, format: string): HeaderDecl | null {
  const value = format.trim();
  const variables = Array.from(value.matchAll(/\{([^{}\s]+)\}/g), ([, key = ""]) => key);
  if (variables.length === 0) return null;
  return {
    name: name.trim(),
    value,
    variables: Object.fromEntries(variables.map((key) => [key, {}])),
  };
}

function CustomForm({ onInstalled }: { onInstalled: OnInstalled }) {
  const { create, isPending, error, reset } = useConnectorMutations();
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [usesKey, setUsesKey] = useState(false);
  const [header, setHeader] = useState("Authorization");
  const [format, setFormat] = useState("Bearer {api_key}");
  const [invalid, setInvalid] = useState(false);
  const id = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const declared = usesKey ? keyHeader(header, format) : null;
    if (usesKey && !declared) {
      reset();
      setInvalid(true);
      return;
    }
    let connector: ConnectorView;
    try {
      connector = await create({
        title: title.trim(),
        url: url.trim(),
        ...(declared && { headers: [declared] }),
      });
    } catch {
      return; // shown from `error`
    }
    setTitle("");
    setUrl("");
    setUsesKey(false);
    onInstalled?.(connector);
  }

  return (
    <form onSubmit={submit} aria-label="Add a connector by URL" className="grid gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid min-w-40 flex-1 gap-2">
          <Label htmlFor={`${id}-title`}>Title</Label>
          {/* Not only blanks, which `required` alone lets through. */}
          <Input
            id={`${id}-title`}
            value={title}
            maxLength={255}
            pattern=".*\S.*"
            required
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="grid min-w-64 flex-2 gap-2">
          <Label htmlFor={`${id}-url`}>URL</Label>
          <Input
            id={`${id}-url`}
            type="url"
            value={url}
            placeholder="https://mcp.example.com/mcp"
            required
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
      </div>
      <Label className="font-normal">
        <input
          type="checkbox"
          checked={usesKey}
          onChange={(e) => {
            setUsesKey(e.target.checked);
            setInvalid(false);
          }}
        />
        The server needs an API key in a header
      </Label>
      {usesKey && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid min-w-40 flex-1 gap-2">
              <Label htmlFor={`${id}-header`}>Header</Label>
              <Input
                id={`${id}-header`}
                value={header}
                spellCheck={false}
                required
                onChange={(e) => setHeader(e.target.value)}
              />
            </div>
            <div className="grid min-w-64 flex-2 gap-2">
              <Label htmlFor={`${id}-format`}>Format of its value</Label>
              <Input
                id={`${id}-format`}
                value={format}
                spellCheck={false}
                required
                aria-invalid={invalid}
                aria-describedby={`${id}-format-help`}
                onChange={(e) => {
                  setFormat(e.target.value);
                  setInvalid(false);
                }}
              />
            </div>
          </div>
          <p id={`${id}-format-help`} className="text-xs text-muted-foreground">
            Write the key as a name in braces, such as {"{api_key}"}, and not the key itself,
            because members can read this. Whoever connects the server is asked for the key.
          </p>
        </div>
      )}
      <div>
        <Button type="submit" disabled={isPending}>
          Add
        </Button>
      </div>
      {(invalid || error) && (
        <p role="alert" className="text-sm text-destructive">
          {error
            ? describeError(error)
            : "The format needs a name in braces for the key, such as {api_key}."}
        </p>
      )}
    </form>
  );
}

/**
 * Adds connectors to the organization, so render it only for a member who may
 * (`connector.manage`, an admin by default); the server refuses the others.
 */
export function PlugboardConnectorCatalog({
  onInstalled,
  className,
}: PlugboardConnectorCatalogProps) {
  const { data: installed = [] } = useConnectors();
  const [query, setQuery] = useState("");
  // Searched on submit, because the registry is a third party.
  const [q, setQ] = useState("");
  const id = useId();
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Add a connector</CardTitle>
        <CardDescription>
          A remote MCP server, from the catalog, a search or its URL. After you add it, connect it
          with an account.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <search>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setQ(query.trim());
            }}
            className="flex flex-wrap items-end gap-3"
          >
            <div className="grid min-w-64 flex-1 gap-2">
              <Label htmlFor={`${id}-search`}>Search for a server</Label>
              <Input
                id={`${id}-search`}
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (e.target.value === "") setQ(""); // cleared: the whole catalog again
                }}
              />
            </div>
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>
        </search>
        <section className="grid gap-2">
          <h3 className="text-sm font-medium">From the catalog</h3>
          <Curated q={q} installed={installed} onInstalled={onInstalled} />
        </section>
        {q && <Registry key={q} q={q} installed={installed} onInstalled={onInstalled} />}
        <section className="grid gap-3">
          <h3 className="text-sm font-medium">From a URL</h3>
          <CustomForm onInstalled={onInstalled} />
        </section>
      </CardContent>
    </Card>
  );
}
