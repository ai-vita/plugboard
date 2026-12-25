// In-memory Store for unit tests (contracts.md §4). Not for production: data lives in one
// process. Every read-compare-write runs synchronously, so compare-and-swap is atomic.
// Transactions run one at a time and roll back by restoring a snapshot. While one runs, calls
// on the outer store wait for it to end, so they neither see its uncommitted writes nor get
// lost when it rolls back; inside the transaction, use the store it receives (calling the
// outer store there waits forever). A nested transaction rolls back on its own, like a
// savepoint.

import { PlugboardError } from "./errors.ts";
import { newId } from "./ids.ts";
import { ownerKey, type Store, skillRef, staleSkill } from "./store.ts";
import type {
  AccessToken,
  Connection,
  ConnectionPatch,
  Connector,
  ConnectorPatch,
  Skill,
  SkillPatch,
  SkillRef,
} from "./types.ts";

interface State {
  connectors: Map<string, Connector>;
  connections: Map<string, Connection>;
  skills: Map<string, Skill>;
  /** Keyed by skill id, then path. */
  skillFiles: Map<string, Map<string, { content: Uint8Array; createdAt: Date; updatedAt: Date }>>;
  tokens: Map<string, AccessToken>;
}

const copy = <T>(value: T): T => structuredClone(value);

/** The patch's defined values for the allowed keys only, so ids and scoping cannot change. */
function pick<T extends object>(patch: T, allowed: readonly string[]): Partial<T> {
  return Object.fromEntries(
    Object.entries(copy(patch)).filter(([k, v]) => v !== undefined && allowed.includes(k)),
  ) as Partial<T>;
}

const CONNECTOR_PATCH = [
  "slug",
  "title",
  "description",
  "iconUrl",
  "catalogId",
  "source",
  "url",
  "sharing",
  "headers",
  "policy",
  "client",
  "tools",
  "enabled",
] as const satisfies readonly (keyof ConnectorPatch)[];
const CONNECTION_PATCH = [
  "status",
  "authType",
  "secrets",
  "expiresAt",
  "accountLabel",
  "credentialsVersion",
] as const satisfies readonly (keyof ConnectionPatch)[];
const SKILL_PATCH = [
  "name",
  "description",
  "source",
  "revision",
  "sizeBytes",
  "enabled",
] as const satisfies readonly (keyof SkillPatch)[];

function emptyState(): State {
  return {
    connectors: new Map(),
    connections: new Map(),
    skills: new Map(),
    skillFiles: new Map(),
    tokens: new Map(),
  };
}

