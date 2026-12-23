// A fixture OAuth 2.1 authorization server (testing.md §2, auth.md §1): RFC 8414 metadata,
// PKCE (S256 only), an authorization endpoint that approves at once unless a hook denies,
// RFC 9207 `iss` in the redirect, pre-registered clients, CIMD and DCR, and single-use rotating
// refresh tokens. State lives in memory and dies with the server.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type AuthInfo, OAuthError, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { json, listen } from "./http.ts";

export interface PreregisteredClient {
  clientId: string;
  /** Omit for a public client. */
  clientSecret?: string;
  /** When omitted, any http or https redirect URI is accepted. */
  redirectUris?: string[];
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  scope: string | undefined;
  resource: string | undefined;
  state: string | undefined;
}

/** `true` approves; an error object redirects back with that OAuth error (e.g. `access_denied`). */
export type AuthorizeDecision = true | { error: string; errorDescription?: string };

export type AuthorizeHook = (
  request: AuthorizeRequest,
) => AuthorizeDecision | Promise<AuthorizeDecision>;

export interface AuthServerOptions {
  /** Advertise and accept client ID metadata documents. Default true. */
  cimd?: boolean;
  /** Advertise a registration endpoint (RFC 7591). Default true. */
  dcr?: boolean;
  preregistered?: PreregisteredClient[];
  /** Issue a new refresh token on every refresh and refuse the old one. Default true. */
  rotateRefreshTokens?: boolean;
  /** Access token lifetime in seconds. Default 3600. */
  accessTokenTtl?: number;
  /**
   * Fetches a CIMD document by its client ID URL. Default: `fetch`. Tests set it so a client can
   * use an https client ID without TLS.
   */
  fetchClientDocument?: (url: string) => Promise<unknown>;
  /** Adds a field of this many bytes to the authorization server metadata. */
  padMetadataBytes?: number;
  /** Decides each authorization request. Default: approve. Can be replaced later on the handle. */
  onAuthorize?: AuthorizeHook;
  /** Extra fields merged into every token response, e.g. `{ workspace_name: "Acme" }`. */
  extraTokenFields?: Record<string, unknown>;
}

export interface RegisteredClient {
  clientId: string;
  clientSecret: string | undefined;
  redirectUris: string[];
  kind: "preregistered" | "dcr" | "cimd";
}

export interface TokenRequestRecord {
  grantType: string;
  clientId: string | undefined;
  /** The OAuth error code, or undefined when tokens were issued. */
  error: string | undefined;
}

export interface AuthServer {
  /** Origin of the server; also the issuer. */
  url: string;
  issuer: string;
  /** The RFC 8414 document served at `/.well-known/oauth-authorization-server`. */
  metadata: Record<string, unknown>;
  /** Checks access tokens for a resource server (used by `startMcpServer`). */
  verifier: OAuthTokenVerifier;
  onAuthorize: AuthorizeHook;
  /** Clients registered through DCR or seen through CIMD, plus the pre-registered ones. */
  clients: Map<string, RegisteredClient>;
  tokenRequests: TokenRequestRecord[];
  /** Makes every issued access token expired, so the next call gets 401 and must refresh. */
  expireAccessTokens(): void;
  /** Revokes every access and refresh token, so only a new authorization helps. */
  revokeTokens(): void;
  close(): Promise<void>;
}

interface CodeGrant {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string | undefined;
  resource: string | undefined;
  expiresAt: number;
}

interface AccessGrant {
  clientId: string;
  scope: string | undefined;
  resource: string | undefined;
  expiresAt: number;
}

interface RefreshGrant {
  clientId: string;
  scope: string | undefined;
  resource: string | undefined;
  used: boolean;
}

class OAuthFailure extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

const randomToken = (prefix: string) => `${prefix}_${randomBytes(24).toString("base64url")}`;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isCimdClientId(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.pathname !== "/";
  } catch {
    return false;
  }
}

async function defaultFetchClientDocument(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: "application/json" }, redirect: "error" });
  if (!response.ok) throw new Error(`client document answered ${response.status}`);
  return response.json();
}

