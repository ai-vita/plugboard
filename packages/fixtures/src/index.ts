// Local servers for Plugboard tests and E2E (testing.md §2). Private; never published.

export type {
  AuthorizeDecision,
  AuthorizeHook,
  AuthorizeRequest,
  AuthServer,
  AuthServerOptions,
  PreregisteredClient,
  RegisteredClient,
  TokenRequestRecord,
} from "./auth-server.ts";
export { followAuthorization, startAuthServer } from "./auth-server.ts";
export type { FixtureTool, McpFixture, McpServerOptions, ToolCall } from "./mcp-server.ts";
export { defaultTools, startMcpServer } from "./mcp-server.ts";
