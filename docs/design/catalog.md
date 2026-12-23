# Catalog and installing connectors

## 1. Catalog

Three sources, shown together in the UI:

- **Curated:** `catalog.json`, bundled in the core and maintained by hand: about 30 official remote Streamable HTTP servers (for example Notion, Linear, Atlassian, Asana, Sentry, Stripe, HubSpot, GitHub). Each entry is a `CatalogEntry` ([contracts.md](contracts.md) §1). An entry is added only after `pnpm catalog:check` passes for it (§1.1). Do not copy catalog data from Kortix or Open Connector; check every server yourself ([references.md](references.md) §2).
- **Registry search:** live search of the official MCP registry, results marked unverified. The registry is too noisy to list wholesale: on 2026-12-23 it had more than 20,000 latest entries (counting stopped at 20,000), led by bulk publishers (apick.app 626, a2awire.com 235, smithery.ai 213), and the first result for "notion" was a proxy that needs a Smithery API key.
- **Custom URL:** an admin enters any https URL.

The host can add, override or disable curated entries (`config.catalog`).

### 1.1 Catalog check script

`pnpm catalog:check [id…]` checks each entry without credentials and fails on any error:

1. The URL is https and passes the SSRF policy.
2. An MCP `initialize` with no credentials returns 200 (`auth: "none"`), or 401.
3. On 401 with `auth: "oauth"`: protected-resource metadata (RFC 9728, from `WWW-Authenticate` or the well-known URL) and authorization-server metadata resolve. Record whether the server advertises `client_id_metadata_document_supported` or a `registration_endpoint`; if neither, the entry must set `requiresPreregisteredClient: true`.
4. On 401 with `auth: "headers"`: the entry declares `headers`.
5. `iconUrl`, when set, answers 200 with an image content type.

A real sign-in to each vendor is a manual owner check ([testing.md](testing.md) §4).

### 1.2 Registry search

`GET /registry/search?q=&cursor=` calls `${registry.url}/v0.1/servers?search=<q>&version=latest&limit=30&cursor=<cursor>` through the checked fetch and maps each server:

- Keep only servers with a `remotes[]` entry of `type: "streamable-http"`; use the first such remote.
- Map `remotes[].headers` (KeyValueInput) to `HeaderDecl[]` field by field.
- Return `{ items: RegistryResult[], nextCursor }`, where a result has `name`, `title`, `description`, `url`, `headers`, `repositoryUrl` and `verified: false`.

Results are not cached. Installing one creates a connector with `source: "registry"` (`POST /connectors { registry }`, owned by the connectors module). With `config.registry.enabled: false`, the search route answers 404 and the UI hides search.

## 2. Installing a connector and detecting auth

An admin installs a connector from a curated entry, a registry result or a custom URL (`POST /connectors`). Installing stores the row only; it does not contact the server.

The auth type is detected when someone connects ([auth.md](auth.md) §1.1), not ahead of time:

1. `Client.connect` with no credentials through the checked fetch (the SDK sends `initialize` or `server/discover`, depending on the protocol version it negotiates). Success → `auth_type = none`, the connection is active.
2. A 401 (without an auth provider the SDK v2 client raises `SdkHttpError` with `data.status` 401; with one, `UnauthorizedError`) and the connector declares `headers` → API-key headers ([auth.md](auth.md) §2).
3. A 401 otherwise → OAuth ([auth.md](auth.md) §1).
4. Any other failure → `upstream_error`.

Detection uses the core helper `connectUpstream`, the one place that builds an MCP SDK `Client` for a connector (used again by tool listing and the gateway).
