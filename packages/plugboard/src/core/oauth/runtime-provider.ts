// Owner: the runtime OAuth issue (#7). The `OAuthClientProvider` in runtime mode (auth.md §1.4):
// `caps.runtime` and the gateway hand it to the MCP SDK transport, which refreshes through it.
// It reads tokens from the store on every request, saves refreshed tokens with compare-and-swap,
// never deletes credentials, and turns every dead end into `auth_required` (auth.md §3.3).

import { isDeepStrictEqual } from "node:util";
import type {
  OAuthClientInformationContext,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import type { ResolvedConfig } from "../config.ts";
import { aad, decryptJson, encryptJson } from "../encrypted.ts";
import { isPlugboardError, PlugboardError } from "../errors.ts";
import type { Store } from "../store.ts";
import type { Cipher, Connection, ConnectionSecrets, Connector } from "../types.ts";
import { callbackUrl, clientDocumentUrl, clientMetadata, issuersMatch } from "./client-identity.ts";

/**
 * Longest an in-process refresh can hold other requests for its connection. A token request has
 * at most 15 seconds (the checked fetch's `discovery` purpose, security.md §1), so this only ends
 * a wait whose refresh failed in a way the provider never hears about (an OAuth error the SDK
 * rethrows). A mutable object so tests can shorten it.
 */
export const refreshGate = { maxHoldMs: 20_000 };

/** Connections whose discovery state one process keeps; the oldest is dropped beyond this. */
const MAX_DISCOVERY_ENTRIES = 1000;

/** Attempts at a compare-and-swap write before giving up; each loss means another write won. */
const MAX_CAS_ATTEMPTS = 10;

type RecordedClient = NonNullable<ConnectionSecrets["client"]>;

interface Hold {
  done: Promise<void>;
  release(): void;
}

/**
 * One refresh per connection per process (auth.md §3.3): a holder runs a refresh, everyone else
 * waits for it to finish and then reads the stored result. A hold ends when the holder releases
 * it or after `refreshGate.maxHoldMs`, whichever comes first.
 */
class RefreshGate {
  private readonly holds = new Map<string, Hold>();

  /** Waits for the running refresh of this connection, if any. */
  async wait(connectionId: string): Promise<void> {
    await this.holds.get(connectionId)?.done;
  }

  /** Waits until no refresh runs, then holds the connection; returns the release function. */
  async acquire(connectionId: string): Promise<() => void> {
    for (;;) {
      const current = this.holds.get(connectionId);
      if (!current) break;
      await current.done;
    }
    let resolve!: () => void;
    const done = new Promise<void>((r) => {
      resolve = r;
    });
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      if (this.holds.get(connectionId) === hold) this.holds.delete(connectionId);
      resolve();
    };
    const timer = setTimeout(release, refreshGate.maxHoldMs);
    timer.unref?.();
    const hold: Hold = { done, release };
    this.holds.set(connectionId, hold);
    return release;
  }
}

/** The per-process state of the runtime providers: discovery cache and refresh gate. */
export interface RuntimeOAuth {
  /**
   * A runtime-mode provider for one OAuth connection. Cheap: build one per transport. The
   * connector and connection identify the row; the provider reads its credentials from the store
   * on each use, so it never holds stale tokens.
   */
  provider(
    connector: Pick<Connector, "id" | "slug">,
    connection: Pick<Connection, "id" | "orgId" | "ownerUserId">,
  ): RuntimeModeProvider;
}

export interface RuntimeOAuthDeps {
  config: ResolvedConfig;
  store: Store;
  crypto: Cipher;
}

/**
 * Creates the per-process runtime OAuth state. `createRuntime` (runtime.md §1) makes one per
 * `plugboard()` instance, so the discovery cache and the refresh gate are per process.
 */
export function createRuntimeOAuth(deps: RuntimeOAuthDeps): RuntimeOAuth {
  const shared: SharedState = {
    deps,
    gate: new RefreshGate(),
    discovery: new Map(),
  };
  return {
    provider: (connector, connection) => new RuntimeModeProvider(shared, connector, connection),
  };
}

interface SharedState {
  deps: RuntimeOAuthDeps;
  gate: RefreshGate;
  /** Discovery state per connection id, cached for this process (auth.md §1.4). */
  discovery: Map<string, OAuthDiscoveryState>;
}