export async function startAuthServer(options: AuthServerOptions = {}): Promise<AuthServer> {
  const cimd = options.cimd ?? true;
  const dcr = options.dcr ?? true;
  const rotate = options.rotateRefreshTokens ?? true;
  const ttl = options.accessTokenTtl ?? 3600;
  const fetchClientDocument = options.fetchClientDocument ?? defaultFetchClientDocument;

  const clients = new Map<string, RegisteredClient>();
  for (const c of options.preregistered ?? []) {
    clients.set(c.clientId, {
      clientId: c.clientId,
      clientSecret: c.clientSecret,
      redirectUris: c.redirectUris ?? [],
      kind: "preregistered",
    });
  }
  const codes = new Map<string, CodeGrant>();
  const accessTokens = new Map<string, AccessGrant>();
  const refreshTokens = new Map<string, RefreshGrant>();
  const tokenRequests: TokenRequestRecord[] = [];

  /** Finds the client for an authorization request, fetching a CIMD document when needed. */
  async function resolveClient(clientId: string): Promise<RegisteredClient> {
    const known = clients.get(clientId);
    if (known && known.kind !== "cimd") return known;
    if (cimd && isCimdClientId(clientId)) {
      let doc: unknown;
      try {
        doc = await fetchClientDocument(clientId);
      } catch (error) {
        throw new OAuthFailure(
          "invalid_client",
          `Could not fetch the client document: ${String(error)}`,
        );
      }
      const client = validateClientDocument(clientId, doc);
      clients.set(clientId, client);
      return client;
    }
    throw new OAuthFailure("invalid_client", "Unknown client");
  }

  function checkRedirectUri(client: RegisteredClient, redirectUri: string): void {
    const ok =
      client.kind === "preregistered" && client.redirectUris.length === 0
        ? isHttpUrl(redirectUri)
        : client.redirectUris.includes(redirectUri);
    if (!ok) throw new OAuthFailure("invalid_request", "redirect_uri is not registered");
  }

  /** Client authentication at the token endpoint (RFC 6749 §2.3). */
  function authenticateClient(request: Request, body: URLSearchParams): RegisteredClient {
    let clientId = body.get("client_id") ?? undefined;
    let secret = body.get("client_secret") ?? undefined;
    const header = request.headers.get("authorization");
    if (header?.toLowerCase().startsWith("basic ")) {
      const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
      const colon = decoded.indexOf(":");
      clientId = decodeURIComponent(decoded.slice(0, colon));
      secret = decodeURIComponent(decoded.slice(colon + 1));
    }
    if (!clientId) throw new OAuthFailure("invalid_client", "Missing client_id", 401);
    const client = clients.get(clientId);
    if (!client) throw new OAuthFailure("invalid_client", "Unknown client", 401);
    if (client.clientSecret !== undefined && !(secret && safeEqual(secret, client.clientSecret))) {
      throw new OAuthFailure("invalid_client", "Client authentication failed", 401);
    }
    return client;
  }

  function issueTokens(
    clientId: string,
    scope: string | undefined,
    resource: string | undefined,
    refreshToken?: string,
  ) {
    const accessToken = randomToken("at");
    accessTokens.set(accessToken, { clientId, scope, resource, expiresAt: nowSeconds() + ttl });
    let refresh = refreshToken;
    if (!refresh) {
      refresh = randomToken("rt");
      refreshTokens.set(refresh, { clientId, scope, resource, used: false });
    }
    return json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ttl,
      refresh_token: refresh,
      ...(scope ? { scope } : {}),
      ...options.extraTokenFields,
    });
  }

  let metadata: Record<string, unknown> = {};

  async function handleAuthorize(url: URL, handle: AuthServer): Promise<Response> {
    const q = url.searchParams;
    const clientId = q.get("client_id");
    const redirectUri = q.get("redirect_uri");
    if (!clientId || !redirectUri) {
      return json(
        { error: "invalid_request", error_description: "client_id and redirect_uri are required" },
        400,
      );
    }
    // Errors about the client or redirect URI must not redirect (RFC 6749 §4.1.2.1).
    try {
      checkRedirectUri(await resolveClient(clientId), redirectUri);
    } catch (error) {
      if (error instanceof OAuthFailure) {
        return json({ error: error.error, error_description: error.description }, 400);
      }
      throw error;
    }
    const state = q.get("state") ?? undefined;
    const back = (params: Record<string, string>) => {
      const target = new URL(redirectUri);
      for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
      if (state !== undefined) target.searchParams.set("state", state);
      target.searchParams.set("iss", issuer);
      return new Response(null, { status: 302, headers: { location: target.href } });
    };
    if (q.get("response_type") !== "code") {
      return back({
        error: "unsupported_response_type",
        error_description: "Only code is supported",
      });
    }
    const codeChallenge = q.get("code_challenge");
    if (!codeChallenge || q.get("code_challenge_method") !== "S256") {
      return back({ error: "invalid_request", error_description: "PKCE with S256 is required" });
    }
    const scope = q.get("scope") ?? undefined;
    const resource = q.get("resource") ?? undefined;
    const decision = await handle.onAuthorize({ clientId, redirectUri, scope, resource, state });
    if (decision !== true) {
      return back({
        error: decision.error,
        ...(decision.errorDescription ? { error_description: decision.errorDescription } : {}),
      });
    }
    const code = randomToken("code");
    codes.set(code, {
      clientId,
      redirectUri,
      codeChallenge,
      scope,
      resource,
      expiresAt: Date.now() + 60_000,
    });
    return back({ code });
  }

  async function handleToken(request: Request): Promise<Response> {
    const body = new URLSearchParams(await request.text());
    const grantType = body.get("grant_type") ?? "";
    const record: TokenRequestRecord = { grantType, clientId: undefined, error: undefined };
    tokenRequests.push(record);
    try {
      const client = authenticateClient(request, body);
      record.clientId = client.clientId;
      if (grantType === "authorization_code") {
        const code = body.get("code") ?? "";
        const grant = codes.get(code);
        codes.delete(code); // single use, whatever the outcome
        if (!grant || grant.expiresAt < Date.now() || grant.clientId !== client.clientId) {
          throw new OAuthFailure("invalid_grant", "Unknown, used or expired code");
        }
        if (body.get("redirect_uri") !== grant.redirectUri) {
          throw new OAuthFailure("invalid_grant", "redirect_uri does not match");
        }
        if (s256(body.get("code_verifier") ?? "") !== grant.codeChallenge) {
          throw new OAuthFailure("invalid_grant", "PKCE verification failed");
        }
        const resource = body.get("resource") ?? grant.resource;
        if (grant.resource !== undefined && resource !== grant.resource) {
          throw new OAuthFailure(
            "invalid_target",
            "resource does not match the authorization request",
          );
        }
        return issueTokens(client.clientId, grant.scope, resource ?? undefined);
      }
      if (grantType === "refresh_token") {
        const token = body.get("refresh_token") ?? "";
        const grant = refreshTokens.get(token);
        if (!grant || grant.used || grant.clientId !== client.clientId) {
          throw new OAuthFailure("invalid_grant", "Unknown, revoked or already used refresh token");
        }
        const resource = body.get("resource");
        if (resource && grant.resource !== undefined && resource !== grant.resource) {
          throw new OAuthFailure("invalid_target", "resource does not match the original grant");
        }
        if (rotate) grant.used = true;
        return issueTokens(
          client.clientId,
          grant.scope,
          grant.resource,
          rotate ? undefined : token,
        );
      }
      throw new OAuthFailure("unsupported_grant_type", `Unsupported grant_type ${grantType}`);
    } catch (error) {
      if (!(error instanceof OAuthFailure)) throw error;
      record.error = error.error;
      return json({ error: error.error, error_description: error.description }, error.status);
    }
  }

  async function handleRegister(request: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return json(
        { error: "invalid_client_metadata", error_description: "Body must be JSON" },
        400,
      );
    }
    const redirectUris = body.redirect_uris;
    if (
      !Array.isArray(redirectUris) ||
      redirectUris.length === 0 ||
      !redirectUris.every((u) => typeof u === "string" && isHttpUrl(u))
    ) {
      return json(
        { error: "invalid_redirect_uri", error_description: "redirect_uris must be http(s) URLs" },
        400,
      );
    }
    const method =
      typeof body.token_endpoint_auth_method === "string"
        ? body.token_endpoint_auth_method
        : "client_secret_basic";
    const clientId = randomToken("dcr");
    const clientSecret = method === "none" ? undefined : randomToken("secret");
    clients.set(clientId, {
      clientId,
      clientSecret,
      redirectUris: redirectUris as string[],
      kind: "dcr",
    });
    return json(
      {
        ...body,
        client_id: clientId,
        client_id_issued_at: nowSeconds(),
        token_endpoint_auth_method: method,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      },
      201,
    );
  }

  let issuer = "";
  let handle: AuthServer | undefined;
  const listening = await listen(async (request) => {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    if (route === "GET /.well-known/oauth-authorization-server") return json(metadata);
    if (route === "GET /authorize" && handle) return handleAuthorize(url, handle);
    if (route === "POST /token") return handleToken(request);
    if (route === "POST /register" && dcr) return handleRegister(request);
    return json({ error: "not_found" }, 404);
  });
  issuer = listening.url;

  metadata = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    ...(dcr ? { registration_endpoint: `${issuer}/register` } : {}),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: cimd,
    ...(options.padMetadataBytes ? { x_padding: "x".repeat(options.padMetadataBytes) } : {}),
  };

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const grant = accessTokens.get(token);
      if (!grant || grant.expiresAt <= nowSeconds()) {
        throw new OAuthError("invalid_token", "Unknown, revoked or expired access token");
      }
      return {
        token,
        clientId: grant.clientId,
        scopes: grant.scope ? grant.scope.split(" ") : [],
        expiresAt: grant.expiresAt,
        ...(grant.resource ? { resource: new URL(grant.resource) } : {}),
      };
    },
  };

  handle = {
    url: issuer,
    issuer,
    metadata,
    verifier,
    onAuthorize: options.onAuthorize ?? (() => true),
    clients,
    tokenRequests,
    expireAccessTokens() {
      for (const grant of accessTokens.values()) grant.expiresAt = 0;
    },
    revokeTokens() {
      accessTokens.clear();
      refreshTokens.clear();
    },
    close: () => listening.close(),
  };
  return handle;
}

