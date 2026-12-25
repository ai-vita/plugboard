# References and licensing

## 1. References

- Hail research branch: `explorations/capability-plane/connectors.md`, `connector-reuse.md` (2026-11-30).
- Vita: `packages/skills`, `packages/integrations/src/encryption.ts`, `docs/workspace/migration.md` (decision M4).
- MCP spec 2026-07-28, client registration: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration
- MCP registry, remote servers: https://modelcontextprotocol.io/registry/remote-servers
- Agent Skills specification: https://agentskills.io/specification
- TanStack AI: `@tanstack/ai-mcp` 1.5.2, `@tanstack/ai-skills` 1.0.9, `@tanstack/ai-harness` 0.10.0. MCP TypeScript SDK `@modelcontextprotocol/client` 2.6.0.
- Mastra MCP auth: https://mastra.ai/docs/guides/mcp-authentication-authorization
- mcp-use auth: https://docs.mcp-use.com/typescript/client/authentication
- Metorial: https://github.com/metorial/metorial
- Open Connector: https://github.com/oomol-lab/open-connector
- Coral: https://github.com/withcoral/coral
- Executor: https://github.com/UsefulSoftwareCo/executor
- LibreChat: https://github.com/danny-avila/LibreChat

## 2. Licensing rules for contributors

- **Kortix CompanyOS** (Elastic License 2.0): read for design only; never copy code or data.
- **Open Connector** (modified Apache 2.0 since v1.9.5): read for design only. Code may be taken only from v1.9.4 or earlier (plain Apache 2.0), with its notice.
- **Coral**: the core is Apache 2.0; never copy from its `ee/` directory (commercial).
- **Executor** (MIT): the files listed in [security.md](security.md) §2 may be vendored with the MIT notice; nothing else is copied.
- **LibreChat** (MIT): may be read and adapted with notice.
- Vendored or adapted code is listed in `THIRD_PARTY_NOTICES.md`.