export function createMemoryStore(): Store {
  let state = emptyState();
  /** Settles when the running transaction, if any, ends. */
  let running: Promise<unknown> | null = null;

  const notFound = (what: string) => new PlugboardError("not_found", `${what} not found`);
  const conflict = (field: string, message: string) =>
    new PlugboardError("conflict", message, { field });

  const inOrg = <T extends { orgId: string }>(map: Map<string, T>, orgId: string, id: string) => {
    const row = map.get(id);
    return row && row.orgId === orgId ? row : undefined;
  };

  function slugTaken(orgId: string, slug: string, exceptId?: string) {
    for (const c of state.connectors.values()) {
      if (c.orgId === orgId && c.slug === slug && c.id !== exceptId) return true;
    }
    return false;
  }

  function skillNameTaken(orgId: string, owner: string | null, name: string, exceptId?: string) {
    for (const s of state.skills.values()) {
      if (
        s.orgId === orgId &&
        ownerKey(s.ownerUserId) === ownerKey(owner) &&
        s.name === name &&
        s.id !== exceptId
      ) {
        return true;
      }
    }
    return false;
  }

  function deleteSkills(match: (s: Skill) => boolean): SkillRef[] {
    const refs: SkillRef[] = [];
    for (const [id, s] of state.skills) {
      if (match(s)) {
        refs.push(skillRef(s));
        state.skills.delete(id);
      }
    }
    return refs;
  }

  const impl: Store = {
    connectors: {
      async list(orgId) {
        return [...state.connectors.values()].filter((c) => c.orgId === orgId).map(copy);
      },
      async get(orgId, id) {
        const row = inOrg(state.connectors, orgId, id);
        return row ? copy(row) : null;
      },
      async create(row) {
        if (slugTaken(row.orgId, row.slug)) throw conflict("slug", `slug ${row.slug} is taken`);
        const now = new Date();
        const created: Connector = {
          ...copy(row),
          id: newId("con"),
          createdAt: now,
          updatedAt: now,
        };
        state.connectors.set(created.id, created);
        return copy(created);
      },
      async update(orgId, id, patch) {
        const row = inOrg(state.connectors, orgId, id);
        if (!row) throw notFound("connector");
        const changes = pick(patch, CONNECTOR_PATCH);
        if (changes.slug !== undefined && slugTaken(orgId, changes.slug, id)) {
          throw conflict("slug", `slug ${changes.slug} is taken`);
        }
        const updated: Connector = { ...row, ...changes, updatedAt: new Date() };
        state.connectors.set(id, updated);
        return copy(updated);
      },
      async delete(orgId, id) {
        if (!inOrg(state.connectors, orgId, id)) return;
        state.connectors.delete(id);
        for (const [cid, c] of state.connections) {
          if (c.connectorId === id) state.connections.delete(cid);
        }
      },
    },

    connections: {
      async listByConnector(orgId, connectorId) {
        return [...state.connections.values()]
          .filter((c) => c.orgId === orgId && c.connectorId === connectorId)
          .map(copy);
      },
      async listForUser(orgId, userId) {
        return [...state.connections.values()]
          .filter((c) => c.orgId === orgId && (c.ownerUserId === null || c.ownerUserId === userId))
          .map(copy);
      },
      async get(orgId, id) {
        const row = inOrg(state.connections, orgId, id);
        return row ? copy(row) : null;
      },
      async find(orgId, connectorId, ownerUserId) {
        for (const c of state.connections.values()) {
          if (
            c.orgId === orgId &&
            c.connectorId === connectorId &&
            ownerKey(c.ownerUserId) === ownerKey(ownerUserId)
          ) {
            return copy(c);
          }
        }
        return null;
      },
      async upsertPending(row) {
        if (!inOrg(state.connectors, row.orgId, row.connectorId)) throw notFound("connector");
        for (const c of state.connections.values()) {
          if (
            c.orgId === row.orgId &&
            c.connectorId === row.connectorId &&
            ownerKey(c.ownerUserId) === ownerKey(row.ownerUserId)
          ) {
            return copy(c);
          }
        }
        const now = new Date();
        const created: Connection = {
          ...copy(row),
          id: newId("cnx"),
          version: 0,
          credentialsVersion: 0,
          createdAt: now,
          updatedAt: now,
        };
        state.connections.set(created.id, created);
        return copy(created);
      },
      async update(orgId, id, patch, expectedVersion) {
        const row = inOrg(state.connections, orgId, id);
        if (!row) throw notFound("connection");
        if (expectedVersion !== undefined && row.version !== expectedVersion) return null;
        const updated: Connection = {
          ...row,
          ...pick(patch, CONNECTION_PATCH),
          version: row.version + 1,
          updatedAt: new Date(),
        };
        state.connections.set(id, updated);
        return copy(updated);
      },
      async delete(orgId, id) {
        if (inOrg(state.connections, orgId, id)) state.connections.delete(id);
      },
    },

    skills: {
      async list(orgId, userId) {
        return [...state.skills.values()]
          .filter((s) => s.orgId === orgId && (s.ownerUserId === null || s.ownerUserId === userId))
          .map(copy);
      },
      async get(orgId, id) {
        const row = inOrg(state.skills, orgId, id);
        return row ? copy(row) : null;
      },
      async create(row) {
        if (skillNameTaken(row.orgId, row.ownerUserId, row.name)) {
          throw conflict("name", `skill ${row.name} exists`);
        }
        const now = new Date();
        const created: Skill = { ...copy(row), id: newId("skl"), createdAt: now, updatedAt: now };
        state.skills.set(created.id, created);
        return copy(created);
      },
      async update(orgId, id, patch, expectedRevision) {
        const row = inOrg(state.skills, orgId, id);
        if (!row) throw notFound("skill");
        if (expectedRevision !== undefined && row.revision !== expectedRevision) {
          throw staleSkill();
        }
        const changes = pick(patch, SKILL_PATCH);
        if (
          changes.name !== undefined &&
          skillNameTaken(orgId, row.ownerUserId, changes.name, id)
        ) {
          throw conflict("name", `skill ${changes.name} exists`);
        }
        const updated: Skill = { ...row, ...changes, updatedAt: new Date() };
        state.skills.set(id, updated);
        return copy(updated);
      },
      async delete(orgId, id) {
        if (inOrg(state.skills, orgId, id)) state.skills.delete(id);
      },
    },

    skillFiles: {
      async list(skillId) {
        const files = state.skillFiles.get(skillId);
        if (!files) return [];
        return [...files]
          .map(([path, f]) => ({ path, size: f.content.byteLength }))
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      },
      async read(skillId, path) {
        const file = state.skillFiles.get(skillId)?.get(path);
        return file ? copy(file.content) : null;
      },
      async write(skillId, path, content) {
        const files = state.skillFiles.get(skillId) ?? new Map();
        const now = new Date();
        const existing = files.get(path);
        files.set(path, {
          content: copy(content),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        });
        state.skillFiles.set(skillId, files);
      },
      async delete(skillId, path) {
        if (path === undefined) state.skillFiles.delete(skillId);
        else state.skillFiles.get(skillId)?.delete(path);
      },
    },

    tokens: {
      async list(orgId, userId) {
        return [...state.tokens.values()]
          .filter((t) => t.orgId === orgId && t.userId === userId)
          .map(copy);
      },
      async create(row) {
        for (const t of state.tokens.values()) {
          if (t.tokenHash === row.tokenHash) throw conflict("tokenHash", "token hash exists");
        }
        const now = new Date();
        const created: AccessToken = {
          ...copy(row),
          id: newId("pat"),
          createdAt: now,
          updatedAt: now,
        };
        state.tokens.set(created.id, created);
        return copy(created);
      },
      async findByHash(hash) {
        for (const t of state.tokens.values()) if (t.tokenHash === hash) return copy(t);
        return null;
      },
      async touch(id, at) {
        const row = state.tokens.get(id);
        if (row) state.tokens.set(id, { ...row, lastUsedAt: new Date(at), updatedAt: new Date() });
      },
      async delete(orgId, userId, id) {
        const row = state.tokens.get(id);
        if (row && row.orgId === orgId && row.userId === userId) state.tokens.delete(id);
      },
    },

    async purge({ orgId, userId }) {
      if ((orgId === undefined && userId === undefined) || orgId === "" || userId === "") {
        throw new PlugboardError("validation", "purge needs a non-empty orgId, userId or both", {
          issues: [],
        });
      }
      const inScope = (row: { orgId: string }) => orgId === undefined || row.orgId === orgId;
      if (userId === undefined) {
        // A whole organization.
        for (const [id, c] of state.connectors) {
          if (c.orgId === orgId) state.connectors.delete(id);
        }
        for (const [id, c] of state.connections) {
          if (c.orgId === orgId) state.connections.delete(id);
        }
        const skills = deleteSkills((s) => s.orgId === orgId);
        for (const [id, t] of state.tokens) if (t.orgId === orgId) state.tokens.delete(id);
        return { skills };
      }
      // What the user owns, in every organization or in one. Shared rows stay.
      for (const [id, c] of state.connections) {
        if (inScope(c) && c.ownerUserId === userId) state.connections.delete(id);
      }
      const skills = deleteSkills((s) => inScope(s) && s.ownerUserId === userId);
      for (const [id, t] of state.tokens) {
        if (inScope(t) && t.userId === userId) state.tokens.delete(id);
      }
      return { skills };
    },

    transaction: () => {
      throw new Error("replaced below");
    },
  };

  /** Runs `fn` on `tx`, restoring the state as it was when `fn` throws (a savepoint). */
  async function withRollback<T>(fn: (store: Store) => Promise<T>, tx: Store): Promise<T> {
    const snapshot = copy(state);
    try {
      return await fn(tx);
    } catch (error) {
      state = snapshot;
      throw error;
    }
  }

  /** The store's methods, each waiting first for a running transaction when `outside`. */
  function view(outside: boolean): Store {
    const wrapped = {} as Record<string, unknown>;
    for (const [table, methods] of Object.entries(impl)) {
      if (typeof methods === "function") {
        wrapped[table] = outside
          ? waitThen(methods as (...a: unknown[]) => Promise<unknown>)
          : methods;
        continue;
      }
      wrapped[table] = Object.fromEntries(
        Object.entries(methods as Record<string, (...a: unknown[]) => Promise<unknown>>).map(
          ([name, fn]) => [name, outside ? waitThen(fn) : fn],
        ),
      );
    }
    return wrapped as unknown as Store;
  }

  function waitThen<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
    return async (...args: A): Promise<R> => {
      while (running) await running.catch(() => undefined);
      return fn(...args);
    };
  }

  const tx = view(false);
  tx.transaction = (fn) => withRollback(fn, tx);
  const outer = view(true);
  outer.transaction = async (fn) => {
    while (running) await running.catch(() => undefined);
    const result = withRollback(fn, tx);
    running = result;
    try {
      return await result;
    } finally {
      if (running === result) running = null;
    }
  };
  return outer;
}