/** Validates a client ID metadata document (draft-ietf-oauth-client-id-metadata-document). */
function validateClientDocument(clientId: string, doc: unknown): RegisteredClient {
  const fail = (why: string): never => {
    throw new OAuthFailure("invalid_client", `Invalid client document: ${why}`);
  };
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) fail("not a JSON object");
  const d = doc as Record<string, unknown>;
  if (d.client_id !== clientId) fail("client_id differs from the document URL");
  const redirectUris = d.redirect_uris;
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    !redirectUris.every((u) => typeof u === "string")
  ) {
    fail("redirect_uris must be a non-empty array of strings");
  }
  if ("client_secret" in d || "client_secret_expires_at" in d)
    fail("must not contain a client secret");
  const method = d.token_endpoint_auth_method;
  if (method !== undefined && method !== "none" && method !== "private_key_jwt") {
    fail("token_endpoint_auth_method must not use a shared secret");
  }
  return {
    clientId,
    clientSecret: undefined,
    redirectUris: redirectUris as string[],
    kind: "cimd",
  };
}

/**
 * Plays the browser for one authorization request: opens the URL and returns the redirect target,
 * which carries `code` (or `error`), `state` and `iss`.
 */
export async function followAuthorization(authorizationUrl: string | URL): Promise<URL> {
  const response = await fetch(authorizationUrl, { redirect: "manual" });
  const location = response.headers.get("location");
  if (response.status !== 302 || !location) {
    throw new Error(`authorization answered ${response.status}: ${await response.text()}`);
  }
  return new URL(location);
}
