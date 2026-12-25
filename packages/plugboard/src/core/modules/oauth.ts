// Owner: #6 (the OAuth connect flow). Implements the routes of the route table whose module is
// "oauth": `POST /connectors/:id/connect` (auth.md §1.1 steps 1–6), `GET /oauth/callback`
// (callback steps 1–7) and `GET /oauth/client.json` (auth.md §1.2).

import {
  AuthorizationServerMismatchError,
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  type FetchLike,
  IssuerMismatchError,
  type OAuthDiscoveryState,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import type { z } from "zod";
import type { Api } from "../api.ts";
import { validateReturnTo } from "../checked-fetch.ts";
import { connectionRef, manageAction } from "../connection-access.ts";
import { aad, encryptJson } from "../encrypted.ts";
import { isPlugboardError, PlugboardError } from "../errors.ts";
import { connectWithHeaders } from "../headers.ts";
import type { Module, ModuleDeps, Route } from "../module.ts";
import { accountLabel } from "../oauth/account-label.ts";
import {
  chooseClient,
  clientMetadataDocument,
  isRegistrationRefused,
  issuersMatch,
  preregisteredClient,
} from "../oauth/client-identity.ts";
import { ConnectModeProvider } from "../oauth/connect-provider.ts";
import {
  clearFlowCookie,
  FLOW_TTL_SECONDS,
  type FlowClient,
  type FlowState,
  newState,
  openFlowCookie,
  sealFlowCookie,
} from "../oauth/flow-cookie.ts";
import { toolRefresh } from "../oauth/limits.ts";
import type * as s from "../schemas.ts";
import { updateToolCache } from "../tool-cache.ts";
import type {
  Connection,
  ConnectionPatch,
  ConnectionScope,
  ConnectionSecrets,
  Connector,
  Context,
  McpClient,
} from "../types.ts";
import {
  connectUpstream,
  isUnauthorized,
  listToolDefs,
  toUpstreamError,
  type UpstreamCredentials,
} from "../upstream.ts";

type ConnectInput = Parameters<Api["connections"]["connect"]>[1];
type ConnectOutput = z.infer<typeof s.connectApiOutput>;
type CallbackQuery = z.infer<typeof s.oauthCallbackQuery>;

/** Attempts at a compare-and-swap write before giving up; each loss means another write won. */
const MAX_CAS_ATTEMPTS = 10;

/** OAuth error codes are ASCII (RFC 6749 §4.1.2.1); anything else is not reflected back. */
const OAUTH_ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

function warn(message: string, error: unknown): void {
  const detail = isPlugboardError(error) ? `${error.code}: ${error.message}` : String(error);
  console.warn(`[plugboard] ${message}: ${detail}`);
}

/** The checked fetch for OAuth discovery, registration and token requests (security.md §1). */
function discoveryFetch(deps: ModuleDeps): FetchLike {
  return (input, init) => deps.fetch(input, { ...init, purpose: "discovery" });
}

/**
 * The discovery fetch, plus a copy of the raw JSON of the authorization-code token response, for
 * fields the SDK strips (the account label, auth.md §1.5).
 */
function capturingTokenFetch(deps: ModuleDeps): {
  fetchFn: FetchLike;
  tokenResponse: () => Record<string, unknown>;
} {
  let raw: Record<string, unknown> = {};
  const base = discoveryFetch(deps);
  const fetchFn: FetchLike = async (input, init) => {
    const response = await base(input, init);
    const body = init?.body;
    const isCodeExchange =
      init?.method?.toUpperCase() === "POST" &&
      body instanceof URLSearchParams &&
      body.get("grant_type") === "authorization_code";
    if (isCodeExchange && response.ok) {
      const json: unknown = await response
        .clone()
        .json()
        .catch(() => null);
      if (json !== null && typeof json === "object" && !Array.isArray(json)) {
        raw = json as Record<string, unknown>;
      }
    }
    return response;
  };
  return { fetchFn, tokenResponse: () => raw };
}

/**
 * A compare-and-swap update that re-reads and retries when another write won. `patch` sees the
 * current row each time. Returns null when the row is gone.
 */
async function casUpdate(
  deps: ModuleDeps,
  orgId: string,
  id: string,
  patch: (row: Connection) => ConnectionPatch,
): Promise<Connection | null> {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const row = await deps.store.connections.get(orgId, id);
    if (!row) return null;
    let written: Connection | null;
    try {
      written = await deps.store.connections.update(orgId, id, patch(row), row.version);
    } catch (error) {
      // Deleted between the read and the write (contracts.md §4: update of a missing row).
      if (isPlugboardError(error, "not_found")) return null;
      throw error;
    }
    if (written) return written;
  }
  throw new PlugboardError("conflict", "The connection kept changing; try again");
}

