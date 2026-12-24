"use client";

// `plugboard-access-tokens` (client.md §2): the member's personal access tokens for the MCP
// gateway (gateway.md §2). Create shows the new token once, with copy buttons for the token, a
// Claude Code command and a Cursor `mcp.json` snippet; the list shows each token's prefix and
// dates, with delete. Data comes only through `useAccessTokens`.

import {
  type CreatedAccessToken,
  type TokenView,
  useAccessTokens,
  usePlugboardClient,
} from "plugboard/react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PlugboardAccessTokensProps {
  /**
   * The gateway URL shown in the setup snippets. Default: this page's origin plus the
   * provider's `basePath` and `/mcp`, which is right when the handler is served on the same
   * origin as the page.
   */
  serverUrl?: string;
  /**
   * The name Claude Code and Cursor give the server; default `plugboard`. Keep to letters,
   * digits, `-` and `_`, which every client accepts.
   */
  serverName?: string;
  className?: string;
}

const EXPIRY_OPTIONS = [
  { label: "Never", days: null },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "1 year", days: 365 },
] as const;

/**
 * Quotes a value for a POSIX shell when it holds anything but plain URL characters, or starts
 * with `-` and would read as an option.
 */
function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:@%+=,][A-Za-z0-9_./:@%+=,-]*$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The Claude Code command that adds the gateway as a remote HTTP server with the token. */
export function claudeCodeCommand(serverName: string, serverUrl: string, token: string): string {
  return [
    "claude mcp add --transport http",
    shellQuote(serverName),
    shellQuote(serverUrl),
    "--header",
    // A token is base64url, so double quotes are safe here and also work in cmd.exe and
    // PowerShell, as in Claude Code's own documentation.
    `"Authorization: Bearer ${token}"`,
  ].join(" ");
}

/** A Cursor `mcp.json` with the gateway as a remote server sending the token. */
export function cursorConfig(serverName: string, serverUrl: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [serverName]: { url: serverUrl, headers: { Authorization: `Bearer ${token}` } },
      },
    },
    null,
    2,
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    clearTimeout(timer.current);
    let next: "copied" | "failed" = "copied";
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
    } catch {
      next = "failed";
    }
    if (!mounted.current) return;
    setState(next);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  const status =
    state === "copied"
      ? "Copied"
      : state === "failed"
        ? "Copy failed: select the text and copy it"
        : "";
  return (
    <span className="flex items-center gap-2">
      {/* The label stays fixed for screen readers; the result is announced here. */}
      <span role="status" className="sr-only">
        {status}
      </span>
      <Button type="button" variant="outline" size="sm" onClick={copy} aria-label={label}>
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
      </Button>
    </span>
  );
}

function Snippet({ title, text, copyLabel }: { title: string; text: string; copyLabel: string }) {
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        <CopyButton text={text} label={copyLabel} />
      </div>
      <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
        {text}
      </pre>
    </div>
  );
}

function NewToken({
  created,
  serverName,
  serverUrl,
  onDone,
}: {
  created: CreatedAccessToken;
  serverName: string;
  serverUrl: string | undefined;
  onDone(): void;
}) {
  const client = usePlugboardClient();
  const section = useRef<HTMLElement>(null);
  // Move focus here so keyboard and screen-reader users land on the one-time token.
  useEffect(() => section.current?.focus(), []);
  // Read in the browser only: this panel exists only after a create in the page.
  const url = serverUrl ?? new URL(`${client.basePath}/mcp`, window.location.origin).href;
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label="New token"
      className="grid gap-4 rounded-md border border-primary/40 bg-primary/5 p-4 outline-none"
    >
      <p className="text-sm">
        Copy the token for <strong>{created.name}</strong> now. It will not be shown again.
      </p>
      <Snippet title="Token" text={created.token} copyLabel="Copy token" />
      <Snippet
        title="Claude Code"
        text={claudeCodeCommand(serverName, url, created.token)}
        copyLabel="Copy Claude Code command"
      />
      <Snippet
        title="Cursor (mcp.json)"
        text={cursorConfig(serverName, url, created.token)}
        copyLabel="Copy Cursor configuration"
      />
      <div>
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </div>
    </section>
  );
}

