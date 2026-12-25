// zod schemas for the shared types and the HTTP API's request and response bodies. Each
// schema of a contracts.md type is annotated with that type, so the two cannot drift apart.

import { z } from "zod";
import { noProtoKey, policyToolNameSchema } from "./policy-tool-names.ts";
import { SLUG_PATTERN } from "./tool-names.ts";
import type {
  AuthType,
  CatalogEntry,
  ConnectionScope,
  ConnectionStatus,
  ConnectorSource,
  HeaderDecl,
  Policy,
  Sharing,
  SkillSource,
  Tier,
  ToolDef,
} from "./types.ts";
import type {
  ConnectionView,
  ConnectorView,
  RegistryResult,
  SkillView,
  TokenView,
} from "./views.ts";

// ---------------------------------------------------------------------------
// Domain types

export const tierSchema: z.ZodType<Tier> = z.enum(["allow", "ask", "block"]);
export const sharingSchema: z.ZodType<Sharing> = z.enum(["shared", "personal", "both"]);
export const connectionScopeSchema: z.ZodType<ConnectionScope> = z.enum(["shared", "personal"]);
export const skillScopeSchema = z.enum(["org", "personal"]);
export const connectionStatusSchema: z.ZodType<ConnectionStatus> = z.enum([
  "pending",
  "active",
  "needs_reauth",
]);
export const authTypeSchema: z.ZodType<AuthType> = z.enum(["none", "headers", "oauth"]);
export const connectorSourceSchema: z.ZodType<ConnectorSource> = z.enum([
  "curated",
  "registry",
  "custom",
]);
export const slugSchema = z.string().regex(SLUG_PATTERN);

export const policySchema: z.ZodType<Policy> = z.strictObject({
  default: tierSchema.optional(),
  tools: noProtoKey.pipe(z.record(policyToolNameSchema, tierSchema)).optional(),
  gatewayAsk: z.enum(["list", "hide"]).optional(),
});

export const headerDeclSchema: z.ZodType<HeaderDecl> = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
  value: z.string().optional(),
  variables: z
    .record(
      z.string(),
      z.object({
        description: z.string().optional(),
        isRequired: z.boolean().optional(),
        isSecret: z.boolean().optional(),
        default: z.string().optional(),
      }),
    )
    .optional(),
});

export const catalogEntrySchema: z.ZodType<CatalogEntry> = z.object({
  id: slugSchema,
  title: z.string().min(1),
  description: z.string(),
  // http only reaches the checked fetch with dangerouslyAllowPrivateNetwork (security.md §1),
  // which the fixture entries of tests use.
  url: z.url({ protocol: /^https?$/ }),
  iconUrl: z.string().optional(),
  homepage: z.string().optional(),
  auth: authTypeSchema,
  headers: z.array(headerDeclSchema).optional(),
  requiresPreregisteredClient: z.boolean().optional(),
  sharing: sharingSchema.optional(),
  tags: z.array(z.string()).optional(),
});

export const toolDefSchema: z.ZodType<ToolDef> = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z
    .object({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
      idempotentHint: z.boolean().optional(),
      openWorldHint: z.boolean().optional(),
      title: z.string().optional(),
    })
    .optional(),
});

export const skillSourceSchema: z.ZodType<SkillSource> = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("github"),
    repo: z.string(),
    path: z.string(),
    ref: z.string(),
    commit: z.string(),
  }),
  z.object({ type: z.literal("upload") }),
  z.object({ type: z.literal("authored") }),
]);

// ---------------------------------------------------------------------------
// Views (contracts.md §1.1)

const isoDate = z.iso.datetime({ offset: true });

export const connectionViewSchema: z.ZodType<ConnectionView> = z.object({
  id: z.string(),
  scope: connectionScopeSchema,
  status: connectionStatusSchema,
  authType: authTypeSchema.nullable(),
  accountLabel: z.string().nullable(),
  expiresAt: isoDate.nullable(),
  updatedAt: isoDate,
});

export const connectorViewSchema: z.ZodType<ConnectorView> = z.object({
  id: z.string(),
  slug: slugSchema,
  title: z.string(),
  description: z.string().nullable(),
  iconUrl: z.string().nullable(),
  source: connectorSourceSchema,
  catalogId: z.string().nullable(),
  url: z.string(),
  sharing: sharingSchema,
  enabled: z.boolean(),
  headers: z.array(headerDeclSchema).nullable(),
  policy: policySchema,
  client: z.object({ issuer: z.string(), clientId: z.string() }).nullable(),
  shared: connectionViewSchema.nullable(),
  personal: connectionViewSchema.nullable(),
  toolsFetchedAt: isoDate.nullable(),
});

export const registryResultSchema: z.ZodType<RegistryResult> = z.object({
  name: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  url: z.string(),
  headers: z.array(headerDeclSchema).nullable(),
  repositoryUrl: z.string().nullable(),
  verified: z.literal(false),
});

export const skillViewSchema: z.ZodType<SkillView> = z.object({
  id: z.string(),
  scope: skillScopeSchema,
  name: z.string(),
  description: z.string(),
  source: skillSourceSchema,
  revision: z.number().int(),
  sizeBytes: z.number().int(),
  enabled: z.boolean(),
  updatedAt: isoDate,
});

export const tokenViewSchema: z.ZodType<TokenView> = z.object({
  id: z.string(),
  name: z.string(),
  tokenPrefix: z.string(),
  expiresAt: isoDate.nullable(),
  lastUsedAt: isoDate.nullable(),
  createdAt: isoDate,
});

// ---------------------------------------------------------------------------
// Inputs and outputs of the routes (http-api.md §1)