/** Lists tools through a connected client and refreshes the cache; never fails the caller. */
async function refreshToolCache(
  deps: ModuleDeps,
  connector: Connector,
  client: McpClient,
  signal: AbortSignal,
) {
  try {
    const tools = await listToolDefs(client, signal);
    await updateToolCache(deps.store, connector.orgId, connector.id, tools);
  } catch (error) {
    warn(`could not refresh the tool cache of connector ${connector.id}`, error);
  }
}

async function loadConnector(deps: ModuleDeps, orgId: string, id: string): Promise<Connector> {
  const connector = await deps.store.connectors.get(orgId, id);
  if (!connector) throw new PlugboardError("not_found", "Connector not found");
  return connector;
}

/** Both the connector's `sharing` and `config.connectionModes` must allow the scope. */
function assertScopeAllowed(deps: ModuleDeps, connector: Connector, scope: ConnectionScope): void {
  const bySharing = connector.sharing === "both" || connector.sharing === scope;
  if (!bySharing || !deps.config.connectionModes[scope]) {
    throw new PlugboardError("validation", `This connector does not allow ${scope} connections`, {
      issues: [{ path: ["body", "scope"], message: `${scope} connections are not allowed here` }],
    });
  }
}

// ---------------------------------------------------------------------------
// POST /connectors/:id/connect

async function connect(
  deps: ModuleDeps,
  ctx: Context,
  input: ConnectInput,
): Promise<ConnectOutput> {
  // Step 1: action, scope and returnTo.
  const connector = await loadConnector(deps, ctx.orgId, input.id);
  const scope = input.scope;
  const ownerUserId = scope === "personal" ? ctx.userId : null;
  await deps.authorize(ctx, manageAction(scope), connectionRef(connector.id, scope, ownerUserId));
  assertScopeAllowed(deps, connector, scope);
  const returnTo = input.returnTo === undefined ? null : validateReturnTo(input.returnTo);

  // Step 2: the row exists from now on; an existing row keeps its status and secrets.
  const connection = await deps.store.connections.upsertPending({
    orgId: ctx.orgId,
    connectorId: connector.id,
    ownerUserId,
    status: "pending",
    authType: null,
    secrets: null,
    expiresAt: null,
    accountLabel: null,
    createdBy: ctx.userId,
  });

  // Step 3: detect auth with an unauthenticated connect (catalog.md §2).
  let challenge: Response | undefined;
  let client: McpClient;
  try {
    client = await connectUpstream(
      deps,
      connector,
      {},
      {
        onResponse: (response) => {
          if (response.status === 401) challenge = response;
        },
      },
    );
  } catch (error) {
    if (!isUnauthorized(error)) throw toUpstreamError(error);
    if (connector.headers && connector.headers.length > 0) {
      return connectWithHeaders(deps, connector, connection, input.headerValues);
    }
    return startOAuth(deps, ctx, connector, connection, scope, returnTo, challenge);
  }

  try {
    const written = await casUpdate(deps, ctx.orgId, connection.id, (row) => ({
      status: "active",
      authType: "none",
      secrets: null,
      expiresAt: null,
      credentialsVersion: row.credentialsVersion + 1,
    }));
    if (!written)
      throw new PlugboardError("conflict", "The connection was deleted while connecting");
    await refreshToolCache(deps, connector, client, AbortSignal.timeout(toolRefresh.timeoutMs));
  } finally {
    await client.close().catch(() => {});
  }
  return { status: "connected" };
}

