// Owner: the OAuth connect issue (#6). The `OAuthClientProvider` in connect mode (auth.md §1.4):
// it runs inside the connect route and the callback, records the authorization URL instead of
// redirecting, and keeps everything the flow needs in memory for the flow cookie.

import type {
  OAuthClientInformationContext,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import type { ResolvedConfig } from "../config.ts";
import { callbackUrl, clientMetadata } from "./client-identity.ts";
import type { FlowClient } from "./flow-cookie.ts";

/**
 * Thrown by `invalidateCredentials` in connect mode: the SDK's `auth()` would otherwise retry the
 * code exchange with the same authorization code after `invalid_grant` or `invalid_client`.
 */
export class ConnectFlowFailed extends Error {
  override readonly name = "ConnectFlowFailed";
}

export interface ConnectProviderInit {
  config: ResolvedConfig;
  kind: FlowClient["kind"];
  /** The chosen client; null until the SDK saves one (CIMD, new DCR registration). */
  client: FlowClient | null;
  clientMetadataUrl?: string;
  /** The flow's `state`; absent at the callback, which never builds an authorization URL. */
  state?: string;
  /** The PKCE verifier from the cookie, at the callback. */
  verifier?: string;
  /** The full discovery state at connect, or only its two URLs at the callback (auth.md §1.3). */
  discovery: OAuthDiscoveryState;
}

export class ConnectModeProvider implements OAuthClientProvider {
  readonly clientMetadataUrl: string | undefined;
  /** The chosen client, issuer-stamped once known; what the cookie and `secrets.client` record. */
  client: FlowClient | null;
  authorizationUrl: URL | undefined;
  /** Tokens from the code exchange at the callback, and the issuer the SDK resolved for them. */
  tokensFromCallback: StoredOAuthTokens | undefined;
  resolvedIssuer: string | undefined;
  private verifier: string | undefined;
  private discovery: OAuthDiscoveryState;
  private readonly kind: FlowClient["kind"];
  private readonly flowState: string | undefined;
  private readonly redirect: string;
  private readonly metadata: OAuthClientMetadata;

  constructor(init: ConnectProviderInit) {
    this.kind = init.kind;
    this.client = init.client;
    this.clientMetadataUrl = init.clientMetadataUrl;
    this.flowState = init.state;
    this.verifier = init.verifier;
    this.discovery = init.discovery;
    this.redirect = callbackUrl(init.config);
    this.metadata = clientMetadata(init.config);
  }

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return this.metadata;
  }

  state(): string {
    if (this.flowState === undefined) throw new Error("No OAuth state outside the connect route");
    return this.flowState;
  }

  clientInformation(): StoredOAuthClientInformation | undefined {
    if (!this.client) return undefined;
    return {
      client_id: this.client.client_id,
      ...(this.client.client_secret !== undefined && { client_secret: this.client.client_secret }),
      ...(this.client.token_endpoint_auth_method !== undefined && {
        token_endpoint_auth_method: this.client.token_endpoint_auth_method,
      }),
      issuer: this.client.issuer,
    };
  }

  saveClientInformation(
    info: StoredOAuthClientInformation,
    ctx?: OAuthClientInformationContext,
  ): void {
    const issuer = info.issuer ?? ctx?.issuer ?? this.client?.issuer;
    if (issuer === undefined) throw new Error("The SDK saved a client without an issuer");
    this.client = {
      kind: this.kind,
      issuer,
      client_id: info.client_id,
      ...(info.client_secret !== undefined && { client_secret: info.client_secret }),
      ...(this.kind === "dcr" &&
        "token_endpoint_auth_method" in info &&
        info.token_endpoint_auth_method !== undefined && {
          token_endpoint_auth_method: info.token_endpoint_auth_method,
        }),
    };
  }

  tokens(): undefined {
    return undefined;
  }

  saveTokens(tokens: StoredOAuthTokens, ctx?: OAuthClientInformationContext): void {
    this.tokensFromCallback = tokens;
    this.resolvedIssuer = ctx?.issuer ?? tokens.issuer;
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    this.authorizationUrl = authorizationUrl;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    if (this.verifier === undefined) throw new Error("No PKCE verifier for this flow");
    return this.verifier;
  }

  /**
   * A connect flow has nothing to invalidate and must not retry: an authorization code is single
   * use, and posting it again can look like an attack to the authorization server.
   */
  invalidateCredentials(scope: string): never {
    throw new ConnectFlowFailed(`The OAuth flow failed (the SDK asked to invalidate ${scope})`);
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
  }

  discoveryState(): OAuthDiscoveryState {
    return this.discovery;
  }

  /** What the cookie keeps of the discovery state: only the two URLs (auth.md §1.3). */
  discoveryUrls(): { authorizationServerUrl: string; resourceMetadataUrl?: string } {
    return {
      authorizationServerUrl: this.discovery.authorizationServerUrl,
      ...(this.discovery.resourceMetadataUrl !== undefined && {
        resourceMetadataUrl: this.discovery.resourceMetadataUrl,
      }),
    };
  }
}