function TokenRow({
  token,
  onDelete,
  onCancel,
}: {
  token: TokenView;
  onDelete(id: string): Promise<void>;
  onCancel(): void;
}) {
  const [confirming, setConfirming] = useState(false);
  // Stays set after a successful delete, until the reloaded list drops the row, so a second
  // click cannot send another DELETE.
  const [deleting, setDeleting] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  // Keep focus on the row when the buttons swap, instead of losing it to the page.
  useEffect(() => {
    if (!moved.current) return;
    (confirming ? cancelButton : deleteButton).current?.focus();
  }, [confirming]);
  const label = `${token.name} (${token.tokenPrefix}…)`;

  function confirm() {
    setDeleting(true);
    onDelete(token.id).catch(() => {
      setDeleting(false);
      moved.current = true;
      setConfirming(false);
    });
  }
  const expired = token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now();
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <span className="font-medium">{token.name}</span>
          <code className="text-xs text-muted-foreground">{token.tokenPrefix}…</code>
          {expired && (
            <span className="rounded-md bg-destructive/10 px-1.5 py-0.5 text-xs text-destructive">
              Expired
            </span>
          )}
        </div>
        <div className="text-xs text-muted-foreground">
          Created {formatDate(token.createdAt)} · Last used{" "}
          {token.lastUsedAt ? formatDate(token.lastUsedAt) : "never"}
          {token.expiresAt && !expired && ` · Expires ${formatDate(token.expiresAt)}`}
        </div>
      </div>
      {confirming ? (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={deleting}
            aria-label={`Confirm delete ${label}`}
            onClick={confirm}
          >
            Delete
          </Button>
          <Button
            ref={cancelButton}
            type="button"
            variant="ghost"
            size="sm"
            disabled={deleting}
            aria-label={`Cancel deleting ${label}`}
            onClick={() => {
              moved.current = true;
              setConfirming(false);
              onCancel();
            }}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          ref={deleteButton}
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Delete ${label}`}
          onClick={() => {
            moved.current = true;
            setConfirming(true);
          }}
        >
          Delete
        </Button>
      )}
    </li>
  );
}

export function PlugboardAccessTokens({
  serverUrl,
  serverName = "plugboard",
  className,
}: PlugboardAccessTokensProps) {
  const tokens = useAccessTokens();
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("never");
  const [created, setCreated] = useState<CreatedAccessToken | null>(null);
  const nameId = useId();
  const expiryId = useId();

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const days = EXPIRY_OPTIONS.find((o) => String(o.days ?? "never") === expiry)?.days ?? null;
    try {
      const result = await tokens.create(
        days === null ? { name: trimmed } : { name: trimmed, expiresInDays: days },
      );
      setCreated(result);
      // Keep anything typed while the request ran.
      setName((current) => (current === name ? "" : current));
    } catch {
      // Shown from tokens.mutation.error.
    }
  }

  async function remove(id: string) {
    await tokens.delete(id);
    if (created?.id === id) setCreated(null);
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Access tokens</CardTitle>
        <CardDescription>
          A token lets Claude Code, Cursor and other MCP clients use your connected accounts. Treat
          it like a password.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <form onSubmit={create} className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-48 flex-1 gap-2">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              value={name}
              maxLength={255}
              placeholder="My laptop"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={expiryId}>Expires</Label>
            <select
              id={expiryId}
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
              className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
            >
              {EXPIRY_OPTIONS.map((o) => (
                <option key={o.label} value={String(o.days ?? "never")}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" disabled={!name.trim() || tokens.mutation.isPending}>
            Create token
          </Button>
        </form>

        {tokens.mutation.error && (
          <p role="alert" className="text-sm text-destructive">
            {tokens.mutation.error.message}
          </p>
        )}

        {created && (
          <NewToken
            created={created}
            serverName={serverName}
            serverUrl={serverUrl}
            onDone={() => setCreated(null)}
          />
        )}

        {tokens.error && !tokens.data ? (
          <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
            Could not load your tokens: {tokens.error.message}
            <Button type="button" variant="outline" size="sm" onClick={() => tokens.refetch()}>
              Try again
            </Button>
          </div>
        ) : tokens.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading tokens…</p>
        ) : tokens.data?.length ? (
          <ul aria-label="Your tokens" className="divide-y">
            {tokens.data.map((token) => (
              <TokenRow
                key={token.id}
                token={token}
                onDelete={remove}
                onCancel={tokens.mutation.reset}
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">You have no tokens yet.</p>
        )}
      </CardContent>
    </Card>
  );
}