/** Steps 4–6: discovery, client identity, the SDK's `auth()` in connect mode, the flow cookie. */
async function startOAuth(
  deps: ModuleDeps,
  ctx: Context,
  connector: Connector,
  connection: Connection,
  scope: ConnectionScope,
  returnTo: string | null,
  challenge: Response | undefined,
): Promise<ConnectOutput> {
  const fetchFn = discoveryFetch(deps);
  const resourceMetadataUrl = challenge
    ? extractWWWAuthenticateParams(challenge).resourceMetadataUrl
    : undefined;

  let discovery: OAuthDiscoveryState;
  try {
    const info = await discoverOAuthServerInfo(connector.url, {
      ...(resourceMetadataUrl && { resourceMetadataUrl }),
      fetchFn,
    });
    discovery = {
      ...info,
      ...(resourceMetadataUrl && { resourceMetadataUrl: resourceMetadataUrl.href }),
    };
  } catch (error) {
    throw toUpstreamError(error);
  }
  const metadata = discovery.authorizationServerMetadata;
  const issuer = metadata?.issuer ?? discovery.authorizationServerUrl;

  const chosen = chooseClient({
    config: deps.config,
    crypto: deps.crypto,
    connector,
    connection,
    issuer,
    metadata,
  });
  const state = newState();
  const provider = new ConnectModeProvider({
    config: deps.config,
    kind: chosen.kind,
    client: chosen.client,
    ...(chosen.clientMetadataUrl !== undefined && { clientMetadataUrl: chosen.clientMetadataUrl }),
    state,
    discovery,
  });

  let result: Awaited<ReturnType<typeof auth>>;
  try {
    result = await auth(provider, {
      serverUrl: connector.url,
      ...(resourceMetadataUrl && { resourceMetadataUrl }),
      fetchFn,
    });
  } catch (error) {
    if (isRegistrationRefused(error)) {
      // The server's own reason is for the operator: the caller is asked for a client instead.
      // It is the server's text, so nothing in it may start a line or steer a terminal.
      const { message } = (toUpstreamError(error) as PlugboardError<"upstream_error">).details;
      const reason = message.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ");
      warn(`connector ${connector.id} needs a pre-registered OAuth client`, reason);
      throw new PlugboardError(
        "client_registration_required",
        `The authorization server refused to register an OAuth client (HTTP ${error.status})`,
        { issuer },
      );
    }
    throw toUpstreamError(error);
  }
  const url = provider.authorizationUrl;
  if (result !== "REDIRECT" || !url || !provider.client) {
    throw new PlugboardError("upstream_error", "The authorization server did not start a flow", {
      message: `auth() returned ${result}`,
    });
  }

  // Step 5: the browser is only ever sent to https (http only in tests).
  const allowHttp = deps.config.dangerouslyAllowPrivateNetwork && url.protocol === "http:";
  if (url.protocol !== "https:" && !allowHttp) {
    throw new PlugboardError("upstream_error", "The authorization URL is not https", {
      message: `authorization URL scheme ${url.protocol}`,
    });
  }

  // Step 6: the cookie keeps a pre-registered client's id only; its secret is read again later.
  const client: FlowClient =
    provider.client.kind === "preregistered"
      ? {
          kind: "preregistered",
          issuer: provider.client.issuer,
          client_id: provider.client.client_id,
        }
      : provider.client;
  const flow: FlowState = {
    v: 1,
    verifier: provider.codeVerifier(),
    discovery: provider.discoveryUrls(),
    client,
    connectorId: connector.id,
    connectionId: connection.id,
    orgId: ctx.orgId,
    userId: ctx.userId,
    scope,
    returnTo,
    issuer,
    exp: Date.now() + FLOW_TTL_SECONDS * 1000,
  };
  const setCookie = sealFlowCookie(deps.config, deps.crypto, state, flow);
  return { status: "redirect", url: url.href, setCookie };
}

const connectRoute: Route = {
  method: "POST",
  path: "/connectors/:id/connect",
  auth: "context",
  async handle({ ctx, deps, input }) {
    if (!ctx) throw new PlugboardError("unauthorized", "Sign in first");
    const result = await connect(deps, ctx, input as ConnectInput);
    const headers = new Headers({ "content-type": "application/json; charset=utf-8" });
    if (result.status === "connected") {
      return new Response(JSON.stringify({ status: "connected" }), { headers });
    }
    headers.append("set-cookie", result.setCookie);
    return new Response(JSON.stringify({ status: "redirect", url: result.url }), { headers });
  },
};

