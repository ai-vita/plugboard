// Configuration and the `caps` object (integration.md §3). `plugboard(config)` (#2) validates
// the config and returns `Caps`.

import type { Api } from "./api.ts";
import type { Store } from "./store.ts";
import type {
  Action,
  CatalogEntry,
  Context,
  McpClient,
  ResourceRef,
  Runtime,
  RuntimeConnection,
  SkillFiles,
  ToolCallEvent,
} from "./types.ts";

export interface PlugboardConfig {
  /** Origin of the host app, no trailing slash. */
  baseURL: string;
  /** Default "/api/plugboard". */
  basePath?: string;
  /** First = current key; the rest = previous keys still accepted for decryption (auth.md §3.1). */
  secret: string | string[];
  store: Store;
  getContext(req: Request): Promise<Context | null>;
  /** Replaces the role check of integration.md §5; the "own only" rule still applies. */
  authorize?(ctx: Context, action: Action, resource?: ResourceRef): boolean | Promise<boolean>;
  /** CIMD client_name and MCP client name; default "Plugboard". */
  appName?: string;
  /** Host page where a user connects; used in auth-required errors. */
  connectUrl?(connector: { id: string; slug: string }): string;
  catalog?: {
    /** The host's own entries. */
    add?: CatalogEntry[];
    override?: Record<string, Partial<CatalogEntry>>;
    /** Curated entry ids to hide. */
    disable?: string[];
  };
  /** Pre-registered OAuth clients by issuer. */
  clients?: Record<string, { clientId: string; clientSecret?: string }>;
  /** Which connections members can make. Default both true. */
  connectionModes?: { shared?: boolean; personal?: boolean };
  /** Default enabled, https://registry.modelcontextprotocol.io. */
  registry?: { enabled?: boolean; url?: string };
  /** Default: the database implementation (skills.md §4). */
  skillFiles?: SkillFiles;
  /** Skill search on skills.sh (skills.md §3). Default enabled, https://skills.sh. */
  skillSearch?: { enabled?: boolean; url?: string };
  /** URLs default to https://api.github.com and https://codeload.github.com. */
  github?: { token?: string; apiUrl?: string; codeloadUrl?: string };
  /** runtime.md §4. */
  onToolCall?(event: ToolCallEvent): void | Promise<void>;
  /**
   * Tests only. plugboard() throws if true while NODE_ENV === "production", unless
   * PLUGBOARD_E2E === "1" (security.md §4).
   */
  dangerouslyAllowPrivateNetwork?: boolean;
}

/** The config with every default applied, for modules and adapters. */
export interface ResolvedConfig
  extends Omit<
    PlugboardConfig,
    | "basePath"
    | "secret"
    | "appName"
    | "connectionModes"
    | "registry"
    | "skillFiles"
    | "skillSearch"
    | "github"
    | "dangerouslyAllowPrivateNetwork"
  > {
  basePath: string;
  /** Always an array, current key first. */
  secrets: string[];
  appName: string;
  connectionModes: { shared: boolean; personal: boolean };
  registry: { enabled: boolean; url: string };
  skillFiles: SkillFiles;
  skillSearch: { enabled: boolean; url: string };
  github: { token?: string; apiUrl: string; codeloadUrl: string };
  dangerouslyAllowPrivateNetwork: boolean;
}

export type RequestHandler = (req: Request) => Promise<Response>;

export interface Caps {
  handler: RequestHandler;
  /** All equal to handler, for Next.js route exports. */
  handlers: {
    GET: RequestHandler;
    POST: RequestHandler;
    PUT: RequestHandler;
    PATCH: RequestHandler;
    DELETE: RequestHandler;
  };
  /** http-api.md §2. */
  api: Api;
  /** runtime.md §1. */
  runtime(input: { orgId: string; userId?: string | null }): Promise<Runtime>;
  /** runtime.md §1. */
  connect(conn: RuntimeConnection): Promise<McpClient>;
  /** For adapters. */
  config: ResolvedConfig;
}
