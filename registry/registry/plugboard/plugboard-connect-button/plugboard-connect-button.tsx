"use client";

// `plugboard-connect-button` (client.md §2): connects a connector for the member or for the
// organization. A server without credentials connects at once, and an OAuth server sends the
// browser to its sign-in. When the server needs an API key, or an OAuth client that an admin has
// to register, the button gives way to the form for it. Data comes only through `useConnect` and
// `useConnectorMutations`.

import {
  type ConnectionScope,
  describeConnectError,
  describeError,
  type HeaderDecl,
  isPlugboardClientError,
  type PlugboardClientError,
  type SetClientInput,
  useConnect,
  useConnectorMutations,
  usePlugboardClient,
} from "plugboard/react";
import {
  type ComponentProps,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PlugboardConnectButtonProps
  extends Pick<
    ComponentProps<typeof Button>,
    "variant" | "size" | "disabled" | "aria-label" | "aria-describedby"
  > {
  connectorId: string;
  /** Whose connection: the member's own (`personal`, the default) or the organization's. */
  scope?: ConnectionScope;
  /**
   * Whether the member may manage the organization's connectors (`connector.manage`, an admin by
   * default). Only then is the form for an OAuth client shown; the server decides.
   */
  canManageOrg?: boolean;
  /** Where the authorization server sends the browser back to; default this page. */
  returnTo?: string;
  /**
   * The OAuth callback that an admin registers at the vendor, shown with the form for an OAuth
   * client. Default: this page's origin plus the provider's `basePath` and `/oauth/callback`,
   * which is right when `baseURL` is the origin of the page.
   */
  callbackUrl?: string;
  /**
   * Whether to show that the last sign-in failed, when the browser comes back from it (default
   * true). Turn it off where the page shows `useConnect().result` itself, and on the second button
   * for the same connector, because the result does not say which of them started it.
   */
  showSignInError?: boolean;
  /** Called when the connector is connected without leaving the page. */
  onConnected?: () => void;
  /** Default "Connect". */
  children?: ReactNode;
}

export interface HeaderField {
  /** The key in `headerValues`: a header's name, or a variable of its template. */
  key: string;
  description: string | undefined;
  required: boolean;
  secret: boolean;
  /** What Plugboard uses when only this field is left empty. */
  defaultValue: string | undefined;
}

/**
 * The fields that ask for the values of declared headers (auth.md §2), one for each key. They are
 * for a server that has just refused a request without any, so the only field is required, whatever
 * its declaration says: most entries of the MCP registry do not mark their key as required.
 */
export function headerFields(headers: readonly HeaderDecl[]): HeaderField[] {
  const fields = new Map<string, HeaderField>();
  const add = (field: HeaderField) => {
    const same = fields.get(field.key);
    fields.set(field.key, {
      ...field,
      description: same?.description ?? field.description,
      required: field.required || same?.required === true,
      secret: field.secret || same?.secret === true,
    });
  };
  for (const { name, description, isRequired = true, isSecret, value, variables } of headers) {
    if (value === undefined) {
      const secret = isSecret !== false;
      add({ key: name, description, required: isRequired, secret, defaultValue: undefined });
      continue;
    }
    // The server's own rule for a `{variable}` in a template.
    const keys = new Set(Array.from(value.matchAll(/\{([^{}\s]+)\}/g), ([, key = ""]) => key));
    for (const key of keys) {
      const variable = variables && Object.hasOwn(variables, key) ? variables[key] : undefined;
      const secret = variable?.isSecret !== false;
      const defaultValue = variable?.default?.trim() || undefined;
      add({
        key,
        description: variable?.description ?? description,
        required: isRequired && variable?.isRequired !== false && variable?.default === undefined,
        secret,
        // An optional header without any value is left out, and its defaults with it.
        defaultValue: isRequired ? defaultValue : undefined,
      });
    }
  }
  const all = [...fields.values()];
  return all.length === 1
    ? all.map((only) => ({ ...only, required: only.defaultValue === undefined }))
    : all;
}

function FormButtons({
  submit,
  isPending,
  onCancel,
}: {
  submit: string;
  isPending: boolean;
  onCancel(): void;
}) {
  return (
    <div className="flex gap-2">
      <Button type="submit" size="sm" disabled={isPending}>
        {submit}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={isPending} onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function HeadersForm({
  headers,
  isPending,
  onSubmit,
  onCancel,
}: {
  headers: readonly HeaderDecl[];
  isPending: boolean;
  onSubmit(values: Record<string, string>): void;
  onCancel(): void;
}) {
  const id = useId();
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const fields = headerFields(headers);
  // None is marked, but the server refuses a request without any.
  const needsOne =
    fields.length > 0 &&
    fields.every((field) => !field.required && field.defaultValue === undefined);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Read from the form, so the keys are never kept in the component's state. The inputs are
    // named by position, because a publisher chooses the header names.
    const form = new FormData(event.currentTarget);
    const values = fields.map(({ key }, i) => [key, String(form.get(`value-${i}`) ?? "")] as const);
    onSubmit(Object.fromEntries(values.filter(([, value]) => value.trim() !== "")));
  }

  return (
    <form onSubmit={submit} aria-label="API key" className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        This server needs a key. It is stored encrypted and sent only to this server.
        {needsOne && " Fill in at least one field."}
      </p>
      {fields.map((field, i) => (
        <div key={field.key} className="grid gap-2">
          <Label htmlFor={`${id}-${i}`}>
            {field.key}
            {!field.required && !needsOne && " (optional)"}
          </Label>
          <Input
            ref={i === 0 ? first : undefined}
            id={`${id}-${i}`}
            name={`value-${i}`}
            type={field.secret ? "password" : "text"}
            // Browsers ignore "off" for passwords, and would fill in the member's own.
            autoComplete={field.secret ? "new-password" : "off"}
            spellCheck={false}
            required={field.required}
            placeholder={field.defaultValue}
            aria-describedby={field.description ? `${id}-${i}-description` : undefined}
          />
          {field.description && (
            <p id={`${id}-${i}-description`} className="text-xs text-muted-foreground">
              {field.description}
            </p>
          )}
        </div>
      ))}
      <FormButtons submit="Save and connect" isPending={isPending} onCancel={onCancel} />
    </form>
  );
}

function ClientForm({
  issuer,
  callbackUrl,
  isPending,
  onSubmit,
  onCancel,
}: {
  issuer: string;
  callbackUrl: string | undefined;
  isPending: boolean;
  onSubmit(client: SetClientInput): void;
  onCancel(): void;
}) {
  const id = useId();
  const { basePath } = usePlugboardClient();
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  // Read in the browser only: the form opens after an answer of the server.
  const callback = callbackUrl ?? `${window.location.origin}${basePath}/oauth/callback`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const clientSecret = String(form.get("client-secret") ?? "").trim();
    onSubmit({
      issuer,
      clientId: String(form.get("client-id") ?? "").trim(),
      ...(clientSecret && { clientSecret }),
    });
  }

  return (
    <form onSubmit={submit} aria-label="OAuth client" className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        This server accepts only apps that are registered with it. Register an OAuth app at{" "}
        <span className="break-all">{issuer}</span> with the redirect URL{" "}
        <code className="break-all">{callback}</code>, and enter its client here. The whole
        organization uses it.
      </p>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-client-id`}>Client ID</Label>
        {/* Not only blanks, which `required` alone lets through. */}
        <Input
          ref={first}
          id={`${id}-client-id`}
          name="client-id"
          autoComplete="off"
          spellCheck={false}
          pattern=".*\S.*"
          required
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-client-secret`}>Client secret (optional)</Label>
        <Input
          id={`${id}-client-secret`}
          name="client-secret"
          type="password"
          autoComplete="new-password"
        />
      </div>
      <FormButtons submit="Save and connect" isPending={isPending} onCancel={onCancel} />
    </form>
  );
}

