# Authentication: OAuth, API keys and credentials

How a connection gets and keeps its credentials. Read [contracts.md](contracts.md) §1 for the types and [security.md](security.md) for the checked fetch.

## 1. OAuth

The MCP TypeScript SDK v2 (`@modelcontextprotocol/client` 2.6.0) does the protocol: protected-resource and authorization-server discovery, PKCE, the `resource` parameter, code exchange, issuer checks (`validateAuthorizationResponseIssuer`, RFC 9207), refresh, and refresh on 401. Plugboard implements the SDK's `OAuthClientProvider` over its store and does not reimplement any of these steps.

### 1.1 Connect flow

`POST /connectors/:id/connect` with `{ scope: "shared" | "personal", returnTo?: string, headerValues?: Record<string, string> }`:

1. Check the action (`connection.shared.manage` or `connection.personal.manage`) and that the connector's `sharing` and `config.connectionModes` allow the scope. Validate `returnTo` ([security.md](security.md) §3).
2. `store.connections.upsertPending`: create the row with `status: pending` if none exists. An existing row keeps its status and secrets until the new flow succeeds, so re-connecting never breaks a working connection.
3. Detect auth ([catalog.md](catalog.md) §2). For `none`: set `status: active`, `auth_type: none`, increment `credentials_version`; respond `{ status: "connected" }`. For headers: §2.
4. For OAuth: run discovery with the SDK's helpers to learn the authorization server's `issuer` and capabilities, choose the client identity (§1.2), then call the SDK's `auth()` with a provider in **connect mode** (§1.4). The provider records the authorization URL instead of redirecting.
5. Check that the authorization URL is https (http only with `dangerouslyAllowPrivateNetwork`), so the browser is never sent to another scheme.
6. Set the flow cookie (§1.3) and respond `{ status: "redirect", url }`. The client navigates the browser to `url`. `caps.api.connections.connect` also returns the cookie as `setCookie` (the `Set-Cookie` header value), so host server code that starts a flow itself can send it; the HTTP route sends it as a header and never in the JSON body.

`GET /oauth/callback` (public route; the browser arrives from the authorization server). Every outcome is a 303 redirect to the cookie's `returnTo` (or `/` when there is no usable cookie) with `plugboard=connected&connector=<id>` or `plugboard=error&code=<code>[&connector=<id>]`; the codes are listed in [contracts.md](contracts.md) §2.

