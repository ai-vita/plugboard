# Authentication: OAuth, API keys and credentials

## 1. OAuth

The MCP TypeScript SDK v2 (`@modelcontextprotocol/client` 2.6.0) does the protocol: protected-resource and authorization-server discovery, PKCE, the `resource` parameter, code exchange, refresh, and refresh on 401. Plugboard implements the SDK's `OAuthClientProvider` over its store. Plugboard does not reimplement any of these steps.

### 1.1 Connect flow

`POST /connectors/:id/connect` with `{ scope: "shared" | "personal", returnTo?: string, headerValues?: Record<string, string> }`:

1. Check the action (`connection.shared.manage` or `connection.personal.manage`) and that the connector's `sharing` and `config.connectionModes` allow the scope. Validate `returnTo` ([security.md](security.md) §1).
2. `store.connections.upsertPending`: create the row with `status: pending` if none exists. An existing row keeps its status and secrets until the new flow succeeds, so re-connecting never breaks a working connection.
3. Detect auth ([catalog.md](catalog.md) §2). For `none`: set `status: active`, `auth_type: none`; respond `{ status: "connected" }`. For headers: §2.
4. For OAuth: run discovery with the SDK's helpers to learn the authorization server's `issuer` and capabilities, choose the client identity (§1.2), then call the SDK's `auth()` with a provider in **connect mode**. The provider's `redirectToAuthorization(url)` records the URL instead of redirecting.
5. Set the flow cookie (§1.3) and respond `{ status: "redirect", url }`. The client navigates the browser to `url`.

`GET /oauth/callback?code&state` (public route, the browser arrives from the authorization server):

1. Read and decrypt the cookie named after `state`. Missing, undecryptable or expired → redirect with `error=state_mismatch`.
2. Call `getContext(req)` again. Reject with `error=context_mismatch` unless `userId` and `orgId` equal the cookie's: the tenant is fixed when the flow starts and the callback cannot change it.
3. Call the SDK's `auth()` with the authorization code and the cookie's PKCE verifier.
4. Save tokens (§3), set `status: active`, `auth_type: oauth`, `expires_at`, `account_label` (§1.5).
5. List tools and update the tool cache ([connections.md](connections.md) §2); a failure here is logged and does not fail the callback.
6. Delete the cookie and redirect (303) to `returnTo` (default `/`) with `plugboard=connected&connector=<id>`, or `plugboard=error&code=<code>&connector=<id>` on failure.

### 1.2 Client identity

The provider chooses the OAuth client in the order of MCP spec 2026-07-28:

1. **Pre-registered client:** `config.clients[issuer]`, else the connector's `client` when its `issuer` equals the discovered issuer. Required by Google and GitHub, and by vendors that publish a registration endpoint but accept only approved clients (Kortix records Figma).
2. **CIMD (client ID metadata document):** when `baseURL` is https and the authorization server advertises `client_id_metadata_document_supported`. The provider sets the SDK's `clientMetadataUrl` to `${baseURL}${basePath}/oauth/client.json`; nothing is registered or stored.
3. **Dynamic client registration** (deprecated by the spec): when the server has a `registration_endpoint`. Register with `application_type: "web"`. The SDK calls `saveClientInformation`; store the result with its issuer in this connection's `secrets.client`, never shared across connections or organizations, so one revoked client cannot break every organization.
4. **None possible:** fail with `client_registration_required { issuer }`. The UI asks the admin for a client ID and secret and calls `PUT /connectors/:id/client` with `{ issuer, clientId, clientSecret? }`, which stores them encrypted in `pb_connector.client`.

`GET /oauth/client.json` (public) serves:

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

with `Content-Type: application/json` and `Cache-Control: public, max-age=3600`.

### 1.3 Flow state cookie

Pending flow state lives in a cookie, not a table, so multiple instances and serverless work without shared state, and the flow is bound to the browser that started it: someone who obtains the authorization URL cannot attach their own account.

