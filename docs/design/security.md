# Security

## 1. Rules

- **Checked fetch.** Every request to a URL from a catalog entry, registry result, admin input or OAuth metadata goes through `checkedFetch`:
  - Only `https:` (and `http:` only when `dangerouslyAllowPrivateNetwork` is on).
  - Hostnames are resolved once with `safe-dns`; loopback, private, link-local, unique-local, CGNAT, multicast and metadata addresses are refused.
  - The connection uses the checked IP through undici's `connect.lookup`, so DNS rebinding cannot swap the address.
  - Redirects are followed manually (at most 5), and every hop is checked again.
  - Timeouts: 10 s to connect, 60 s total for MCP requests, 15 s for discovery and token requests.
- **Vendored files.** From Executor (https://github.com/UsefulSoftwareCo/executor at `ae95dcc`, MIT, © 2026 Rhys Sullivan), copied into `packages/plugboard/src/vendor/executor/` with the license notice and a header naming the source path, commit and changes:
  - `packages/utils/src/safe-dns.ts` (adapt imports);
  - the pure functions of `packages/utils/src/url-policy.ts` (drop Effect `Schema` and `Config`; keep `ipaddr.js`);
  - `packages/sdk/src/implementation/oauth-challenge.ts` (RFC 7235 `WWW-Authenticate` parser, verbatim);
  - `packages/mcp/src/implementation/suggestions.ts` (nearest tool name, verbatim; used by the gateway, [gateway.md](gateway.md) §5).
  - `packages/utils/src/safe-fetch.ts` is read as the wiring recipe and rewritten, not copied.
- **Return paths.** `returnTo` must be a same-site relative path: it starts with `/`, not `//` or `/\`, and has no scheme or control characters.
- **Tests and the private network.** `dangerouslyAllowPrivateNetwork: true` turns off the address checks so tests can use local fixture servers; `plugboard()` throws if it is set while `NODE_ENV === "production"`.
- **Credentials** are only used in the host's server process. They never reach the model context, a sandbox, the browser or a log.
