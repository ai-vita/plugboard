# Client: hooks and UI registry

## 1. Hooks (`plugboard/react`)

- `PlugboardProvider({ basePath? })` and a small fetch client with typed errors (`PlugboardClientError` with `code` and `details`).
- No data-fetching dependency: a small cache built on `useSyncExternalStore`, keyed by route, with invalidation after mutations.
- Connector hooks: `useCatalog(q)`, `useRegistrySearch(q)`, `useConnectors()`, `useConnector(id)`, `useConnectorTools(id)`, `useConnectorMutations()` (create, update, delete, set client, set policy), `useConnect()` (calls connect; on `redirect`, navigates the window; on return, reads and clears the `plugboard` query parameters and reports the result).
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