- Name: `pb_oauth_<state>`, where `state` is 32 random bytes, base64url. The provider's `state()` returns it.
- Value: encrypted (§3.1, AAD `oauth-flow`) JSON `{ v: 1, verifier, connectorId, connectionId, orgId, userId, scope, returnTo, issuer, exp }`.
- Attributes: `HttpOnly; SameSite=Lax; Path=${basePath}/oauth; Max-Age=600`, plus `Secure` when `baseURL` is https.

### 1.4 Provider modes

| | Connect mode (connect route, callback) | Runtime mode (`caps.runtime`, gateway) |
|---|---|---|
| `tokens()` | – | latest tokens from the store |
| `saveTokens()` | compare-and-swap write (§3.3) | same |
| `redirectToAuthorization()` | records the URL | throws `auth_required { reason: needs_reauth }` |
| `saveClientInformation()` | stores DCR result | must not be reached: runtime never registers a client |
| `invalidateCredentials()` | – | re-read rule (§3.3) |

### 1.5 Account label

Shown next to a connection ("Connected as …"). Taken from the token response, first match: the `email` or `name` claim of an `id_token` (decoded without verification, display only), a `workspace_name` field (Notion), an `account` or `user` string field. Otherwise null. A user can rename the label (`PATCH /connectors/:id/connection`).

## 2. API-key headers

A connector declares the headers it needs in `pb_connector.headers` (from the curated entry, the registry result or the admin). On connect:

1. If the request has no `headerValues`, or misses a required header or variable, fail with `headers_required { headers }`. The UI shows a form built from the declarations.
2. Render each header: with a `value` template, substitute `{variable}` from `headerValues` keyed by variable name; without one, the user's value is the whole header value. Values are trimmed; a CR or LF fails validation.
3. Send `initialize` with the rendered headers. 200 → save them in `secrets.headers`, `status: active`, `auth_type: headers`. 401 or 403 → `invalid_credentials`, nothing saved.

At runtime the checked fetch adds the headers to every upstream request. Header values are never returned by any API.

## 3. Credentials

### 3.1 Encryption

- AES-256-GCM. The key for each configured secret is HKDF-SHA256(secret, salt `"plugboard"`, info `"plugboard:v1"`), 32 bytes.
- Envelope: `pb1.<kid>.<iv>.<ciphertext>.<tag>` with base64url parts, 12-byte random IV, and `kid` = first 8 hex characters of SHA-256 of the derived key.
- Every call passes an AAD naming the purpose (`connection-secrets`, `connector-client`, `oauth-flow`) so an envelope cannot be moved between purposes.
- `config.secret` as an array: the first secret encrypts; all secrets decrypt, chosen by `kid`. Rotation: put the new secret first, keep the old one until every row has been rewritten (any update re-encrypts), then drop it. A rotation script is later work.
- Same envelope idea as Vita's `@vita/integrations/encryption.ts` (versioned AES-256-GCM), but keys are derived, not raw.
- Logs and errors never contain decrypted values. `redact(url)` removes query parameters and userinfo from URLs before they are logged or returned.

### 3.2 Refresh

The SDK refreshes when a token has expired or the server answers 401, and calls `saveTokens`. Plugboard does no proactive refresh.

### 3.3 Concurrency

Many vendors rotate single-use refresh tokens; two processes refreshing the same connection at once can lose the newer token.

- `saveTokens` writes with compare-and-swap: `UPDATE … SET secrets = ?, version = version + 1 WHERE id = ? AND version = ?`, using the version the provider read. On a mismatch, re-read; if the stored tokens are newer, keep them and drop ours.
- Within one process, at most one refresh per connection runs at a time; other requests for that connection wait for it and read the result.
- `invalidateCredentials("tokens" | "all")` never deletes. It re-reads the row: if the version changed, another process already refreshed and the caller retries once with the new tokens; if not, it sets `status: needs_reauth` and the call fails with `auth_required { reason: needs_reauth }`.

A test with two processes refreshing one connection at the same time against a server with rotating refresh tokens must leave the connection active ([testing.md](testing.md)).
