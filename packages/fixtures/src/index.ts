// Local servers for Plugboard tests and E2E (testing.md §2). Private; never published.

export type {
  AuthorizeDecision,
  AuthorizeHook,
  AuthorizeRequest,
  AuthServer,
  AuthServerOptions,
  PreregisteredClient,
  RegisteredClient,
  TokenRequestHook,
  TokenRequestRecord,
} from "./auth-server.ts";
export { followAuthorization, startAuthServer } from "./auth-server.ts";
export type {
  FixtureFile,
  FixtureRepo,
  GitHubFixture,
  GitHubRequest,
} from "./github.ts";
export { startGitHubFixture } from "./github.ts";
export type { FixtureTool, McpFixture, McpServerOptions, ToolCall } from "./mcp-server.ts";
export { defaultTools, startMcpServer } from "./mcp-server.ts";
export type {
  RegistryEntry,
  RegistryFixture,
  RegistryRequest,
  RegistryServer,
} from "./registry.ts";
export { startRegistryFixture } from "./registry.ts";
export type { TarEntry } from "./tar.ts";
export { tar, tarGz } from "./tar.ts";
export type { ZipEntry } from "./zip.ts";
export { ZIP_SYMLINK, zip } from "./zip.ts";
