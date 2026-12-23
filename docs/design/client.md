# Client: hooks and UI registry

## 1. Hooks (`plugboard/react`)

- `PlugboardProvider({ basePath?, fetch?, navigate? })` and a small fetch client with typed errors (`PlugboardClientError` with `code`, `status` and `details`). Codes are the server's ([contracts.md](contracts.md) §2), plus `network_error` (no response) and `http_error` (a response that is not a Plugboard error body, or a redirect URL that is not http(s)). `fetch` and `navigate` default to `globalThis.fetch` and `window.location.assign`; tests and hosts with their own fetch wrapper replace them. `usePlugboardClient()` gives the client for calls the hooks do not cover. The bundle imports only types from the core and starts with `"use client"`, so React Server Components frameworks treat it as client code.
- No data-fetching dependency: a small cache built on `useSyncExternalStore`, keyed by route (the GET path with its query string, relative to `basePath`), with invalidation after mutations. Hooks under one provider share it and a key loads once for all of them; a failed load is tried again when the key is next used, and a key no component has shown for five minutes is dropped. Queries return `{ data, error, isLoading, isFetching, refetch }`; a reload keeps showing the previous data, and an invalidation drops the answer of a request it superseded. Every connector mutation invalidates the connector list and everything under `/connectors/:id` (the connector, its tools); invalidated keys a component shows load again at once, the others when next used. Mutation hooks return promise-returning functions plus `isPending`, the last `error`, and `reset`.
- Connector hooks: `useCatalog(q?)`, `useRegistrySearch(q, cursor?)` (one page; null `q` searches nothing yet), `useConnectors()`, `useConnector(id)` (no request without an id), `useConnectorTools(id)` (with `refresh()`, which asks the server with `?refresh=1`), `useConnectorMutations()` (create, update, delete, set and delete client, set policy, update connection, disconnect), `useConnect()` (calls connect with `returnTo` defaulting to the current path and query, without the hash because the callback appends its own query parameters; on `redirect`, navigates the window, only to an http(s) URL; on return, reads and clears the `plugboard`, `connector` and `code` query parameters with `history.replaceState` and reports the result, shared by every `useConnect` under the provider; a new connect clears the last result). A host page should not use `connector` or `code` as its own query parameters, since the return removes them, and a client router that keeps its own copy of the location may still show them until it next navigates.
- Skill hooks: `useSkills()`, `useSkill(id)`, `useSkillSearch(q)`, `useSkillMutations()`.
- Token hooks: `useAccessTokens()` with create and delete.

## 2. UI registry

Components ship as a shadcn registry (`registry/registry.json`, built with `shadcn build` into `registry/public/r/*.json`; the scaffold lists every item below with a placeholder file from the start, so UI issues only replace their own files), installed with `npx shadcn add <url>`, so they become host code and follow the host's styles. Items:

- `plugboard-connector-catalog`: curated list, registry search with an "Unverified" badge, custom URL form.
- `plugboard-connector-detail`: status of the shared and personal connections, connect and disconnect, API-key form from `headers_required`, client ID form from `client_registration_required`, tool list with a three-tier policy control per tool and a connector default, the gateway Ask setting.
- `plugboard-connect-button`.
- `plugboard-skill-list`, `plugboard-skill-install` (GitHub and search), `plugboard-skill-upload`, `plugboard-skill-editor` (file tree and text editor), update check.
- `plugboard-access-tokens`: list, create (shows the token once with copy buttons for the Claude Code command and a Cursor `mcp.json` snippet), delete.

Components receive data only through the hooks and never call `fetch` themselves.
