# Later and risks

## 1. Later

- Gateway: OAuth 2.1 authorization server ([gateway.md](gateway.md) §7); a discovery-tool surface (search, describe, call) when a user has many tools; skills over the gateway (MCP resources or a `load_skill` tool).
- Catalog: scheduled bulk checks and weekly updates; tool schema pinning and drift detection; audit storage and UI; usage statistics.
- Adapters for AI SDK and Mastra; SQLite and other ORMs; a CLI that generates tables; a key-rotation script.
- Skills that carry scripts calling connector tools in code mode, saved as reusable tools; a member turning off an organization skill for themselves.

## 2. Risks

- TanStack AI may build this layer itself. Plugboard complements it and contributes general OAuth fixes upstream.
- Vendor OAuth quirks are the main work. The official SDK plus fixture tests and owner checks against real vendors reduce it.
- The MCP spec still changes. Plugboard depends only on the SDK's public API.
- The curated catalog needs maintenance; the check script makes it cheap.
- For "one MCP URL for a team", standalone gateways (Coral, Metorial) are stronger. Plugboard's gateway stays a by-product entry.
- Credentials live in the host's database; key management is the host's responsibility. The docs say so plainly.
