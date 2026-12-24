// `plugboard(config)` validation (integration.md §3): zod checks, defaults, and the
// private-network rule of security.md §4.

import { z } from "zod";
import { strictCatalogEntrySchema } from "./catalog-entry.ts";
import type { PlugboardConfig, ResolvedConfig } from "./config.ts";
import { dbSkillFiles } from "./skill-files.ts";
import type { Store } from "./store.ts";
import type { SkillFiles } from "./types.ts";

export const DEFAULT_BASE_PATH = "/api/plugboard";
export const DEFAULT_APP_NAME = "Plugboard";
export const DEFAULT_REGISTRY_URL = "https://registry.modelcontextprotocol.io";
export const DEFAULT_SKILL_SEARCH_URL = "https://skills.sh";
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";
export const DEFAULT_GITHUB_CODELOAD_URL = "https://codeload.github.com";

/** Each secret needs at least 32 bytes (UTF-8), as createCrypto requires (auth.md §3.1). */
const MIN_SECRET_BYTES = 32;

const fn = <T>(name: string) =>
  z.custom<T>((v) => typeof v === "function", { message: `${name} must be a function` });

const hasMethods = (value: unknown, names: readonly string[]) =>
  typeof value === "object" &&
  value !== null &&
  names.every((n) => typeof (value as Record<string, unknown>)[n] === "function");

const STORE_NAMESPACES = ["connectors", "connections", "skills", "skillFiles", "tokens"] as const;
const storeSchema = z.custom<Store>(
  (v) =>
    hasMethods(v, ["purge", "transaction"]) &&
    STORE_NAMESPACES.every((n) => typeof (v as Record<string, unknown>)[n] === "object"),
  { message: "store must implement the Store interface (contracts.md §4)" },
);
const skillFilesSchema = z.custom<SkillFiles>(
  (v) => hasMethods(v, ["list", "read", "write", "delete"]),
  { message: "skillFiles must implement list, read, write and delete (skills.md §4)" },
);

const httpUrl = z.url({ protocol: /^https?$/ });
// Checked here as well as in createCrypto, so a bad secret fails at startup, not at first use.
const secret = z
  .string()
  .refine((v) => Buffer.byteLength(v, "utf8") >= MIN_SECRET_BYTES, {
    message: `each secret needs at least ${MIN_SECRET_BYTES} bytes`,
  })
  .refine((v) => v.isWellFormed(), { message: "each secret must be well-formed Unicode" });

const configSchema = z.strictObject({
  baseURL: httpUrl.refine((u) => new URL(u).origin === u, {
    message:
      "baseURL must be an origin such as https://app.example.com, with no path or trailing slash",
  }),
  basePath: z
    .string()
    .regex(/^(\/[A-Za-z0-9._~-]+)+$/, {
      message: 'basePath must start with "/" and have no trailing slash, query or fragment',
    })
    .default(DEFAULT_BASE_PATH),
  secret: z.union([secret, z.array(secret).min(1)]),
  store: storeSchema,
  getContext: fn<PlugboardConfig["getContext"]>("getContext"),
  authorize: fn<NonNullable<PlugboardConfig["authorize"]>>("authorize").optional(),
  appName: z.string().min(1).default(DEFAULT_APP_NAME),
  connectUrl: fn<NonNullable<PlugboardConfig["connectUrl"]>>("connectUrl").optional(),
  catalog: z
    .strictObject({
      add: z.array(strictCatalogEntrySchema).optional(),
      // Each override is a partial entry; loadCatalog checks the merged entry (catalog.md §1).
      override: z.record(z.string(), z.looseObject({})).optional(),
      disable: z.array(z.string()).optional(),
    })
    .optional(),
  clients: z
    .record(
      z.string().min(1),
      z.strictObject({ clientId: z.string().min(1), clientSecret: z.string().min(1).optional() }),
    )
    .optional(),
  connectionModes: z
    .strictObject({ shared: z.boolean().default(true), personal: z.boolean().default(true) })
    .default({ shared: true, personal: true })
    .refine((m) => m.shared || m.personal, {
      message: "connectionModes must allow shared or personal connections",
    }),
  registry: z
    .strictObject({
      enabled: z.boolean().default(true),
      url: httpUrl.default(DEFAULT_REGISTRY_URL),
    })
    .default({ enabled: true, url: DEFAULT_REGISTRY_URL }),
  skillFiles: skillFilesSchema.optional(),
  skillSearch: z
    .strictObject({
      enabled: z.boolean().default(true),
      url: httpUrl.default(DEFAULT_SKILL_SEARCH_URL),
    })
    .default({ enabled: true, url: DEFAULT_SKILL_SEARCH_URL }),
  github: z
    .strictObject({
      token: z.string().min(1).optional(),
      apiUrl: httpUrl.default(DEFAULT_GITHUB_API_URL),
      codeloadUrl: httpUrl.default(DEFAULT_GITHUB_CODELOAD_URL),
    })
    .default({ apiUrl: DEFAULT_GITHUB_API_URL, codeloadUrl: DEFAULT_GITHUB_CODELOAD_URL }),
  onToolCall: fn<NonNullable<PlugboardConfig["onToolCall"]>>("onToolCall").optional(),
  dangerouslyAllowPrivateNetwork: z.boolean().default(false),
});

/** Thrown by `plugboard()` for an invalid config; `issues` are zod's. */
export class PlugboardConfigError extends Error {
  override readonly name = "PlugboardConfigError";
  readonly issues: z.core.$ZodIssue[];

  constructor(issues: z.core.$ZodIssue[]) {
    super(`Invalid Plugboard config:\n${z.prettifyError({ issues } as z.ZodError)}`);
    this.issues = issues;
  }
}

/**
 * Validates the config and applies every default. Throws `PlugboardConfigError` on invalid input,
 * and when `dangerouslyAllowPrivateNetwork` is set in production without `PLUGBOARD_E2E=1`.
 */
export function resolveConfig(
  config: PlugboardConfig,
  env: Record<string, string | undefined> = process.env,
): ResolvedConfig {
  const parsed = configSchema.safeParse(config);
  if (!parsed.success) throw new PlugboardConfigError(parsed.error.issues);
  const { secret: secrets, skillFiles, ...rest } = parsed.data;

  if (
    rest.dangerouslyAllowPrivateNetwork &&
    env.NODE_ENV === "production" &&
    env.PLUGBOARD_E2E !== "1"
  ) {
    throw new PlugboardConfigError([
      {
        code: "custom",
        path: ["dangerouslyAllowPrivateNetwork"],
        message:
          'dangerouslyAllowPrivateNetwork is for tests only and cannot be set while NODE_ENV is "production" (security.md §4)',
        input: true,
      },
    ]);
  }

  return {
    ...rest,
    secrets: typeof secrets === "string" ? [secrets] : secrets,
    skillFiles: skillFiles ?? dbSkillFiles(rest.store),
  };
}
