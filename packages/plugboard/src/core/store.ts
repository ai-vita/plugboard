// The only way the core reaches storage (contracts.md §4). Every method of a table that has an
// `orgId` is scoped by it, so a bug cannot read another organization's rows. Patches change only
// the keys their types allow; a store ignores any other key, even in a cast object. List order
// is not part of the contract.

import { PlugboardError } from "./errors.ts";
import type {
  AccessToken,
  Connection,
  ConnectionPatch,
  Connector,
  ConnectorPatch,
  NewAccessToken,
  NewConnection,
  NewConnector,
  NewSkill,
  Skill,
  SkillPatch,
  SkillRef,
} from "./types.ts";

export interface Store {
  connectors: {
    list(orgId: string): Promise<Connector[]>;
    get(orgId: string, id: string): Promise<Connector | null>;
    /** `conflict { field: "slug" }` when (orgId, slug) is taken. */
    create(row: NewConnector): Promise<Connector>;
    /** `not_found` when missing in the org; `conflict { field: "slug" }` on a taken slug. */
    update(orgId: string, id: string, patch: ConnectorPatch): Promise<Connector>;
    /** Also deletes its connections. Missing rows are ignored. */
    delete(orgId: string, id: string): Promise<void>;
  };
  connections: {
    listByConnector(orgId: string, connectorId: string): Promise<Connection[]>;
    /** Shared connections plus this user's personal ones; null = shared only. */
    listForUser(orgId: string, userId: string | null): Promise<Connection[]>;
    get(orgId: string, id: string): Promise<Connection | null>;
    find(
      orgId: string,
      connectorId: string,
      ownerUserId: string | null,
    ): Promise<Connection | null>;
    /**
     * Creates the row for (connectorId, ownerUserId), or returns the existing one unchanged,
     * keeping its status and secrets. `not_found` unless the connector is in `row.orgId`.
     */
    upsertPending(row: NewConnection): Promise<Connection>;
    /**
     * Applies the patch and increments `version`, atomically in every implementation. With
     * `expectedVersion`, only when the stored version equals it: null means a version mismatch.
     * `not_found` when missing in the org. `credentialsVersion` changes only when the patch
     * sets it.
     */
    update(
      orgId: string,
      id: string,
      patch: ConnectionPatch,
      expectedVersion?: number,
    ): Promise<Connection | null>;
    delete(orgId: string, id: string): Promise<void>;
  };
  skills: {
    /** Organization skills plus this user's personal skills; null = organization only. */
    list(orgId: string, userId: string | null): Promise<Skill[]>;
    get(orgId: string, id: string): Promise<Skill | null>;
    /** `conflict { field: "name" }` when (orgId, owner, name) is taken. */
    create(row: NewSkill): Promise<Skill>;
    /**
     * `not_found` when missing in the org; `conflict { field: "name" }` on a taken name. With
     * `expectedRevision`, only when the stored revision equals it, atomically in every
     * implementation: otherwise nothing changes and it throws `conflict` without a `field`,
     * whatever else is wrong with the patch.
     */
    update(orgId: string, id: string, patch: SkillPatch, expectedRevision?: number): Promise<Skill>;
    /** Deletes the row only; files go through `SkillFiles.delete` (skills.md §4). */
    delete(orgId: string, id: string): Promise<void>;
  };
  /** Backs the default `SkillFiles` (skills.md §4). */
  skillFiles: {
    list(skillId: string): Promise<{ path: string; size: number }[]>;
    read(skillId: string, path: string): Promise<Uint8Array | null>;
    /** Creates or replaces the file. */
    write(skillId: string, path: string, content: Uint8Array): Promise<void>;
    /** No path = all files of the skill. */
    delete(skillId: string, path?: string): Promise<void>;
  };
  tokens: {
    list(orgId: string, userId: string): Promise<AccessToken[]>;
    /** `conflict { field: "tokenHash" }` on a duplicate hash. */
    create(row: NewAccessToken): Promise<AccessToken>;
    /** Not scoped: the gateway finds the org from the token (gateway.md §2). */
    findByHash(hash: string): Promise<AccessToken | null>;
    /** Sets `lastUsedAt`. */
    touch(id: string, at: Date): Promise<void>;
    delete(orgId: string, userId: string, id: string): Promise<void>;
  };
  /**
   * In one transaction, deletes what integration.md §7 lists for the target and returns a ref
   * for every deleted skill, so the caller can purge `SkillFiles`. Skill files themselves are
   * not deleted here. A target with neither id, or with an empty one, is a `validation` error.
   */
  purge(target: { orgId?: string; userId?: string }): Promise<{ skills: SkillRef[] }>;
  /**
   * Runs `fn` with a store whose writes commit together, or not at all when `fn` throws. Inside
   * `fn`, use the store it receives. A nested `transaction` call on that store rolls back only
   * its own writes when it throws, like a savepoint.
   */
  transaction<T>(fn: (store: Store) => Promise<T>): Promise<T>;
}

/** `""` for shared or organization rows, else the owner's user id (data-model.md). */
export function ownerKey(ownerUserId: string | null): string {
  return ownerUserId ?? "";
}

export function skillRef(skill: Skill): SkillRef {
  return { id: skill.id, orgId: skill.orgId, ownerUserId: skill.ownerUserId, name: skill.name };
}

/** What `skills.update` throws when `expectedRevision` is not the stored one. */
export function staleSkill(): PlugboardError<"conflict"> {
  return new PlugboardError("conflict", "The skill changed meanwhile; try again");
}
