"use client";

// `plugboard-connector-detail` (client.md §2): one connector, with the member's and the
// organization's connection, and its tools with the policy that decides which of them run, ask or
// are blocked. Data comes only through the connector hooks.

import {
  type ConnectionScope,
  type ConnectionView,
  type ConnectorTool,
  type ConnectorView,
  describeConnectError,
  describeError,
  type Policy,
  type Tier,
  useConnect,
  useConnector,
  useConnectorMutations,
  useConnectorTools,
} from "plugboard/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { PlugboardConnectButton } from "@/components/plugboard-connect-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export interface PlugboardConnectorDetailProps {
  connectorId: string;
  /**
   * Whether the member may manage the organization's connectors and shared connections
   * (`connector.manage` and `connection.shared.manage`, an admin by default). It only hides
   * controls; the server decides.
   */
  canManageOrg?: boolean;
  /**
   * The connections that the host allows, as in `config.connectionModes`; default both. A
   * connector's own `sharing` can allow fewer.
   */
  scopes?: readonly ConnectionScope[];
  /** The OAuth callback to register at a vendor; see `PlugboardConnectButton`. */
  callbackUrl?: string;
  /** Called after the connector is deleted, for example to leave its page. */
  onDeleted?: () => void;
  className?: string;
}

const SCOPES: readonly { scope: ConnectionScope; label: string }[] = [
  { scope: "personal", label: "Your connection" },
  { scope: "shared", label: "Organization connection" },
];
const ALL_SCOPES = SCOPES.map(({ scope }) => scope);

// The strictest first: where the arrow keys change a closed select, a change is saved at each step,
// and going from the default to Ask or Block must not pass Allow.
const TIERS: readonly { tier: Tier; label: string }[] = [
  { tier: "block", label: "Block" },
  { tier: "ask", label: "Ask" },
  { tier: "allow", label: "Allow" },
];
const labelOf = (tier: Tier) => TIERS.find((t) => t.tier === tier)?.label ?? tier;

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
      {children}
    </span>
  );
}

/**
 * A button that asks once more before it acts. The focus follows the buttons that swap; after a
 * success it is for `onConfirm` to move, because what the button belongs to is usually gone.
 */
