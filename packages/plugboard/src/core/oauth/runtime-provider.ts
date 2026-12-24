// Owner: the runtime OAuth issue (#7). Runtime-mode OAuth (auth.md §1.4, §3.3): what `caps.runtime`
// and the gateway hand the MCP SDK transport for an OAuth connection. Tokens are read from the
// store on every request, refreshed tokens are saved with compare-and-swap, credentials are never
// deleted, and every refresh failure the caller sees is `auth_required` or `upstream_error` (a
// store or decryption failure is a server fault and propagates, contracts.md §2).

import { isDeepStrictEqual } from "node:util";
import {
  type AuthProvider,
  auth,
  extractWWWAuthenticateParams,
  type FetchLike,
  type OAuthClientInformationContext,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  OAuthError,
  OAuthErrorCode,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import type { ResolvedConfig } from "../config.ts";
import { aad, decryptJson, encryptJson } from "../encrypted.ts";
import { isPlugboardError, PlugboardError, ServerFault } from "../errors.ts";
import { redactor, upstreamFailure } from "../headers.ts";
import type { Store } from "../store.ts";
import type { Cipher, Connection, ConnectionSecrets, Connector } from "../types.ts";
import {
  callbackUrl,
  clientDocumentUrl,
  clientMetadata,
  issuersMatch,
  preregisteredClient,
} from "./client-identity.ts";

/**
 * Longest one refresh can hold the other requests of its connection. Every refresh ends in a
 * `finally`, so this only bounds a refresh that hangs. Each OAuth request has at most 15 seconds
 * (the checked fetch's `discovery` purpose, security.md §1); a refresh without cached discovery
 * makes up to three. A mutable object so tests can shorten it.
 */
export const refreshGate = { maxHoldMs: 60_000 };

/** Connections whose discovery state one process keeps; the oldest is dropped beyond this. */
const MAX_DISCOVERY_ENTRIES = 1000;

/**
 * Attempts at a compare-and-swap write before giving up. Each loss means another write to the
 * row won (a label rename, a status change); ten in a row within one refresh does not happen in
 * practice, and the refreshed tokens would then be lost and the next refresh get `invalid_grant`.
 */
const MAX_CAS_ATTEMPTS = 10;

/** OAuth errors that say the grant or the client is no longer accepted. */
const DEAD_GRANT_CODES: ReadonlySet<string> = new Set([
  OAuthErrorCode.InvalidGrant,
  OAuthErrorCode.InvalidClient,
  OAuthErrorCode.UnauthorizedClient,
  OAuthErrorCode.InvalidDpopProof,
]);

type RecordedClient = NonNullable<ConnectionSecrets["client"]>;
type ConnectorRef = Pick<Connector, "id" | "slug">;
type ConnectionRef = Pick<Connection, "id" | "orgId" | "ownerUserId">;
type UnauthorizedContext = Parameters<NonNullable<AuthProvider["onUnauthorized"]>>[0];

/** Thrown inside a refresh when the stored tokens changed under it; the transport retries. */
class StoredTokensChanged extends Error {
  override readonly name = "StoredTokensChanged";
}

/**
 * One refresh per connection per process (auth.md §3.3): the holder refreshes, everyone else
 * waits for it and then reads the stored result. A hold ends when the holder releases it or after
 * `refreshGate.maxHoldMs`, whichever comes first.
 */
class RefreshGate {
  private readonly holds = new Map<string, Promise<void>>();

  /** Waits for the running refresh of this connection, if any. */
  async wait(connectionId: string): Promise<void> {
    await this.holds.get(connectionId);
  }

  /** Waits until no refresh runs, then holds the connection; returns the release function. */
  async acquire(connectionId: string): Promise<() => void> {
    for (let current = this.holds.get(connectionId); current; ) {
      await current;
      current = this.holds.get(connectionId);
    }
    let resolve!: () => void;
    const hold = new Promise<void>((r) => {
      resolve = r;
    });
    this.holds.set(connectionId, hold);
    const release = () => {
      clearTimeout(timer);
      if (this.holds.get(connectionId) === hold) this.holds.delete(connectionId);
      resolve();
    };
    const timer = setTimeout(release, refreshGate.maxHoldMs);
    timer.unref?.();
    return release;
  }
}

export interface RuntimeOAuthDeps {
  config: ResolvedConfig;
  store: Store;
  crypto: Cipher;
}

interface SharedState {
  deps: RuntimeOAuthDeps;
  gate: RefreshGate;
  /** Discovery state per connection id, cached for this process (auth.md §1.4). */
  discovery: Map<string, OAuthDiscoveryState>;
}

/** The per-process state of runtime OAuth: the discovery cache and the refresh gate. */
export interface RuntimeOAuth {
  /**
   * The transport's auth provider for one OAuth connection (an MCP SDK `AuthProvider`). Cheap:
   * build one per transport. It reads the row on each use, so it never holds stale tokens.
   */
  provider(connector: ConnectorRef, connection: ConnectionRef): RuntimeAuthProvider;
  /**
   * The runtime-mode `OAuthClientProvider` for one refresh, as `provider()` uses it: it shares
   * this process's discovery cache but takes no gate, and what `auth()` throws with it must go
   * through its `settle()`. For tests and for adapters that run `auth()` themselves.
   */
  refreshProvider(connector: ConnectorRef, connection: ConnectionRef): RuntimeModeProvider;
}

/**
 * Creates the per-process runtime OAuth state. `createRuntime` (runtime.md §1) makes one per
 * `plugboard()` instance, so the discovery cache and the refresh gate are per process.
 */
export function createRuntimeOAuth(deps: RuntimeOAuthDeps): RuntimeOAuth {
  const shared: SharedState = { deps, gate: new RefreshGate(), discovery: new Map() };
  return {
    provider: (connector, connection) => new RuntimeAuthProvider(shared, connector, connection),
    refreshProvider: (connector, connection) =>
      new RuntimeModeProvider(shared, connector, connection),
  };
}

/**
 * What the transport uses (auth.md §1.4). It is an `AuthProvider`, not an `OAuthClientProvider`,
 * so that Plugboard runs the SDK's `auth()` itself and controls how every refresh ends: under the
 * connection's refresh gate, with a fresh `RuntimeModeProvider` per refresh, and with every
 * failure turned into `auth_required` or `upstream_error`.
 */
export class RuntimeAuthProvider implements AuthProvider {
  /** The access token this transport last sent. */
  private lastSent: string | undefined;
  /** The access token each response's request carried, when the transport's fetch is wrapped. */
  private readonly sentBy = new WeakMap<Response, string | undefined>();
  private readonly shared: SharedState;
  private readonly connector: ConnectorRef;
  private readonly connection: ConnectionRef;

  constructor(shared: SharedState, connector: ConnectorRef, connection: ConnectionRef) {
    this.shared = shared;
    this.connector = connector;
    this.connection = connection;
  }

  /** Per request: waits for a refresh running in this process, then reads the stored token. */
  async token(): Promise<string | undefined> {
    await this.shared.gate.wait(this.connection.id);
    const row = await readRow(this.shared, this.connection);
    const token = row ? decryptSecrets(this.shared, row).tokens?.access_token : undefined;
    this.lastSent = token;
    return token;
  }

  /**
   * Wraps the transport's fetch so `onUnauthorized` knows which token the failing request
   * carried; without it, the token this transport last sent stands in. `connectUpstream` wraps
   * its fetch with it; a transport built elsewhere should too (runtime.md §2).
   */
  wrapFetch(fetch: FetchLike): FetchLike {
    return async (input, init) => {
      const authorization = new Headers(init?.headers).get("authorization");
      const response = await fetch(input, init);
      this.sentBy.set(response, authorization?.replace(/^\S+\s+/, "") ?? undefined);
      return response;
    };
  }

  /**
   * A 401: refresh under the gate, then the transport retries the request once with `token()`.
   * When the stored token is no longer the one the failing request sent, another refresh (or a
   * new connect) already replaced it, so the retry uses the stored token without refreshing.
   */
  async onUnauthorized(ctx: UnauthorizedContext): Promise<void> {
    const sent = this.sentBy.has(ctx.response) ? this.sentBy.get(ctx.response) : this.lastSent;
    const release = await this.shared.gate.acquire(this.connection.id);
    const run = new RuntimeModeProvider(this.shared, this.connector, this.connection);
    try {
      const row = await readRow(this.shared, this.connection);
      if (!row) throw run.authRequired("not_connected");
      const stored = decryptSecrets(this.shared, row).tokens?.access_token;
      if (stored !== undefined && stored !== sent && row.status === "active") return;
      run.startFrom(row);

      const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(ctx.response);
      let result: Awaited<ReturnType<typeof auth>>;
      try {
        result = await auth(run, {
          serverUrl: ctx.serverUrl,
          ...(resourceMetadataUrl && { resourceMetadataUrl }),
          ...(scope && { scope }),
          fetchFn: ctx.fetchFn,
        });
      } catch (error) {
        await run.settle(error);
        return;
      }
      if (result !== "AUTHORIZED") throw run.authRequired("needs_reauth");
    } finally {
      release();
    }
  }
}

/** What one refresh read: the row's version and secrets, and the tokens it starts from. */
interface Run {
  version: number;
  secrets: ConnectionSecrets;
  /** The comparison of auth.md §3.3 uses these. */
  startedFrom: StoredOAuthTokens;
}

/**
 * The runtime-mode `OAuthClientProvider` of auth.md §1.4, one per refresh. `RuntimeAuthProvider`
 * builds it, calls the SDK's `auth()` with it and settles whatever `auth()` throws.
 */
export class RuntimeModeProvider implements OAuthClientProvider {
  private run: Run | undefined;
  private readonly shared: SharedState;
  private readonly connector: ConnectorRef;
  private readonly connection: ConnectionRef;
  private readonly redirect: string;
  private readonly metadata: OAuthClientMetadata;
  /** Set once the recorded client is known to be CIMD (auth.md §1.4). */
  clientMetadataUrl: string | undefined;

  constructor(shared: SharedState, connector: ConnectorRef, connection: ConnectionRef) {
    this.shared = shared;
    this.connector = connector;
    this.connection = connection;
    this.redirect = callbackUrl(shared.deps.config);
    this.metadata = clientMetadata(shared.deps.config);
  }

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return this.metadata;
  }

  /**
   * The recorded `secrets.client`, issuer-stamped (auth.md §1.2): never the selection order, so a
   * pre-registered client added later does not change the client a refresh token is bound to. The
   * SDK calls it once per `auth()` attempt before it uses any credential, so this is where the run
   * reads the row: the client and the tokens come from one read.
   */
  async clientInformation(
    ctx?: OAuthClientInformationContext,
  ): Promise<StoredOAuthClientInformation> {
    if (!this.run) this.startFrom(await readRow(this.shared, this.connection));
    const { secrets, startedFrom } = this.run as Run;
    const client = secrets.client;
    const tokenIssuer = startedFrom.issuer;
    if (
      !client ||
      (ctx && !issuersMatch(client.issuer, ctx.issuer)) ||
      (ctx && tokenIssuer !== undefined && !issuersMatch(tokenIssuer, ctx.issuer))
    ) {
      // No client, or the resource now names another authorization server: only a new connect
      // helps. A cached discovery state may be what changed, so drop it too.
      this.shared.discovery.delete(this.connection.id);
      if ((await this.markNeedsReauth(startedFrom)) === "changed") throw new StoredTokensChanged();
      throw this.authRequired("needs_reauth");
    }
    this.clientMetadataUrl =
      client.kind === "cimd" ? clientDocumentUrl(this.shared.deps.config) : undefined;
    return toClientInformation(await this.withCurrentSecret(client));
  }

  /**
   * Starts the run from a row read under the gate (by `RuntimeAuthProvider`, or by the first
   * `clientInformation` call). Throws `auth_required` for a row that cannot be refreshed.
   */
  startFrom(row: Connection | null): void {
    if (!row || row.status === "pending") throw this.authRequired("not_connected");
    // Another refresh found the grant dead while this one waited: asking again cannot help.
    if (row.status === "needs_reauth") throw this.authRequired("needs_reauth");
    const secrets = decryptSecrets(this.shared, row);
    if (!secrets.tokens) throw this.authRequired("not_connected");
    this.run = { version: row.version, secrets, startedFrom: secrets.tokens };
  }

  /** Inside `auth()`: the tokens this run read with the client. */
  async tokens(): Promise<StoredOAuthTokens | undefined> {
    return this.run?.startedFrom;
  }

  /**
   * Compare-and-swap on the version this run read (auth.md §3.3). On a mismatch, re-read: when
   * the stored tokens are still the ones this run started from, nothing else refreshed and the
   * write is retried; otherwise another process refreshed or the user connected again, and the
   * stored tokens are kept. A successful refresh proves the grant is alive, so the connection is
   * set active again.
   */
  async saveTokens(tokens: StoredOAuthTokens): Promise<void> {
    const run = this.run;
    if (!run) throw new Error("saveTokens outside a refresh");
    if (isIssuerStamp(tokens, run.startedFrom)) return; // the SDK stamping legacy tokens
    let { version, secrets } = run;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        const row = await readRow(this.shared, this.connection);
        // Disconnected during the refresh: nothing to save into, and nothing to retry with.
        if (!row) throw this.authRequired("not_connected");
        const stored = decryptSecrets(this.shared, row);
        if (!isDeepStrictEqual(stored.tokens, run.startedFrom)) return; // another write won
        version = row.version;
        secrets = stored;
      }
      const written = await updateRow(
        this.shared,
        this.connection,
        {
          secrets: encryptJson<ConnectionSecrets>(
            this.shared.deps.crypto,
            { ...secrets, tokens },
            aad.connectionSecrets(this.connection.id),
          ),
          status: "active",
          expiresAt: expiresAt(tokens),
        },
        version,
      );
      if (written === "gone") throw this.authRequired("not_connected");
      if (written !== "mismatch") return;
    }
    throw new PlugboardError("conflict", "The connection kept changing; try again");
  }

  /**
   * Runtime never starts a browser flow (auth.md §1.4). Without a refresh token only a new connect
   * helps, so the connection is marked. With one, the SDK only gets here after the refresh failed
   * with a network or server error, which says nothing about the grant: `upstream_error`.
   */
  async redirectToAuthorization(): Promise<never> {
    const run = this.run;
    if (run?.startedFrom.refresh_token) {
      throw new PlugboardError("upstream_error", "The authorization server failed", {
        message: "the token refresh failed with a network or server error",
      });
    }
    if (run && (await this.markNeedsReauth(run.startedFrom)) === "changed") {
      throw new StoredTokensChanged();
    }
    throw this.authRequired("needs_reauth");
  }

  /**
   * Never deletes (auth.md §3.3). For `tokens`, `all` and `client` it compares tokens, not
   * versions: when the stored tokens differ from the ones this run started from, another process
   * refreshed or the user connected again, so the refresh ends and the transport retries the
   * request with the stored tokens (without refreshing again). Otherwise the grant is dead: the connection is set to `needs_reauth` and this throws
   * `auth_required`, because after a return the SDK would refresh again with the dead token.
   */
  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery",
  ): Promise<void> {
    if (scope === "discovery") {
      this.shared.discovery.delete(this.connection.id);
      return;
    }
    if (scope === "verifier" || !this.run) return;
    const outcome = await this.markNeedsReauth(this.run.startedFrom);
    if (outcome === "gone") throw this.authRequired("not_connected");
    if (outcome === "changed") throw new StoredTokensChanged();
    throw this.authRequired("needs_reauth");
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    const cache = this.shared.discovery;
    cache.delete(this.connection.id);
    cache.set(this.connection.id, state);
    if (cache.size > MAX_DISCOVERY_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.shared.discovery.get(this.connection.id);
  }

  /** `auth()` saves a verifier just before `redirectToAuthorization`; runtime never uses it. */
  saveCodeVerifier(): void {}

  codeVerifier(): string {
    throw new Error("Runtime mode never exchanges an authorization code");
  }

  /**
   * Turns whatever the SDK's `auth()` threw into what the caller sees. Plugboard's own errors pass
   * through. Changed stored tokens return, so the transport retries with them. An OAuth error that
   * says the grant is dead (the SDK retries once, so this is the second one) gets the token
   * comparison. Anything else is `upstream_error`.
   */
  async settle(error: unknown): Promise<void> {
    if (error instanceof StoredTokensChanged) return;
    if (isPlugboardError(error)) throw error;
    if (error instanceof OAuthError && DEAD_GRANT_CODES.has(error.code) && this.run) {
      const outcome = await this.markNeedsReauth(this.run.startedFrom);
      if (outcome === "changed") return;
      throw this.authRequired(outcome === "gone" ? "not_connected" : "needs_reauth");
    }
    // Still tagged: the SDK and the caller's own `toUpstreamError` see it next.
    if (error instanceof ServerFault) throw error;
    // An authorization server may echo what it refused.
    const { tokens, client } = this.run?.secrets ?? {};
    const secrets = [tokens?.access_token, tokens?.refresh_token, client?.client_secret];
    throw upstreamFailure(error, redactor(secrets.filter((s) => s !== undefined)));
  }

  authRequired(reason: "not_connected" | "needs_reauth"): PlugboardError<"auth_required"> {
    const { config } = this.shared.deps;
    const connectUrl = config.connectUrl?.({ id: this.connector.id, slug: this.connector.slug });
    return new PlugboardError(
      "auth_required",
      reason === "needs_reauth"
        ? "The connection needs to be authorized again"
        : "The connection is not connected",
      {
        connectorId: this.connector.id,
        connectorSlug: this.connector.slug,
        connectionId: this.connection.id,
        scope: this.connection.ownerUserId === null ? "shared" : "personal",
        reason,
        ...(connectUrl !== undefined && { connectUrl }),
      },
    );
  }

  /**
   * A pre-registered client keeps its `client_id`, but its secret is read again from config or
   * `pb_connector.client` while the `client_id` still matches, so an admin can rotate the secret
   * without breaking connections (auth.md §1.2).
   */
  private async withCurrentSecret(client: RecordedClient): Promise<RecordedClient> {
    if (client.kind !== "preregistered") return client;
    const { config, crypto, store } = this.shared.deps;
    const current = await ServerFault.tag(async () => {
      const connector = await store.connectors.get(this.connection.orgId, this.connector.id);
      return connector && preregisteredClient(config, crypto, connector, client.issuer);
    });
    if (!current || current.clientId !== client.client_id) return client;
    const { client_secret: _old, ...rest } = client;
    return {
      ...rest,
      ...(current.clientSecret !== undefined && { client_secret: current.clientSecret }),
    };
  }

  /**
   * Sets `needs_reauth` while the stored tokens are still `tokens`. Returns `changed` when another
   * write replaced them (a refresh or a connect that must not be marked dead), `gone` when the row
   * was deleted, and `marked` when the row is now (or already was) `needs_reauth`.
   */
  private async markNeedsReauth(tokens: StoredOAuthTokens): Promise<"marked" | "changed" | "gone"> {
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const row = await readRow(this.shared, this.connection);
      if (!row) return "gone";
      if (!isDeepStrictEqual(decryptSecrets(this.shared, row).tokens, tokens)) return "changed";
      if (row.status === "needs_reauth") return "marked";
      const written = await updateRow(
        this.shared,
        this.connection,
        { status: "needs_reauth" },
        row.version,
      );
      if (written === "gone") return "gone";
      if (written !== "mismatch") return "marked";
    }
    throw new PlugboardError("conflict", "The connection kept changing; try again");
  }
}

