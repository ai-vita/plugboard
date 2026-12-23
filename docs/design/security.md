# Security

The security rules that several modules share. Module-specific rules live with the module: OAuth flow binding in [auth.md](auth.md) §1, skill archives in [skills.md](skills.md) §6.

## 1. Checked fetch

Every request to a URL from a catalog entry, registry result, admin input, OAuth metadata, the registry or GitHub goes through `checkedFetch`:

- Only `https:`; `http:` only when `dangerouslyAllowPrivateNetwork` is on.
- Hostnames are resolved once with `safe-dns`; loopback, private, link-local, unique-local, CGNAT, multicast and cloud-metadata addresses are refused with `blocked_url`.
- The connection uses the checked IP through undici's `connect.lookup`, so DNS rebinding cannot swap the address.
- Redirects are followed manually, at most 5, and every hop is checked again. 307 and 308 keep the method and body; 301, 302 and 303 become `GET` without a body.
- **Credentials stay on their origin.** A connection's API-key headers are added only to requests whose origin equals the connector URL's origin. On a redirect to another origin, `Authorization` and every connector header are dropped.
- Timeouts: 10 s to connect, 60 s total for MCP requests, 15 s for discovery and token requests.
- Response bodies read into memory are capped (1 MB for metadata and registry responses).

## 2. Vendored code

From Executor (https://github.com/UsefulSoftwareCo/executor at commit `ae95dcc`, MIT, © 2026 Rhys Sullivan), copied into `packages/plugboard/src/vendor/executor/` with the license notice, a header naming the source path, commit and changes, and an entry in `THIRD_PARTY_NOTICES.md`:

- `packages/utils/src/safe-dns.ts` (adapt imports);
- the pure functions of `packages/utils/src/url-policy.ts` (drop Effect `Schema` and `Config`; keep `ipaddr.js`), including URL-secret redaction, exposed as `redact(url)`;
- `packages/mcp/src/implementation/suggestions.ts` (nearest tool name, verbatim; vendored by the gateway issue, [gateway.md](gateway.md) §5).

`packages/utils/src/safe-fetch.ts` is read as the wiring recipe and rewritten, not copied. `WWW-Authenticate` parsing uses the MCP SDK's own `extractWWWAuthenticateParams`, so Executor's parser is not vendored.

## 3. Requests from browsers

- **Return paths.** `returnTo` must be a same-site relative path: it starts with `/`, not `//` or `/\`, and has no scheme or control characters.
- **CSRF.** A state-changing route (`POST`, `PUT`, `PATCH`, `DELETE`) with `context` auth needs an `Origin` header equal to `new URL(baseURL).origin`, or `Sec-Fetch-Site: same-origin`; otherwise 403 `forbidden` (with the route's action), checked before `getContext` runs. A request with a body must be `application/json`, `multipart/form-data` (zip upload), or `application/octet-stream` (skill file `PUT` only): each route that takes a body accepts only the type the route table names for it (parameters such as `charset` are ignored), and any other type is 400 `validation` with an `invalid_content_type` issue, before the body is read. A route without a body in the table never reads one. `/mcp` and the OAuth callback are exempt: the first uses bearer tokens, the second is a top-level navigation protected by the flow cookie.
- **Body limits.** Request bodies are capped before parsing: 1 MB for JSON, 6 MB for zip uploads, 1 MB for a skill file (1 MB = 1,048,576 bytes here and in [skills.md](skills.md) §6). A larger `Content-Length` is refused without reading; a body without one is read until it passes the cap. Either way the answer is 413 `too_large` with `{ limit }`.
- **Serving skill files.** `GET /skills/:id/files/*path` never renders content in the host's origin: it answers `text/plain; charset=utf-8` for UTF-8 text and `application/octet-stream` otherwise, with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'` and `Content-Disposition: attachment`. Skills come from third parties; an `.html` or `.svg` file must not run script.

## 4. Tests and the private network

`dangerouslyAllowPrivateNetwork: true` turns off the address checks so tests can use local fixture servers. `plugboard()` throws if it is set while `NODE_ENV === "production"`, unless `PLUGBOARD_E2E === "1"`, which the example's E2E run sets so it can test a production build.

## 5. Credentials

Credentials are only used in the host's server process. They never reach the model context, a sandbox, the browser, an API response or a log.