/** What one `auth()` run read under the gate: the row and the tokens it refreshes from. */
interface Run {
  release: () => void;
  version: number;
  secrets: ConnectionSecrets;
  /** The stored tokens this run started from: the comparison of auth.md §3.3 uses them. */
  startedFrom: StoredOAuthTokens | undefined;
}

/**
 * Runtime mode of auth.md §1.4. The SDK's `auth()` calls `clientInformation(ctx)` once per run
 * before anything that uses credentials, so that is where a run takes the connection's refresh
 * gate and reads the row. Every way a run ends that the provider hears about (`saveTokens`,
 * `invalidateCredentials`, `redirectToAuthorization`) releases it.
 */
export class RuntimeModeProvider implements OAuthClientProvider {
  private run: Run | undefined;
  private readonly shared: SharedState;
  private readonly connector: Pick<Connector, "id" | "slug">;
  private readonly connection: Pick<Connection, "id" | "orgId" | "ownerUserId">;
  private readonly redirect: string;
  private readonly metadata: OAuthClientMetadata;
  /** Set once the recorded client is known to be CIMD (auth.md §1.4). */
  clientMetadataUrl: string | undefined;

  constructor(
    shared: SharedState,
    connector: Pick<Connector, "id" | "slug">,
    connection: Pick<Connection, "id" | "orgId" | "ownerUserId">,
  ) {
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
   * The recorded `secrets.client`, issuer-stamped (auth.md §1.2): never the selection order, so
   * a pre-registered client added later does not change the client a refresh token is bound to.
   */
  async clientInformation(
    ctx?: OAuthClientInformationContext,
  ): Promise<StoredOAuthClientInformation> {
    const release = await this.shared.gate.acquire(this.connection.id);
    // Holding the gate means no other run of this provider is active: a run left here ended in
    // a way the provider never heard about, and its hold has expired.
    this.endRun();
    try {
      const row = await this.readRow();
      if (!row) throw this.authRequired("not_connected");
      // Another run found the grant dead while this one waited: asking again cannot help.
      if (row.status === "needs_reauth") throw this.authRequired("needs_reauth");
      const secrets = this.decrypt(row);
      const client = secrets.client;
      if (!client) {
        await this.markNeedsReauth(secrets.tokens);
        throw this.authRequired("needs_reauth");
      }
      if (ctx && !issuersMatch(client.issuer, ctx.issuer)) {
        // The resource now names another authorization server: only a new connect helps.
        this.shared.discovery.delete(this.connection.id);
        await this.markNeedsReauth(secrets.tokens);
        throw this.authRequired("needs_reauth");
      }
      this.clientMetadataUrl =
        client.kind === "cimd" ? clientDocumentUrl(this.shared.deps.config) : undefined;
      this.run = { release, version: row.version, secrets, startedFrom: secrets.tokens };
      return toClientInformation(client);
    } catch (error) {
      release();
      throw error;
    }
  }

  /**
   * With `ctx` (inside `auth()`): the tokens this run read under the gate. Without `ctx` (the
   * transport's per-request read): waits for a refresh running in this process, then reads the
   * latest tokens from the store.
   */
  async tokens(ctx?: OAuthClientInformationContext): Promise<StoredOAuthTokens | undefined> {
    if (ctx && this.run) return this.run.startedFrom;
    await this.shared.gate.wait(this.connection.id);
    const row = await this.readRow();
    if (!row?.secrets) return undefined;
    return this.decrypt(row).tokens;
  }

  /**
   * Compare-and-swap on the version this run read (auth.md §3.3). On a mismatch, re-read: when
   * the stored tokens are still the ones this run started from, nothing else refreshed and the
   * write is retried; otherwise another process refreshed first and its tokens are kept. A
   * successful refresh proves the grant is alive, so the connection is active again.
   */
  async saveTokens(tokens: StoredOAuthTokens): Promise<void> {
    const run = this.run;
    if (!run) throw new Error("saveTokens outside an auth() run");
    if (isIssuerStamp(tokens, run.startedFrom)) return; // the SDK stamping legacy tokens
    try {
      let version = run.version;
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        if (attempt > 0) {
          const row = await this.readRow();
          if (!row) return; // disconnected during the refresh
          const stored = this.decrypt(row);
          if (!isDeepStrictEqual(stored.tokens, run.startedFrom)) return; // another refresh won
          run.secrets = stored;
          version = row.version;
        }
        const written = await this.update(
          {
            secrets: encryptJson<ConnectionSecrets>(
              this.shared.deps.crypto,
              { ...run.secrets, tokens },
              aad.connectionSecrets(this.connection.id),
            ),
            status: "active",
            expiresAt: expiresAt(tokens),
          },
          version,
        );
        if (written !== "mismatch") return;
      }
      throw new PlugboardError("conflict", "The connection kept changing; try again");
    } finally {
      this.endRun();
    }
  }