1. Read and decrypt the cookie named after `state`. Missing, undecryptable or expired → `state_mismatch`.
2. If the query has `error` (for example `access_denied`) and no `code` → that error as the code, when it is a plain OAuth error code (`[A-Za-z0-9_.-]`, at most 64 characters); any other value, or neither `error` nor `code`, → `upstream_error`.
3. Call `getContext(req)` again. Unless `userId` and `orgId` equal the cookie's → `context_mismatch`: the tenant is fixed when the flow starts and the callback cannot change it. Check the connect action again → `forbidden` if it is no longer allowed. A connector deleted during the flow → `not_found`.
4. Call the SDK's `auth()` with `authorizationCode`, the `iss` query parameter, and the cookie's PKCE verifier and discovery state. The issuer the SDK resolves must equal the cookie's `issuer` → otherwise `issuer_mismatch`.
5. In one compare-and-swap update: save the tokens and `secrets.client` (the cookie's client, §1.2), set `status: active`, `auth_type: oauth`, `expires_at`, `account_label` (§1.5), and increment `credentials_version`. On a version mismatch (runs may be refreshing the old tokens), re-read and retry: the callback's credentials always replace the stored ones, and a concurrent runtime `saveTokens` then finds different tokens and drops its own (§3.3). If the row was deleted during the flow (a disconnect), the callback creates it again with `upsertPending`, because the user has just consented.
6. List tools and update the tool cache with `updateToolCache` ([connections.md](connections.md) §2). A failure is logged and does not fail the callback.
7. Delete the cookie and redirect with `plugboard=connected`. Every other outcome that had a usable cookie deletes it too: a flow cookie is single use.

### 1.2 Client identity

At connect, the provider chooses the OAuth client in the order of MCP spec 2026-07-28:

1. **Pre-registered client:** `config.clients[issuer]`, else the connector's `client` when its `issuer` equals the discovered issuer. Required by Google and GitHub, and by vendors that publish a registration endpoint but accept only approved clients (step 4; Kortix records Figma).
2. **CIMD (client ID metadata document):** when `baseURL` is https and the authorization server advertises `client_id_metadata_document_supported`. The provider sets the SDK's `clientMetadataUrl` to `${baseURL}${basePath}/oauth/client.json`; nothing is registered.
3. **Dynamic client registration** (deprecated by the spec): when the server has a `registration_endpoint`. If the connection's stored `secrets.client` is a DCR client for the same issuer, reuse it. Otherwise register with `application_type: "web"`; the SDK calls `saveClientInformation`, and the provider keeps the result in the flow cookie, not in the row, so an abandoned re-connect cannot replace the client that the existing refresh token is bound to. Registrations are never shared between connections or organizations.
4. **None possible:** none of the above applies, or the server refuses the registration: it answers 4xx, except 408, 425 and 429, which a later attempt may not get. Fail with `client_registration_required { issuer }`. The UI asks the admin for a client ID and secret and calls `PUT /connectors/:id/client` with `{ issuer, clientId, clientSecret? }`, stored encrypted in `pb_connector.client`. The reason the server gave for a refusal is logged. A registration that fails otherwise (network error, 5xx) is an `upstream_error`.

Whatever the choice, the flow cookie records the chosen client (`kind`, `issuer`, `client_id`, and `client_secret` and `token_endpoint_auth_method` only for a DCR client, new or reused from `secrets.client`; a pre-registered secret is read again from config or `pb_connector.client` at the callback). The callback uses exactly that client, so a client change during the 10-minute flow cannot mix clients, and stores it in `secrets.client`. At runtime the provider uses exactly that client, never the order above, so adding a pre-registered client later does not break existing connections. A new client takes effect when the user connects again.

`GET /oauth/client.json` (public) serves, with `Content-Type: application/json` and `Cache-Control: public, max-age=3600`:

```json
{
  "client_id": "${baseURL}${basePath}/oauth/client.json",
  "client_name": "${appName}",
  "client_uri": "${baseURL}",
  "redirect_uris": ["${baseURL}${basePath}/oauth/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}
```

### 1.3 Flow state cookie

Pending flow state lives in a cookie, not a table, so multiple instances and serverless work without shared state, and the flow is bound to the browser that started it: someone who obtains the authorization URL cannot attach their own account.

- Name: `pb_oauth_<state>`, where `state` is 32 random bytes, base64url. The provider's `state()` returns it.
- Value: encrypted (§3.1, AAD `oauth-flow:<state>`) JSON `{ v: 1, verifier, discovery: { authorizationServerUrl, resourceMetadataUrl }, client, connectorId, connectionId, orgId, userId, scope, returnTo, issuer, exp }`. Only the two URLs of the SDK's discovery state go in the cookie, never the full metadata (several KB for some servers); at the callback the SDK fetches the metadata again and still checks the issuer. `client` is the chosen client (§1.2).
- Attributes: `HttpOnly; SameSite=Lax; Path=${basePath}/oauth; Max-Age=600`, plus `Secure` when `baseURL` is https. A value over 3,800 bytes fails the connect with `upstream_error` rather than producing a cookie browsers drop.

### 1.4 Provider modes

| SDK method | Connect mode (connect route, callback) | Runtime mode (`caps.runtime`, gateway) |
|---|---|---|
| `redirectUrl` | `${baseURL}${basePath}/oauth/callback` | same |
| `clientMetadataUrl` | set only when CIMD is chosen (§1.2) | set only when the recorded client is `cimd` |
| `clientMetadata` | the CIMD document's fields (§1.2) plus `application_type: "web"` | same |
| `clientInformation()` | the cookie's client (§1.2), issuer-stamped | the recorded `secrets.client`, issuer-stamped, so the SDK never needs to save it; a pre-registered client's secret is read again from config or `pb_connector.client` while its `client_id` matches, so an admin can rotate the secret. Another issuer, or a row in `needs_reauth`, ends the refresh with `auth_required` |
| `saveClientInformation()` | updates the cookie's client (DCR result or issuer stamp) | never reached: runtime does not register clients |
| `state()` | the flow's `state` | – (not implemented) |
| `saveCodeVerifier()` / `codeVerifier()` | cookie | – |
| `saveDiscoveryState()` / `discoveryState()` | the two URLs in the cookie; the full state in memory for the current request | cached per process, per connection |
| `tokens()` | – | the tokens the refresh read with the client (the transport's per-request read is `AuthProvider.token()`, below) |
| `saveTokens()` | at the callback, written with the rest of step 5 | compare-and-swap (§3.3) |
| `redirectToAuthorization()` | records the URL | without a refresh token: set `status: needs_reauth` and throw `auth_required { reason: needs_reauth }`; with one, the SDK only gets here after a refresh failed with a network or server error, which says nothing about the grant: throw `upstream_error` |
| `invalidateCredentials(scope)` | throws, so the SDK never retries the code exchange with the same single-use code | `tokens`/`all`/`client`: the token comparison of §3.3 (for `client` too, so a client change by a new connect is not marked dead); `discovery`: clear the cached discovery state; `verifier`: nothing |

In runtime mode the transport does not get this `OAuthClientProvider` directly. `createRuntimeOAuth({ config, store, crypto })` (`src/core/oauth/runtime-provider.ts`, one per `plugboard()` instance) holds the per-process state (the discovery cache and the refresh gate of §3.3), and its `provider(connector, connection)` gives the transport the SDK's minimal `AuthProvider`: `token()` reads the stored access token for each request, and `onUnauthorized()` runs the SDK's `auth()` itself, under the gate, with a new runtime-mode `OAuthClientProvider` for that one refresh. Plugboard therefore sees how every refresh ends: whatever `auth()` throws becomes `auth_required` (a dead grant, compared as in §3.3), or `upstream_error` (a network or server error at the token endpoint, or any other OAuth error), never a raw SDK error (a store or decryption failure is a server fault and propagates, contracts.md §2). Before refreshing, `onUnauthorized()` compares the stored access token with the one the failing request sent (the provider's `wrapFetch(fetch)` records it per response; `connectUpstream` wraps its fetch with it): when they differ, another refresh or a new connect already replaced it, and the transport retries with the stored token without a refresh. Without an `OAuthClientProvider` the transport does not attempt the SDK's 403 `insufficient_scope` step-up; it throws `InsufficientScopeError`, which the caller treats like any other upstream failure (a step-up would need the user anyway).

### 1.5 Account label

Shown next to a connection ("Connected as …"). Taken from the raw token response (the SDK strips fields it does not know, such as `workspace_name`, so the callback reads the response body itself), first match: the `email` or `name` claim of an `id_token` (decoded without verification, display only), a `workspace_name` field (Notion), an `account` or `user` string field. Otherwise null. A user can rename it (`PATCH /connectors/:id/connection`).

## 2. API-key headers

A connector declares the headers it needs in `pb_connector.headers` (from the curated entry, the registry result or the admin). On connect:

1. If the request has no `headerValues`, or misses a required header or variable, fail with `headers_required { headers }`. The UI shows a form built from the declarations.
2. Render each header: with a `value` template, substitute `{variable}` from `headerValues` keyed by variable name; without one, the value under the header's name is the whole header value. Values are trimmed; a CR or LF fails validation.
3. Connect with the rendered headers ([catalog.md](catalog.md) §2). Success → save them in `secrets.headers`, `status: active`, `auth_type: headers`, increment `credentials_version`. 401 or 403 → `invalid_credentials`, nothing saved.

Rendering details (`renderHeaders` in `src/core/headers.ts`):

- A value that is blank after trimming counts as missing. A template is substituted in one pass, so a value that contains `{x}` is sent as it is. A template variable takes, in order, the request's value, the variable's `default`, or the empty string when it is declared with `isRequired: false`; a variable the template uses but `variables` does not list is required. A header that renders blank counts as missing.
- An optional header (`isRequired: false`) is left out when the request gives none of its values (for a template: none of its variables).
- A value with CR, LF or NUL, or any other character than tab and printable ASCII (another control character, or non-ASCII such as a pasted zero-width space, which the HTTP stack cannot send), fails `validation` with the issue path `["body", "headerValues", key]`; the issue never contains the value. A template or default that renders such a value fails with `["connector", "headers", index, "value"]`.
- A declaration that cannot be sent fails `validation` with `["connector", "headers", index, "name"]`: a name that is not an HTTP token, a name declared twice (case-insensitively), or a name that belongs to the connection or the MCP transport (`Accept`, `Accept-Encoding`, `Connection`, `Content-Encoding`, `Content-Length`, `Content-Type`, `Expect`, `Host`, `Keep-Alive`, `Last-Event-ID`, `MCP-Protocol-Version`, `Mcp-Session-Id`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`, and any `Proxy-*` or `Sec-*`), because setting one would break or hijack the request, or a name the checked fetch keeps on a cross-origin redirect (`Accept-Language`, `Content-Language`, `User-Agent`; [security.md](security.md) §1), because a key there would leave the connector's origin. The connectors module rejects the same names at install and edit with the same list ([catalog.md](catalog.md) §2.1), so this check at connect catches only rows written another way (a direct store write, or a row stored before the list grew).
- New header values replace every stored secret (OAuth tokens included) and clear `expires_at`. The account label is kept when the connection already used headers, and cleared when it used another auth type.
- An `upstream_error` from step 3 has every value that went into a header (whole header values, request values and defaults of template variables) replaced with `[redacted]` in its message, before the message is cut to length, since a server may echo the key back; the warning logged when the tool cache refresh after connecting fails is redacted the same way.

At runtime the connection's checked fetch adds the headers, only to requests to the connector URL's origin ([security.md](security.md) §1). Error response bodies end up in the MCP SDK's error messages, which reach logs and gateway clients, so for every auth type that fetch replaces the credentials the request carried with `[redacted]` in them: each stored header value or bearer token, what follows its scheme (`Bearer <key>`), and its parts of 8 or more characters (the key in `Token token="<key>"`). An error of a token refresh is redacted of the stored tokens and client secret. `caps.connect` redacts its own errors the same way, JSON-RPC errors included, and `transport.redact` does it for the later errors of its client ([runtime.md](runtime.md) §1); what a server puts in a successful response to a later call is that tool's output and is not changed. A 401 is `auth_required` ([runtime.md](runtime.md) §1). Header values are never returned by any API.

## 3. Credentials

### 3.1 Encryption

- AES-256-GCM. The key for each configured secret is HKDF-SHA256(secret, salt `"plugboard"`, info `"plugboard:v1"`), 32 bytes.
- Envelope: `pb1.<kid>.<iv>.<ciphertext>.<tag>` with base64url parts, 12-byte random IV, and `kid` = first 8 hex characters of SHA-256 of the derived key.
- Every call passes an AAD naming the purpose and the row, so an envelope cannot be moved between purposes or rows: `connection-secrets:<connectionId>`, `connector-client:<connectorId>`, `oauth-flow:<state>`.
- `config.secret` as an array: the first secret encrypts; all secrets decrypt, chosen by `kid` (if two secrets' kids collide, each is tried). Rotation: put the new secret first, keep the old one until every envelope has been rewritten, then drop it. A connection's is rewritten when its credentials change (a refresh or a new connect, not a rename), a connector's client when an admin sets it again. A rotation script is later work.
- `createCrypto` must throw when there is no secret or a secret is shorter than 32 bytes (UTF-8), because HKDF does not stretch a weak secret. It must also refuse an empty AAD, and an AAD or plaintext that is not well-formed Unicode (UTF-8 would replace a lone surrogate, so two AADs could match).
- `decrypt` must reject a malformed envelope (wrong version or part count, a kid that is not 8 lowercase hex characters, parts that are not canonical unpadded base64url, an IV other than 12 bytes or a tag other than 16 bytes) before trying any key. An unknown `kid` fails with a message naming the kid and saying its secret is not in `config.secret`; a wrong AAD or a changed envelope fails as a decryption failure.
- These failures are plain `Error`s, not `PlugboardError`s: an undecryptable value is a server fault, so it is never shown to a client as a typed error. Each caller maps it to its own outcome, for example `state_mismatch` for the flow cookie (§1.1).
- Same envelope idea as Vita's `@vita/integrations/encryption.ts` (versioned AES-256-GCM), but keys are derived, not raw.
- Logs and errors never contain decrypted values. `redact(url)` from `checked-fetch.ts` ([security.md](security.md) §2) removes query parameters and userinfo from URLs before they are logged or returned.

### 3.2 Refresh

The SDK refreshes when a token has expired or the server answers 401, and calls `saveTokens`. Plugboard does no proactive refresh.

### 3.3 Concurrency

Many vendors rotate single-use refresh tokens; two processes refreshing the same connection at once can lose the newer token. Every other update also increments `version` (a label rename, a status change), so a version mismatch alone does not mean another refresh happened.

- **Saving.** `saveTokens(newTokens)` writes with compare-and-swap on the `version` the provider read. On a mismatch, re-read the row: if its stored tokens deep-equal the tokens this provider started from, nothing else refreshed, so retry the write with the new version; otherwise another process refreshed first, so keep the stored tokens and drop ours.
- **One refresh per process.** The runtime provider keeps a per-connection promise while a refresh is running: `token()` and other requests for that connection wait for it and then read the stored result. A request that already got a 401 with the old token waits too, and is retried with the stored token instead of refreshing again (§1.4). Every refresh ends in a `finally`; the hold also ends after 60 seconds, longer than the discovery and token requests of one refresh may take (security.md §1), so a hanging call cannot block a connection.
- **Invalidation.** `invalidateCredentials("tokens" | "all" | "client")` never deletes. It re-reads the row and compares tokens, not versions: if the stored tokens differ from the ones the failing request used, another process already refreshed and the request is retried once with them; if they are the same, set `status: needs_reauth` and throw `auth_required { reason: needs_reauth }` from `invalidateCredentials` itself. It must throw rather than return: after it returns, the SDK retries with `tokens()`, which would refresh again with the dead token and surface a raw `OAuthError` instead of `auth_required`.
- **Retried, not refreshed again.** When the comparison finds changed tokens, the runtime ends the refresh instead of returning to the SDK (which would refresh once more with the new refresh token), and the transport retries the request once with the stored token.
- **Saving revives.** A successful `saveTokens` also sets `status: active`: the authorization server just issued tokens for the stored grant. This covers the window where another process got `invalid_grant` for the same refresh token before this one saved and marked the connection `needs_reauth`; that other caller gets `auth_required` once. A run that starts on a row already in `needs_reauth` throws `auth_required` at once instead of asking the authorization server again.
- **Disconnected.** A row deleted during a run is never recreated by the runtime: `saveTokens` drops its tokens, and every other path throws `auth_required { reason: not_connected }`.

Required test: two `plugboard()` instances (separate in-process state) sharing one store, refreshing one connection at the same time against the fixture server with rotating refresh tokens, leave the connection active with the newest tokens. A label rename during a refresh keeps the new tokens.
