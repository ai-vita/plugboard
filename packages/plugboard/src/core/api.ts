// `caps.api` (http-api.md §2): one function per route, with an explicit context. Route
// handlers are thin wrappers over these, so each module implements an operation once.

import type { z } from "zod";
import type * as s from "./schemas.ts";
import type { ConnectionScope, Context, Policy } from "./types.ts";
import type { ConnectionView, ConnectorView, SkillView } from "./views.ts";

type Id = { id: string };
type SkillScope = z.infer<typeof s.skillScopeSchema>;

export interface Api {
  catalog: {
    list(
      ctx: Context,
      input?: z.infer<typeof s.catalogListQuery>,
    ): Promise<z.infer<typeof s.catalogListOutput>>;
  };
  registry: {
    search(
      ctx: Context,
      input?: z.infer<typeof s.registrySearchQuery>,
    ): Promise<z.infer<typeof s.registrySearchOutput>>;
  };
  connectors: {
    list(ctx: Context): Promise<z.infer<typeof s.connectorListOutput>>;
    create(ctx: Context, input: z.infer<typeof s.createConnectorBody>): Promise<ConnectorView>;
    get(ctx: Context, input: Id): Promise<ConnectorView>;
    update(ctx: Context, input: Id & z.infer<typeof s.updateConnectorBody>): Promise<ConnectorView>;
    delete(ctx: Context, input: Id): Promise<void>;
    setClient(ctx: Context, input: Id & z.infer<typeof s.setClientBody>): Promise<void>;
    deleteClient(ctx: Context, input: Id): Promise<void>;
    setPolicy(ctx: Context, input: Id & { policy: Policy }): Promise<Policy>;
  };
  connections: {
    connect(
      ctx: Context,
      input: Id & z.infer<typeof s.connectBody>,
    ): Promise<z.infer<typeof s.connectApiOutput>>;
    tools(ctx: Context, input: Id & { refresh?: boolean }): Promise<z.infer<typeof s.toolsOutput>>;
    update(
      ctx: Context,
      input: Id & z.infer<typeof s.updateConnectionBody>,
    ): Promise<ConnectionView>;
    delete(ctx: Context, input: Id & { scope: ConnectionScope }): Promise<void>;
  };
  skills: {
    list(ctx: Context): Promise<z.infer<typeof s.skillListOutput>>;
    create(ctx: Context, input: z.infer<typeof s.createSkillBody>): Promise<SkillView>;
    get(ctx: Context, input: Id): Promise<z.infer<typeof s.skillDetailOutput>>;
    /** null when the file does not exist. */
    readFile(ctx: Context, input: Id & { path: string }): Promise<Uint8Array | null>;
    /** With `revision`, `conflict` when the skill no longer has it. */
    writeFile(
      ctx: Context,
      input: Id & { path: string; content: Uint8Array } & z.infer<typeof s.writeSkillFileQuery>,
    ): Promise<void>;
    deleteFile(ctx: Context, input: Id & { path: string }): Promise<void>;
    update(ctx: Context, input: Id & z.infer<typeof s.updateSkillBody>): Promise<SkillView>;
    delete(ctx: Context, input: Id): Promise<void>;
    search(
      ctx: Context,
      input: z.infer<typeof s.skillSearchQuery>,
    ): Promise<z.infer<typeof s.skillSearchOutput>>;
    install(ctx: Context, input: z.infer<typeof s.installSkillBody>): Promise<SkillView>;
    upload(ctx: Context, input: { scope: SkillScope; file: Uint8Array }): Promise<SkillView>;
    checkUpdate(ctx: Context, input: Id): Promise<z.infer<typeof s.skillUpdateCheckOutput>>;
    applyUpdate(ctx: Context, input: Id): Promise<SkillView>;
  };
  tokens: {
    list(ctx: Context): Promise<z.infer<typeof s.tokenListOutput>>;
    create(
      ctx: Context,
      input: z.infer<typeof s.createTokenBody>,
    ): Promise<z.infer<typeof s.createTokenOutput>>;
    delete(ctx: Context, input: Id): Promise<void>;
  };
  /** Takes no context (integration.md §7). */
  purge(target: { orgId?: string; userId?: string }): Promise<void>;
}
