// `plugboard/react`: React hooks over the HTTP API (client.md §1). Components of the UI
// registry (client.md §2) read data only through these hooks.

export type { AuthRequiredDetails, ErrorCode, ErrorDetailsMap } from "../core/errors.ts";
export type {
  AuthType,
  CatalogEntry,
  ConnectionScope,
  ConnectionStatus,
  HeaderDecl,
  Policy,
  Sharing,
  Tier,
  ToolDef,
} from "../core/types.ts";
export type {
  ConnectionView,
  ConnectorView,
  RegistryResult,
  SkillView,
  TokenView,
} from "../core/views.ts";
export type { QueryState } from "./cache.ts";
export {
  describeError,
  isPlugboardClientError,
  type PlugboardClient,
  PlugboardClientError,
  type PlugboardClientErrorCode,
  type PlugboardClientErrorDetails,
  type Query,
  type RequestOptions,
} from "./client.ts";
export { type ConnectResult, describeConnectError } from "./connect-return.ts";
export {
  type ConnectOptions,
  type ConnectorMutations,
  type ConnectorTool,
  type ConnectorTools,
  type ConnectorToolsResult,
  type CreateConnectorInput,
  type RegistrySearchPage,
  type SetClientInput,
  type UpdateConnectionInput,
  type UpdateConnectorInput,
  type UseConnect,
  useCatalog,
  useConnect,
  useConnector,
  useConnectorMutations,
  useConnectors,
  useConnectorTools,
  useRegistrySearch,
} from "./connectors.ts";
export { PlugboardProvider, type PlugboardProviderProps, usePlugboardClient } from "./provider.tsx";
export type { MutationState, QueryResult } from "./query.ts";
export type { SkillFileContent } from "./skill-file.ts";
export {
  type CreateSkillInput,
  type InstallSkillInput,
  type SkillDetail,
  type SkillMutations,
  type SkillScope,
  type SkillSearchResult,
  type SkillUpdateCheck,
  type UploadSkillInput,
  useSkill,
  useSkillFile,
  useSkillMutations,
  useSkillSearch,
  useSkills,
  type WriteSkillFileOptions,
} from "./skills.ts";
export {
  type AccessTokens,
  type CreateAccessTokenInput,
  type CreatedAccessToken,
  useAccessTokens,
} from "./tokens.ts";
