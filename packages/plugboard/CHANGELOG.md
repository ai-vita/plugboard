# plugboard

## 0.1.0

### Minor Changes

- 2f0c672: The first release with an API: remote MCP connectors (OAuth and API keys, organization and personal connections, a policy per tool), Agent Skills, a TanStack AI harness plugin, an MCP gateway with personal access tokens, a Drizzle store for Postgres and MySQL, React hooks, and shadcn components. Start with the [quickstart](https://github.com/ai-vita/plugboard#quickstart).

### Patch Changes

- f5cd956: When an authorization server offers dynamic client registration but refuses it, connecting now fails with `client_registration_required` instead of `upstream_error`, so the connect button asks an admin for a client ID and secret.