function ConfirmButton({
  name,
  label,
  describedBy,
  disabled,
  onConfirm,
}: {
  /** What it does, such as "Disconnect". */
  name: string;
  /** What it does and to what, for the buttons that follow the first. */
  label: string;
  describedBy?: string;
  disabled: boolean;
  /** Rejects when it failed. */
  onConfirm(): Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) (confirming ? cancel : opener).current?.focus();
    moved.current = false;
  }, [confirming]);

  function toggle(next: boolean) {
    moved.current = true;
    setConfirming(next);
  }

  if (!confirming) {
    return (
      <Button
        ref={opener}
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        aria-describedby={describedBy}
        onClick={() => toggle(true)}
      >
        {name}
      </Button>
    );
  }
  return (
    <span className="flex gap-2">
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={disabled}
        aria-label={`Confirm: ${label}`}
        onClick={() => {
          onConfirm().then(
            () => setConfirming(false),
            () => toggle(false), // the hook keeps the error, which the card shows
          );
        }}
      >
        {name}
      </Button>
      <Button
        ref={cancel}
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-label={`Cancel: ${label}`}
        onClick={() => toggle(false)}
      >
        Cancel
      </Button>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Connections

function statusOf(connection: ConnectionView | null): string {
  if (connection?.status === "needs_reauth") return "Needs to be connected again";
  if (connection?.status !== "active") return "Not connected";
  return connection.accountLabel ? `Connected as ${connection.accountLabel}` : "Connected";
}

function Connections({
  connector,
  canManageOrg,
  scopes,
  callbackUrl,
}: {
  connector: ConnectorView;
  canManageOrg: boolean;
  scopes: readonly ConnectionScope[];
  callbackUrl: string | undefined;
}) {
  const { disconnect, deleteClient, isPending, error } = useConnectorMutations();
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const focus = () => content.current?.focus();
  const { sharing, client } = connector;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Connections</CardTitle>
        <CardDescription>
          The agent uses your connection in your own chats, and otherwise the organization&apos;s.
        </CardDescription>
      </CardHeader>
      <CardContent className="text-sm">
        <div ref={content} tabIndex={-1} className="grid gap-4 outline-none">
          <ul aria-label="Connections" className="grid gap-4">
            {SCOPES.map(({ scope, label }) => {
              const offered = scopes.includes(scope) && (sharing === "both" || sharing === scope);
              // A pending one is a sign-in that was never finished.
              const connection = connector[scope]?.status === "pending" ? null : connector[scope];
              // A connection of a scope that was turned off later can still be removed.
              if (!offered && !connection) return null;
              const labelId = `${id}-${scope}`;
              return (
                <li key={scope} className="flex flex-wrap items-center gap-2">
                  <span className="mr-auto">
                    <span id={labelId}>{label}</span>:{" "}
                    <span className="text-muted-foreground">{statusOf(connection)}</span>
                  </span>
                  {(scope === "personal" || canManageOrg) && (
                    <>
                      {connection && (
                        <ConfirmButton
                          name="Disconnect"
                          label={`Disconnect ${label.toLowerCase()}`}
                          describedBy={labelId}
                          disabled={isPending}
                          onConfirm={() => disconnect(connector.id, scope).then(focus)}
                        />
                      )}
                      {offered && (
                        <PlugboardConnectButton
                          connectorId={connector.id}
                          scope={scope}
                          canManageOrg={canManageOrg}
                          {...(callbackUrl !== undefined && { callbackUrl })}
                          showSignInError={false}
                          size="sm"
                          variant={connection?.status === "active" ? "outline" : "default"}
                          disabled={isPending}
                          aria-describedby={labelId}
                        >
                          {connection?.status === "active" ? "Reconnect" : "Connect"}
                        </PlugboardConnectButton>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {/* The server gives it to admins only. */}
          {client && (
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <span id={`${id}-client`} className="mr-auto min-w-0">
                OAuth client <code className="break-all">{client.clientId}</code> of{" "}
                <span className="break-all">{client.issuer}</span>
              </span>
              <ConfirmButton
                name="Remove"
                label="Remove the OAuth client"
                describedBy={`${id}-client`}
                disabled={isPending}
                onConfirm={() => deleteClient(connector.id).then(focus)}
              />
              <p className="basis-full text-xs text-muted-foreground">
                To use another client, remove this one and connect again. Connections that were made
                with it may stop working until then.
              </p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {describeError(error)}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Tools and policy

type PolicyChange = (policy: Policy) => Policy;

/** Sets a tool's own tier, or with null removes it, so the tool follows the default again. */
function toolTier(name: string, tier: Tier | null): PolicyChange {
  return (policy) => {
    const others = Object.entries(policy.tools ?? {}).filter(([key]) => key !== name);
    return {
      ...policy,
      tools: Object.fromEntries(tier === null ? others : [...others, [name, tier]]),
    };
  };
}

function defaultTier(tier: Tier | null): PolicyChange {
  return ({ default: _, ...policy }) => (tier === null ? policy : { ...policy, default: tier });
}

function gatewayAsk(value: "list" | "hide"): PolicyChange {
  return (policy) => ({ ...policy, gatewayAsk: value });
}

const ownTier = (policy: Policy, name: string): Tier | null =>
  (policy.tools && Object.hasOwn(policy.tools, name) && policy.tools[name]) || null;

function TierSelect({
  id,
  label,
  value,
  unset,
  onChange,
}: {
  id?: string;
  label?: string;
  value: Tier | null;
  /** What it says when no tier is chosen. */
  unset: string;
  onChange(tier: Tier | null): void;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => onChange((e.target.value || null) as Tier | null)}
      className="h-8 rounded-md border border-input bg-transparent px-2 text-sm shadow-xs"
    >
      <option value="">{unset}</option>
      {TIERS.map(({ tier, label }) => (
        <option key={tier} value={tier}>
          {label}
        </option>
      ))}
    </select>
  );
}

function ToolRow({ tool, children }: { tool: ConnectorTool; children: ReactNode }) {
  const title = tool.title ?? tool.annotations?.title;
  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <div className="grid min-w-0 gap-1">
        <span>
          <code className="break-all">{tool.name}</code>
          {title && title !== tool.name && ` ${title}`}
        </span>
        {tool.description && (
          <p className="line-clamp-2 text-muted-foreground">{tool.description}</p>
        )}
      </div>
      {children}
    </li>
  );
}

function Tools({ connector, canManageOrg }: { connector: ConnectorView; canManageOrg: boolean }) {
  const tools = useConnectorTools(connector.id);
  const { updatePolicy, error } = useConnectorMutations();
  // Changes that are being saved. They are shown at once, on top of the policy that was loaded.
  const [saving, setSaving] = useState<readonly PolicyChange[]>([]);
  const policy = saving.reduce((result, change) => change(result), connector.policy);
  const id = useId();

  function change(next: PolicyChange) {
    setSaving((changes) => [...changes, next]);
    updatePolicy(connector.id, next)
      .catch(() => {}) // shown from `error`
      .finally(() => setSaving((changes) => changes.filter((other) => other !== next)));
  }

  /** The tier of a tool is known without its own setting only while nothing is changing. */
  const unsetLabel = (tool: ConnectorTool) =>
    saving.length === 0 && !tools.isFetching && ownTier(connector.policy, tool.name) === null
      ? `Default (${labelOf(tool.tier)})`
      : "Default";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tools</CardTitle>
        <CardDescription>
          In chat, their names start with <code>{connector.slug}_</code>. The agent uses a tool set
          to Allow by itself, waits for your approval before each call of one set to Ask, and never
          sees one set to Block.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {canManageOrg && (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={`${id}-default`}>Default for tools without their own setting</label>
              <TierSelect
                id={`${id}-default`}
                value={policy.default ?? null}
                unset="Allow what only reads, Ask for the rest"
                onChange={(tier) => change(defaultTier(tier))}
              />
            </div>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={policy.gatewayAsk === "hide"}
                onChange={(e) => change(gatewayAsk(e.target.checked ? "hide" : "list"))}
              />
              Hide tools set to Ask from clients of the MCP gateway, which cannot ask you here
            </label>
          </div>
        )}
        {(error ?? tools.error) && (
          <p role="alert" className="text-destructive">
            {describeError((error ?? tools.error) as NonNullable<typeof error>)}
          </p>
        )}
        {tools.isLoading ? (
          <p className="text-muted-foreground">Loading tools…</p>
        ) : tools.data?.tools.length === 0 ? (
          <p className="text-muted-foreground">
            {tools.data.fetchedAt === null
              ? "Connect it to see its tools."
              : "This server has no tools."}
          </p>
        ) : (
          <ul aria-label="Tools" className="divide-y">
            {tools.data?.tools.map((tool) => (
              <ToolRow key={tool.name} tool={tool}>
                {canManageOrg ? (
                  <TierSelect
                    label={`Policy of ${tool.name}`}
                    value={ownTier(policy, tool.name)}
                    unset={unsetLabel(tool)}
                    onChange={(tier) => change(toolTier(tool.name, tier))}
                  />
                ) : (
                  <span>{labelOf(tool.tier)}</span>
                )}
              </ToolRow>
            ))}
          </ul>
        )}
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={tools.isFetching}
            onClick={() => tools.refresh()}
          >
            Refresh the list
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------

export function PlugboardConnectorDetail(props: PlugboardConnectorDetailProps) {
  // Another connector starts anew: no open question or unsaved change carries over to it.
  return <ConnectorDetail key={props.connectorId} {...props} />;
}

function ConnectorDetail({
  connectorId,
  canManageOrg = false,
  scopes = ALL_SCOPES,
  callbackUrl,
  onDeleted,
  className,
}: PlugboardConnectorDetailProps) {
  const { data: connector, error, refetch } = useConnector(connectorId);
  const { update, delete: remove, isPending, error: changeError } = useConnectorMutations();
  const { result } = useConnect();
  const [deleted, setDeleted] = useState(false);

  if (deleted) return <p className="text-sm text-muted-foreground">The connector is deleted.</p>;
  // The result is the provider's, so it can be another connector's.
  const signInError = result?.status === "error" && result.connectorId === connectorId && (
    <p role="alert" className="text-sm text-destructive">
      Connecting failed: {describeConnectError(result.code)}
    </p>
  );
  if (!connector || error?.code === "not_found") {
    return (
      <div className={`grid gap-3 ${className ?? ""}`}>
        {/* It can say why the connector is missing, such as another organization. */}
        {signInError}
        {error ? (
          <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
            Could not load the connector: {describeError(error)}
            <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Loading…</p>
        )}
      </div>
    );
  }

  return (
    <div className={`grid gap-6 ${className ?? ""}`}>
      <header className="flex flex-wrap items-start gap-3">
        {connector.iconUrl && (
          <img
            src={connector.iconUrl}
            alt=""
            referrerPolicy="no-referrer"
            className="size-8 shrink-0"
          />
        )}
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold">{connector.title}</h1>
            {connector.source === "registry" && <Badge>Unverified</Badge>}
            {!connector.enabled && <Badge>Off</Badge>}
          </div>
          {connector.description && (
            <p className="text-sm text-muted-foreground">{connector.description}</p>
          )}
          <p className="text-sm break-all text-muted-foreground">{connector.url}</p>
        </div>
        {canManageOrg && (
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isPending}
              onClick={() => {
                update(connectorId, { enabled: !connector.enabled }).catch(() => {}); // shown below
              }}
            >
              Turn {connector.enabled ? "off" : "on"}
            </Button>
            <ConfirmButton
              name="Delete"
              label={`Delete ${connector.title} and its connections`}
              disabled={isPending}
              onConfirm={async () => {
                await remove(connectorId);
                setDeleted(true);
                onDeleted?.();
              }}
            />
          </div>
        )}
      </header>
      {signInError}
      {(changeError ?? error) && (
        <p role="alert" className="text-sm text-destructive">
          {describeError((changeError ?? error) as NonNullable<typeof error>)}
        </p>
      )}
      <Connections
        connector={connector}
        canManageOrg={canManageOrg}
        scopes={scopes}
        callbackUrl={callbackUrl}
      />
      <Tools connector={connector} canManageOrg={canManageOrg} />
    </div>
  );
}