type Form = { type: "headers"; headers: HeaderDecl[] } | { type: "client"; issuer: string };

/** The form that an error of connect asks for, if any. */
function formFor(error: PlugboardClientError): Form | null {
  if (isPlugboardClientError(error, "headers_required")) {
    return { type: "headers", headers: error.details.headers };
  }
  if (isPlugboardClientError(error, "client_registration_required")) {
    return { type: "client", issuer: error.details.issuer };
  }
  return null;
}

export function PlugboardConnectButton(props: PlugboardConnectButtonProps) {
  // Another connector or scope starts anew, so an open form never sends its key to another server.
  return <ConnectButton key={`${props.connectorId} ${props.scope}`} {...props} />;
}

function ConnectButton({
  connectorId,
  scope = "personal",
  canManageOrg = false,
  returnTo,
  callbackUrl,
  showSignInError = true,
  onConnected,
  children = "Connect",
  disabled,
  ...button
}: PlugboardConnectButtonProps) {
  const { connect, result, isPending: isConnecting } = useConnect();
  const { setClient, isPending: isSaving } = useConnectorMutations();
  const isPending = isConnecting || isSaving;
  const [form, setForm] = useState<Form | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  // Closing the form gives the focus back to the button that opened it.
  useEffect(() => {
    if (!form && wasOpen.current) opener.current?.focus();
    wasOpen.current = form !== null;
  }, [form]);

  async function start(headerValues?: Record<string, string>) {
    setFailure(null);
    try {
      const { status } = await connect(connectorId, {
        scope,
        ...(headerValues && { headerValues }),
        ...(returnTo !== undefined && { returnTo }),
      });
      if (status !== "connected") return; // the browser leaves the page
      setForm(null);
      onConnected?.();
    } catch (cause) {
      const error = cause as PlugboardClientError;
      const next = formFor(error);
      if (next?.type === "client" && !canManageOrg) {
        setForm(null);
        setFailure(
          "An admin of the organization has to add an OAuth client for this server first.",
        );
        return;
      }
      if (next) setForm(next);
      // A refused key keeps its form; a client was saved before this connect, so its form is done.
      else if (form?.type === "client") setForm(null);
      // The answer that opens a form is no failure; the same answer to that form is.
      if (!next || next.type === form?.type) setFailure(describeError(error));
    }
  }

  async function saveClient(client: SetClientInput) {
    setFailure(null);
    try {
      await setClient(connectorId, client);
    } catch (cause) {
      setFailure(describeError(cause as PlugboardClientError));
      return;
    }
    await start();
  }

  function cancel() {
    setFailure(null);
    setForm(null);
  }

  const failedSignIn =
    showSignInError && result?.status === "error" && result.connectorId === connectorId;
  const message = failure ?? (failedSignIn ? describeConnectError(result.code) : null);
  const alert = message && (
    <p role="alert" className="basis-full text-sm text-destructive">
      {message}
    </p>
  );
  if (form) {
    return (
      <div className="grid basis-full gap-3">
        {form.type === "headers" ? (
          <HeadersForm
            headers={form.headers}
            isPending={isPending}
            onSubmit={start}
            onCancel={cancel}
          />
        ) : (
          <ClientForm
            issuer={form.issuer}
            callbackUrl={callbackUrl}
            isPending={isPending}
            onSubmit={saveClient}
            onCancel={cancel}
          />
        )}
        {alert}
      </div>
    );
  }
  return (
    <>
      <Button
        {...button}
        ref={opener}
        type="button"
        disabled={disabled || isPending}
        onClick={() => start()}
      >
        {children}
      </Button>
      {alert}
    </>
  );
}