// ---------------------------------------------------------------------------
// GET /oauth/callback

/** A callback outcome: `plugboard=connected` or `plugboard=error&code=…` (auth.md §1.1). */
class CallbackOutcome {
  constructor(
    readonly code: string,
    readonly connectorId?: string,
  ) {}
}

const fail = (code: string, connectorId?: string) => new CallbackOutcome(code, connectorId);

function redirectTo(
  deps: ModuleDeps,
  returnTo: string | null,
  params: Record<string, string>,
  setCookie: string | undefined,
): Response {
  const target = new URL(returnTo ?? "/", deps.config.baseURL);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  const headers = new Headers({ location: target.href, "cache-control": "no-store" });
  if (setCookie) headers.append("set-cookie", setCookie);
  return new Response(null, { status: 303, headers });
}

/** The client the callback exchanges the code with: the cookie's, with a pre-registered secret. */
function callbackClient(deps: ModuleDeps, flow: FlowState, connector: Connector): FlowClient {
  if (flow.client.kind !== "preregistered") return flow.client;
  const pre = preregisteredClient(deps.config, deps.crypto, connector, flow.client.issuer);
  if (!pre || pre.clientId !== flow.client.client_id) {
    throw fail("upstream_error", connector.id);
  }
  return {
    ...flow.client,
    ...(pre.clientSecret !== undefined && { client_secret: pre.clientSecret }),
  };
}

/** Steps 3–6 after a usable cookie; returns the connector id or throws a `CallbackOutcome`. */
async function completeFlow(
  deps: ModuleDeps,
  req: Request,
  flow: FlowState,
  query: CallbackQuery,
): Promise<string> {
  const connectorId = flow.connectorId;
  // Step 2: the authorization server's own error.
  if (query.error !== undefined && query.code === undefined) {
    throw fail(OAUTH_ERROR_CODE.test(query.error) ? query.error : "upstream_error", connectorId);
  }
  if (query.code === undefined) throw fail("upstream_error", connectorId);

  // Step 3: the tenant is fixed when the flow starts; the action is checked again.
  const ctx = await deps.config.getContext(req);
  if (!ctx || ctx.userId !== flow.userId || ctx.orgId !== flow.orgId) {
    throw fail("context_mismatch", connectorId);
  }
  const ownerUserId = flow.scope === "personal" ? ctx.userId : null;
  try {
    await deps.authorize(
      ctx,
      manageAction(flow.scope),
      connectionRef(connectorId, flow.scope, ownerUserId),
    );
  } catch (error) {
    if (isPlugboardError(error, "forbidden")) throw fail("forbidden", connectorId);
    throw error;
  }
  const connector = await deps.store.connectors.get(flow.orgId, connectorId);
  if (!connector) throw fail("not_found", connectorId);

  // Step 4: the code exchange with exactly the cookie's client, verifier and discovery URLs.
  const client = callbackClient(deps, flow, connector);
  const provider = new ConnectModeProvider({
    config: deps.config,
    kind: client.kind,
    client,
    verifier: flow.verifier,
    discovery: flow.discovery,
  });
  const { fetchFn, tokenResponse } = capturingTokenFetch(deps);
  try {
    await auth(provider, {
      serverUrl: connector.url,
      authorizationCode: query.code,
      ...(query.iss !== undefined && { iss: query.iss }),
      fetchFn,
    });
  } catch (error) {
    if (error instanceof IssuerMismatchError || error instanceof AuthorizationServerMismatchError) {
      throw fail("issuer_mismatch", connectorId);
    }
    warn(`the OAuth code exchange for connector ${connectorId} failed`, toUpstreamError(error));
    throw fail("upstream_error", connectorId);
  }
  const tokens = provider.tokensFromCallback;
  if (!tokens) throw fail("upstream_error", connectorId);
  if (!provider.resolvedIssuer || !issuersMatch(provider.resolvedIssuer, flow.issuer)) {
    throw fail("issuer_mismatch", connectorId);
  }

  // Step 5: one compare-and-swap write; the callback's credentials always replace the stored ones.
  const label = accountLabel(tokenResponse());
  const written = await saveConnection(deps, ctx, flow, connector, { tokens, client, label });

  // Step 6: best effort.
  await refreshToolsWithToken(deps, connector, tokens);
  return written.connectorId;
}

