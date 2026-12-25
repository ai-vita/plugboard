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
3. On 401 with `auth: "oauth"`: protected-resource metadata (RFC 9728, from `WWW-Authenticate` or the well-known URL) and authorization-server metadata resolve. Record whether the server advertises `client_id_metadata_document_supported` or a `registration_endpoint`; if neither, the entry must set `requiresPreregisteredClient: true`. The checks the connect flow would fail on also fail here: protected-resource metadata for another resource, and an authorization server without the `code` response type or, when it lists PKCE methods, without `S256`.
4. On 401 with `auth: "headers"`: the entry declares `headers`. Only such an entry may declare headers, because a 401 with declared headers always connects with API-key headers (§2), and the declarations must pass the checks of an install (§2.1, `checkHeaders` in `src/core/header-declarations.ts`).
5. `iconUrl`, when set, answers 200 with an image content type.

A real sign-in to each vendor is a manual owner check ([testing.md](testing.md) §4).

The script is `packages/plugboard/scripts/catalog-check.ts`, outside the package build. Every request goes through the checked fetch, and the `initialize` is cut off after 30 seconds. With ids it checks only those entries (an unknown id is an error). It prints one block per entry (`ok` or `FAIL`, the id and URL, what each step found, then the errors) and exits 0 when every checked entry passes, 1 when one fails, 2 for a usage or catalog error. A `requiresPreregisteredClient: true` on a server that advertises CIMD or DCR is printed as a note, not an error, because a vendor may restrict registration it advertises. `--catalog <file>` checks another JSON file (a relative path is resolved from `packages/plugboard`, where pnpm runs the script), `--dangerously-allow-private-network` allows http and private addresses ([security.md](security.md) §4), so the tests run the whole command against the fixture servers, and `--` ends the options.

The unit tests stay offline, so the real check runs in the Catalog check workflow (`.github/workflows/catalog.yml`): on every pull request that changes `catalog.json`, the script or the code it runs through (the checked fetch, `upstream.ts`, the catalog loader, the lockfile), and by hand for chosen ids. A pull request that finds an entry no longer passing fixes or removes it.

### 1.2 Registry search

`GET /registry/search?q=&cursor=` calls `${registry.url}/v0.1/servers?search=<q>&version=latest&limit=30&cursor=<cursor>` through the checked fetch and maps each server:

- Keep only servers with a `remotes[]` entry of `type: "streamable-http"`; use the first such remote that maps (below).
- Leave out servers whose registry metadata (`_meta["io.modelcontextprotocol.registry/official"].status`) is `deprecated` or `deleted`: the publisher says not to use them.
- Map `remotes[].headers` (KeyValueInput) to `HeaderDecl[]` field by field: `name`, `description`, `isRequired`, `isSecret`, `value`, and `variables` with each variable's `description`, `isRequired`, `isSecret` and `default`. Fields `HeaderDecl` lacks (`format`, `choices`, a header-level `default`) are dropped. The defaults differ (the registry's `isRequired` and `isSecret` default to false, `HeaderDecl`'s to true), so `isRequired` is always written and an optional header stays optional, while `isSecret` is copied only when given, so an unmarked header stays masked. A template variable used in `value` but not declared (common in registry data, for example Smithery's entries) is declared with the header's `isRequired` and `isSecret`, so the result installs.
- Return `{ items: RegistryResult[], nextCursor }`, where a result has `name`, `title`, `description`, `url`, `headers`, `repositoryUrl` and `verified: false`.

Registry entries come from any publisher, so the mapping (`src/core/registry-result.ts`) trusts nothing: a field of the wrong type is left out (an empty title becomes `null`), and a server is skipped, not fatal to the page, when it has no name, or no Streamable HTTP remote whose URL is not a template (`{tenant}`), passes the SSRF policy by its form ([security.md](security.md) §1) and has header declarations that would install (§2.1): every name an HTTP field name, not reserved ([auth.md](auth.md) §2) and not repeated, and every template variable declarable (not an empty `{}`). `repositoryUrl` keeps only http(s) URLs, so a `javascript:` URL never becomes a link. Because servers are filtered after paging, a page can hold fewer than 30 results, or none, and still have a `nextCursor`. An empty `q` omits `search` and lists every server. The registry URL keeps a configured path prefix and query. A registry that fails, answers an error status (including a 4xx for a stale cursor, since the cause cannot be told apart), or answers something that is not a server list is `upstream_error` (502) with the registry's status; the checked fetch's own errors pass through. Installing a result checks its declarations again (§2.1).