async function readRow(shared: SharedState, connection: ConnectionRef): Promise<Connection | null> {
  return ServerFault.tag(() => shared.deps.store.connections.get(connection.orgId, connection.id));
}

function decryptSecrets(shared: SharedState, row: Connection): ConnectionSecrets {
  if (!row.secrets) return {};
  try {
    return decryptJson(shared.deps.crypto, row.secrets, aad.connectionSecrets(row.id));
  } catch (error) {
    throw new ServerFault(error);
  }
}

async function updateRow(
  shared: SharedState,
  connection: ConnectionRef,
  patch: Parameters<Store["connections"]["update"]>[2],
  version: number,
): Promise<Connection | "mismatch" | "gone"> {
  try {
    const written = await shared.deps.store.connections.update(
      connection.orgId,
      connection.id,
      patch,
      version,
    );
    return written ?? "mismatch";
  } catch (error) {
    if (isPlugboardError(error, "not_found")) return "gone";
    throw isPlugboardError(error) ? error : new ServerFault(error);
  }
}

function toClientInformation(client: RecordedClient): StoredOAuthClientInformation {
  return {
    client_id: client.client_id,
    ...(client.client_secret !== undefined && { client_secret: client.client_secret }),
    ...(client.token_endpoint_auth_method !== undefined && {
      token_endpoint_auth_method: client.token_endpoint_auth_method,
    }),
    issuer: client.issuer,
  };
}

function expiresAt(tokens: StoredOAuthTokens): Date | null {
  return typeof tokens.expires_in === "number"
    ? new Date(Date.now() + tokens.expires_in * 1000)
    : null;
}

/** The SDK re-saves stored tokens that lack an issuer with the issuer added, before refreshing. */
function isIssuerStamp(saved: StoredOAuthTokens, startedFrom: StoredOAuthTokens): boolean {
  if (startedFrom.issuer !== undefined || saved.issuer === undefined) return false;
  const { issuer: _issuer, ...rest } = saved;
  return isDeepStrictEqual(rest, startedFrom);
}