async function saveConnection(
  deps: ModuleDeps,
  ctx: Context,
  flow: FlowState,
  connector: Connector,
  {
    tokens,
    client,
    label,
  }: { tokens: StoredOAuthTokens; client: FlowClient; label: string | null },
): Promise<Connection> {
  const expiresAt =
    typeof tokens.expires_in === "number" ? new Date(Date.now() + tokens.expires_in * 1000) : null;
  const write = (id: string) =>
    casUpdate(deps, flow.orgId, id, (row) => ({
      secrets: encryptJson<ConnectionSecrets>(
        deps.crypto,
        { tokens, client },
        aad.connectionSecrets(id),
      ),
      status: "active",
      authType: "oauth",
      expiresAt,
      accountLabel: label,
      credentialsVersion: row.credentialsVersion + 1,
    }));
  const written = await write(flow.connectionId);
  if (written) return written;
  // The row was disconnected during the flow; the user has just consented, so connect anew.
  const fresh = await deps.store.connections.upsertPending({
    orgId: flow.orgId,
    connectorId: connector.id,
    ownerUserId: flow.scope === "personal" ? ctx.userId : null,
    status: "pending",
    authType: null,
    secrets: null,
    expiresAt: null,
    accountLabel: null,
    createdBy: ctx.userId,
  });
  const again = await write(fresh.id);
  if (!again) throw fail("upstream_error", connector.id);
  return again;
}

async function refreshToolsWithToken(
  deps: ModuleDeps,
  connector: Connector,
  tokens: StoredOAuthTokens,
): Promise<void> {
  const scheme =
    tokens.token_type?.toLowerCase() === "bearer" || !tokens.token_type
      ? "Bearer"
      : tokens.token_type;
  const credentials: UpstreamCredentials = {
    headers: { Authorization: `${scheme} ${tokens.access_token}` },
  };
  const signal = AbortSignal.timeout(toolRefresh.timeoutMs);
  let client: McpClient | undefined;
  try {
    client = await connectUpstream(deps, connector, credentials, { signal });
    await refreshToolCache(deps, connector, client, signal);
  } catch (error) {
    warn(
      `could not list the tools of connector ${connector.id} after connecting`,
      toUpstreamError(error),
    );
  } finally {
    await client?.close().catch(() => {});
  }
}

const callbackRoute: Route = {
  method: "GET",
  path: "/oauth/callback",
  auth: "public",
  async handle({ req, deps, input }) {
    const query = input as CallbackQuery;
    // Step 1: no usable cookie means no flow; nothing else in the query is trusted.
    const flow = openFlowCookie(deps.crypto, req, query.state);
    if (!flow || query.state === undefined) {
      return redirectTo(deps, null, { plugboard: "error", code: "state_mismatch" }, undefined);
    }
    // Step 7 (and every failure): the cookie is single use.
    const clear = clearFlowCookie(deps.config, query.state);
    try {
      const connectorId = await completeFlow(deps, req, flow, query);
      return redirectTo(
        deps,
        flow.returnTo,
        { plugboard: "connected", connector: connectorId },
        clear,
      );
    } catch (error) {
      let outcome: CallbackOutcome;
      if (error instanceof CallbackOutcome) {
        outcome = error;
      } else {
        warn("the OAuth callback failed", error);
        outcome = fail("upstream_error", flow.connectorId);
      }
      return redirectTo(
        deps,
        flow.returnTo,
        {
          plugboard: "error",
          code: outcome.code,
          ...(outcome.connectorId !== undefined && { connector: outcome.connectorId }),
        },
        clear,
      );
    }
  },
};

// ---------------------------------------------------------------------------
// GET /oauth/client.json

const clientDocumentRoute: Route = {
  method: "GET",
  path: "/oauth/client.json",
  auth: "public",
  async handle({ deps }) {
    return new Response(JSON.stringify(clientMetadataDocument(deps.config)), {
      headers: {
        "content-type": "application/json",
        "cache-control": "public, max-age=3600",
      },
    });
  },
};

export const oauthModule: Module = {
  routes: [connectRoute, callbackRoute, clientDocumentRoute],
  api: (deps) => ({
    connections: {
      connect: (ctx, input) => connect(deps, ctx, input),
    },
  }),
};