Results are not cached. Installing one creates a connector with `source: "registry"` (`POST /connectors { registry }`, owned by the connectors module). With `config.registry.enabled: false`, the search route and `caps.api.registry.search` answer 404 `not_found` without calling the registry, and the UI searches only the curated list.

### 1.3 Merging and search

`catalog.json` is a JSON array of `CatalogEntry` in `packages/plugboard/src/core`. `loadCatalog(config)` (`src/core/catalog.ts`) checks it and merges `config.catalog`; `plugboard()` calls it once at startup and modules read the result as `deps.catalog`, a frozen array.

- **Curated entries** must be valid `CatalogEntry` objects with an https URL, no unknown keys and unique ids. A failure is a bug in the package and throws an `Error`.
- **`disable`** hides curated entries by id. It does not hide the host's own entries (the host leaves those out of `add`).
- **`override`** shallowly merges a partial entry into the curated entry of the same id (`{ ...curated, ...override }`). The merged entry must be a valid `CatalogEntry`. An override cannot change the id; to replace an entry under another id, disable it and add a new one.
- **Unknown ids** in `disable` and `override`, and an override of a disabled entry, are ignored, so a host config keeps working when a release renames or removes a curated entry.
- **`add`** appends the host's entries. An added id must not be a curated id that is still listed or another added id; a disabled curated id may be reused, and that entry is listed with the host's entries.
- **Host entries** (added entries and overridden curated ones) must not have a key that `CatalogEntry` lacks, so a misspelt field fails instead of being dropped, and their URL must be https unless `dangerouslyAllowPrivateNetwork` is set, because the checked fetch would refuse it anyway ([security.md](security.md) §1).
- **Order:** curated entries in `catalog.json` order, then the host's entries in `add` order.
- **Errors:** an invalid entry, override or clashing id throws `PlugboardConfigError` from `plugboard()`, with every issue at once and paths under `catalog.override.<id>` or `catalog.add.<index>`.

`GET /catalog?q` and `caps.api.catalog.list` return copies of the entries whose id, title, description or tags contain every whitespace-separated term of `q`, ignoring case, in catalog order. An empty or absent `q` returns every entry. Search does not match URLs.

## 2. Installing a connector and detecting auth

An admin installs a connector from a curated entry, a registry result or a custom URL (`POST /connectors`). Installing stores the row only; it does not contact the server.

The auth type is detected when someone connects ([auth.md](auth.md) §1.1), not ahead of time:

1. `Client.connect` with no credentials through the checked fetch (the SDK sends `initialize` or `server/discover`, depending on the protocol version it negotiates). Success → `auth_type = none`, the connection is active.
2. A 401 (without an auth provider the SDK v2 client raises `SdkHttpError` with `data.status` 401; with one, `UnauthorizedError`) and the connector declares `headers` → API-key headers ([auth.md](auth.md) §2).
3. A 401 otherwise → OAuth ([auth.md](auth.md) §1).
4. Any other failure → `upstream_error`.

Detection uses the core helper `connectUpstream`, the one place that builds an MCP SDK `Client` for a connector (used again by tool listing and the gateway).

### 2.1 Connector rows

The connectors module (`src/core/modules/connectors.ts`) implements `POST`, `GET`, `PATCH` and `DELETE /connectors` and the client routes. What it stores and returns:

- **From a catalog id:** the entry of `deps.catalog` with that id (a disabled or unknown id is `validation` with an `unknown_catalog_id` issue): its title, description, icon, URL, headers and suggested `sharing`, `catalogId` set, `source: "curated"`.
- **From a registry result:** the result as the admin's client sent it, `source: "registry"`, `catalogId` and `iconUrl` null. The title is the result's trimmed `title`, else its trimmed `name`, else the URL's host name. With `config.registry.enabled: false` this is `validation` (`registry_disabled`).
- **Lengths:** titles from a catalog entry or registry result are cut to 255 characters and descriptions to 10,000 (counted in code points, so a surrogate pair is never split; 10,000 characters fit MySQL's `text` at 4 bytes each). A longer `PATCH` description is `validation` (`too_long`); custom and `PATCH` titles are limited to 255 by the route schemas.
- **Header declarations,** from every source and on `PATCH`, are checked before they are stored, because registry results come from any publisher and the connect flow builds real headers from them: each name is an RFC 9110 field name (`invalid_header_name`), not one a connector may not declare (the reserved names of [auth.md](auth.md) §2, one list in `isReservedHeaderName` from `src/core/headers.ts` that connect checks again: `reserved_header`), and not repeated ignoring case (`duplicate_header`); every `{variable}` in a `value` template is declared in `variables` (`undeclared_variable`). All issues are reported at once with paths under `headers.<index>`.
- **From a custom URL:** the given title, slug, headers and sharing, `source: "custom"`, no description.
- **URL policy:** every URL, whatever its source, must pass `assertAllowedUrl` (https, no userinfo, no private or loopback host name or address; [security.md](security.md) §1) before anything is stored; otherwise `blocked_url`. Host names are not resolved at install: the checked fetch checks the resolved address when someone connects. The stored URL is the parsed URL's `href`. URLs may carry a query, which members can read in the view, so a secret belongs in declared headers, not in the URL.
- **Slug:** an explicit slug is checked against the slug rule (also for `caps.api` callers, who skip the route schemas; `invalid_slug`) and used as given; a taken one is `conflict { field: "slug" }`, never renamed. Without one, `defaultSlug` and `uniqueSlug` ([contracts.md](contracts.md) §3) pick a free one, and a concurrent install that takes it first makes the module pick again (up to 5 times).
- **Sharing:** an explicit `sharing` (custom create or `PATCH`) must leave a scope that `config.connectionModes` allows (`shared` needs the shared mode, `personal` the personal mode, `both` either), else `validation` (`sharing_not_allowed`). A suggested one (a catalog entry's, else `both`) that the host does not allow falls back to the scope it allows, so every curated entry stays installable: a host that turns personal connections off (Vita) has chosen that an admin's shared connection serves everyone, and an entry that suggests `personal` can only be used that way there. The admin sees the resulting `sharing` in the view, and a host can set another with `config.catalog.override`. Changing `sharing` keeps existing connections; resolution ignores a scope the connector no longer allows ([connections.md](connections.md) §1), and its owner can still disconnect it.
- **Views:** `GET /connectors` lists in install order (`created_at`, then slug). It authorizes `connector.read` and `connector.manage` for each connector with the connector as the resource, exactly as `GET /connectors/:id` does, so a host `authorize` rule that decides per connector hides the same connectors (a denied read leaves the connector out of the list) and shows the same clients in both. Each view has the shared connection and the caller's own personal connection, never another member's. `client` (issuer and client id, never the secret) is shown only to a caller for whom `connector.manage` is allowed; members get `null`. A client envelope that cannot be decrypted is a server fault ([auth.md](auth.md) §3.1): the admin's read fails with a 500 rather than hiding the client, so a lost key is noticed. Header declarations are shown to members, so a `value` template must not hold a secret.
- **Update:** `PATCH` changes only the fields it is given; `url`, `source` and `catalogId` cannot change (reinstall instead). Changing `headers` does not re-render stored header values: existing connections keep sending exactly their stored `secrets.headers` until someone connects again with values for the new declarations.
- **Delete:** `DELETE /connectors/:id` deletes the row and, in the same store call, its connections and their secrets. A missing connector, or one in another organization, is `not_found` for every route here.
- **Client:** `PUT /connectors/:id/client` replaces the pre-registered client. Its `issuer` must be an issuer identifier (an absolute https URL without query, fragment or userinfo; http only with `dangerouslyAllowPrivateNetwork`), else `validation` (`invalid_issuer`), and is stored as given, because the connect flow compares it with the discovered issuer as a string (ignoring one trailing slash, [auth.md](auth.md) §1.2). The client is encrypted with AAD `connector-client:<id>` ([auth.md](auth.md) §3.1); `DELETE` sets it to null. Neither touches existing connections, which keep the client they connected with ([auth.md](auth.md) §1.2).