export const idParams = z.object({ id: z.string().min(1) });
export const fileParams = z.object({ id: z.string().min(1), path: z.string().min(1) });

export const catalogListQuery = z.object({ q: z.string().optional() });
export const catalogListOutput = z.object({ items: z.array(catalogEntrySchema) });

export const registrySearchQuery = z.object({
  q: z.string().optional(),
  cursor: z.string().optional(),
});
export const registrySearchOutput = z.object({
  items: z.array(registryResultSchema),
  nextCursor: z.string().nullable(),
});

export const connectorListOutput = z.object({ items: z.array(connectorViewSchema) });

export const createConnectorBody = z.union([
  z.strictObject({ catalogId: z.string().min(1) }),
  z.strictObject({ registry: registryResultSchema }),
  z.strictObject({
    url: z.url({ protocol: /^https?$/ }),
    title: z.string().min(1).max(255),
    slug: slugSchema.optional(),
    headers: z.array(headerDeclSchema).optional(),
    sharing: sharingSchema.optional(),
  }),
]);

export const updateConnectorBody = z.strictObject({
  title: z.string().min(1).max(255).optional(),
  slug: slugSchema.optional(),
  description: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  sharing: sharingSchema.optional(),
  headers: z.array(headerDeclSchema).nullable().optional(),
});

export const setClientBody = z.strictObject({
  issuer: z.string().min(1),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1).optional(),
});

/** `?refresh=1` becomes `refresh: true`, the `caps.api.connections.tools` input. */
export const toolsQuery = z.object({
  refresh: z
    .enum(["0", "1"])
    .optional()
    .transform((v) => v === "1"),
});
export const toolsOutput = z.object({
  tools: z.array(z.intersection(toolDefSchema, z.object({ tier: tierSchema }))),
  fetchedAt: isoDate.nullable(),
});

export const connectBody = z.strictObject({
  scope: connectionScopeSchema,
  returnTo: z.string().optional(),
  headerValues: z.record(z.string(), z.string()).optional(),
});
export const connectOutput = z.discriminatedUnion("status", [
  z.object({ status: z.literal("connected") }),
  z.object({ status: z.literal("redirect"), url: z.string() }),
]);
/**
 * What `caps.api.connections.connect` returns: the HTTP output plus, with a redirect, the flow
 * cookie's `Set-Cookie` value (auth.md §1.3) for host server code that starts a flow itself. The
 * HTTP route sends it as a header, never in JSON.
 */
export const connectApiOutput = z.discriminatedUnion("status", [
  z.object({ status: z.literal("connected") }),
  z.object({ status: z.literal("redirect"), url: z.string(), setCookie: z.string() }),
]);

/** The account label a user gives a connection: trimmed, and null when blank (connections.md §4). */
export const accountLabelSchema = z
  .string()
  .trim()
  .max(255)
  .refine((label) => !label.includes("\u0000"), { message: "A label must not contain NUL" })
  .transform((label) => label || null)
  .nullable();
export const updateConnectionBody = z.strictObject({
  scope: connectionScopeSchema,
  accountLabel: accountLabelSchema,
});
export const deleteConnectionQuery = z.object({ scope: connectionScopeSchema });

export const oauthCallbackQuery = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  iss: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});
/** The CIMD document (auth.md §1.2); its fields are the OAuth client metadata. */
export const clientMetadataDocument = z.record(z.string(), z.unknown());

export const skillListOutput = z.object({ items: z.array(skillViewSchema) });
export const skillSearchQuery = z.object({ q: z.string() });
export const skillSearchOutput = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      repo: z.string(),
      /** The skill's name on skills.sh; `POST /skills/install` takes it with `repo`. */
      skill: z.string(),
      installs: z.number().optional(),
    }),
  ),
});
export const createSkillBody = z.strictObject({
  scope: skillScopeSchema,
  files: z.array(z.object({ path: z.string().min(1), content: z.string() })).min(1),
});
export const installSkillBody = z.union([
  z.strictObject({
    scope: skillScopeSchema,
    /** `owner/name`, each part `^[A-Za-z0-9_.-]{1,100}$` (skills.md §3). */
    repo: z.string().regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/),
    path: z.string().optional(),
    /** Instead of `path`: the skill's name, as `GET /skills/search` returns it. */
    skill: z.string().min(1).max(200).optional(),
    ref: z.string().optional(),
  }),
  z.strictObject({ scope: skillScopeSchema, url: z.url({ protocol: /^https$/ }) }),
]);
/** Multipart fields of `POST /skills/upload`; `file` is the zip's bytes. */
export const uploadSkillInput = z.object({
  scope: skillScopeSchema,
  file: z.instanceof(Uint8Array),
});
export const skillDetailOutput = z.intersection(
  skillViewSchema,
  z.object({ files: z.array(z.object({ path: z.string(), size: z.number().int() })) }),
);
/** `?revision=5` becomes `revision: 5`: write only when the skill still has that revision. */
export const writeSkillFileQuery = z.object({
  revision: z
    .string()
    .regex(/^\d{1,10}$/, { message: "must be a revision number" })
    .transform(Number)
    .optional(),
});
export const updateSkillBody = z.strictObject({ enabled: z.boolean() });
export const skillUpdateCheckOutput = z.object({
  current: z.string(),
  latest: z.string(),
  updateAvailable: z.boolean(),
});

export const tokenListOutput = z.object({ items: z.array(tokenViewSchema) });
export const createTokenBody = z.strictObject({
  name: z.string().min(1).max(255),
  expiresInDays: z.number().int().positive().max(3650).optional(),
});
export const createTokenOutput = z.intersection(tokenViewSchema, z.object({ token: z.string() }));