  /** Runtime never starts a browser flow: the user connects again (auth.md §1.4). */
  async redirectToAuthorization(): Promise<never> {
    const run = this.run;
    try {
      // Without a refresh token nothing but a new connect can help, so the connection says so.
      // With one, the refresh failed for another reason (a network or server error, or a
      // step-up for more scope), which says nothing about the stored grant.
      if (run && !run.startedFrom?.refresh_token) await this.markNeedsReauth(run.startedFrom);
    } finally {
      this.endRun();
    }
    throw this.authRequired("needs_reauth");
  }

  /**
   * Never deletes (auth.md §3.3). For `tokens`, `all` and `client` it compares tokens, not
   * versions: when the stored tokens differ from the ones this run started from, another process
   * refreshed or the user connected again, so it returns and the SDK retries with the stored
   * tokens. Otherwise the grant is dead: the connection is set to `needs_reauth` and this throws
   * `auth_required`, because after a return the SDK would refresh again with the dead token and
   * surface a raw `OAuthError`.
   */
  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery",
  ): Promise<void> {
    if (scope === "discovery") {
      this.shared.discovery.delete(this.connection.id);
      return;
    }
    if (scope === "verifier") return;
    const run = this.run;
    let keepRun = false;
    try {
      const row = await this.readRow();
      if (!row) throw this.authRequired("not_connected");
      const stored = this.decrypt(row).tokens;
      if (run && !isDeepStrictEqual(stored, run.startedFrom)) {
        // After `client` the SDK invalidates `tokens` too, in the same run; that call ends it.
        keepRun = scope === "client";
        return;
      }
      await this.markNeedsReauth(run ? run.startedFrom : stored);
      throw this.authRequired("needs_reauth");
    } finally {
      if (!keepRun) this.endRun();
    }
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

  // -------------------------------------------------------------------------

  private endRun(): void {
    const run = this.run;
    this.run = undefined;
    run?.release();
  }

  private async readRow(): Promise<Connection | null> {
    return this.shared.deps.store.connections.get(this.connection.orgId, this.connection.id);
  }

  private decrypt(row: Connection): ConnectionSecrets {
    if (!row.secrets) return {};
    return decryptJson(this.shared.deps.crypto, row.secrets, aad.connectionSecrets(row.id));
  }

  private async update(
    patch: Parameters<Store["connections"]["update"]>[2],
    version: number,
  ): Promise<Connection | "mismatch" | "gone"> {
    try {
      const written = await this.shared.deps.store.connections.update(
        this.connection.orgId,
        this.connection.id,
        patch,
        version,
      );
      return written ?? "mismatch";
    } catch (error) {
      if (isPlugboardError(error, "not_found")) return "gone";
      throw error;
    }
  }

  /**
   * Sets `needs_reauth` while the stored tokens are still `tokens`, so a refresh or a connect that
   * another process saved in the meantime is never marked dead.
   */
  private async markNeedsReauth(tokens: StoredOAuthTokens | undefined): Promise<void> {
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const row = await this.readRow();
      if (!row) return;
      if (!isDeepStrictEqual(this.decrypt(row).tokens, tokens)) return;
      if (row.status === "needs_reauth") return;
      const written = await this.update({ status: "needs_reauth" }, row.version);
      if (written !== "mismatch") return;
    }
  }

  private authRequired(reason: "not_connected" | "needs_reauth"): PlugboardError<"auth_required"> {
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
function isIssuerStamp(saved: StoredOAuthTokens, startedFrom: StoredOAuthTokens | undefined) {
  if (!startedFrom || startedFrom.issuer !== undefined || saved.issuer === undefined) return false;
  const { issuer: _issuer, ...rest } = saved;
  return isDeepStrictEqual(rest, startedFrom);
}
