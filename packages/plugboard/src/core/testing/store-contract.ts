// runStoreContractTests (contracts.md §4): the suite every Store implementation must pass.
// Call it from a test file: runStoreContractTests(() => createMemoryStore()). `makeStore` must
// return an empty store for each test: the suite reuses fixed org ids and token hashes. List
// order is not part of the contract, so the suite compares sets.

import { beforeEach, describe, expect, test } from "vitest";
import { isPlugboardError } from "../errors.ts";
import type { Store } from "../store.ts";
import type { Encrypted, NewAccessToken, NewConnection, NewConnector, NewSkill } from "../types.ts";

const ORG_A = "org_a";
const ORG_B = "org_b";
const ALICE = "user_alice";
const BOB = "user_bob";

export function connectorRow(overrides: Partial<NewConnector> = {}): NewConnector {
  return {
    orgId: ORG_A,
    slug: "notion",
    title: "Notion",
    description: null,
    iconUrl: null,
    catalogId: "notion",
    source: "curated",
    url: "https://mcp.notion.com/mcp",
    sharing: "both",
    headers: null,
    policy: {},
    client: null,
    tools: null,
    enabled: true,
    createdBy: ALICE,
    ...overrides,
  };
}

export function connectionRow(
  connectorId: string,
  overrides: Partial<NewConnection> = {},
): NewConnection {
  return {
    orgId: ORG_A,
    connectorId,
    ownerUserId: null,
    status: "pending",
    authType: null,
    secrets: null,
    expiresAt: null,
    accountLabel: null,
    createdBy: ALICE,
    ...overrides,
  };
}

export function skillRow(overrides: Partial<NewSkill> = {}): NewSkill {
  return {
    orgId: ORG_A,
    ownerUserId: null,
    name: "pdf-tools",
    description: "Work with PDF files",
    source: { type: "authored" },
    revision: 1,
    sizeBytes: 10,
    enabled: true,
    createdBy: ALICE,
    ...overrides,
  };
}

export function tokenRow(overrides: Partial<NewAccessToken> = {}): NewAccessToken {
  return {
    orgId: ORG_A,
    userId: ALICE,
    name: "Claude Code",
    tokenPrefix: "pbat_abcdefg",
    tokenHash: "a".repeat(64),
    expiresAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

async function expectCode(promise: Promise<unknown>, code: string, field?: string) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(isPlugboardError(error), `expected a PlugboardError ${code}`).toBe(true);
  if (!isPlugboardError(error)) return;
  expect(error.code).toBe(code);
  if (field !== undefined)
    expect((error.details as { field?: string } | undefined)?.field).toBe(field);
}

const secret = (s: string) => s as Encrypted<never>;

export function runStoreContractTests(makeStore: () => Store | Promise<Store>): void {
  let store: Store;
  beforeEach(async () => {
    store = await makeStore();
  });

  describe("connectors", () => {
    test("create returns the row with a con_ id and timestamps", async () => {
      const c = await store.connectors.create(connectorRow({ policy: { default: "ask" } }));
      expect(c.id).toMatch(/^con_[0-9A-Z]{26}$/);
      expect(c.createdAt).toBeInstanceOf(Date);
      expect(c.updatedAt).toBeInstanceOf(Date);
      expect(c).toMatchObject(connectorRow({ policy: { default: "ask" } }));
      expect(await store.connectors.get(ORG_A, c.id)).toEqual(c);
    });

    test("keeps JSON and encrypted columns as given", async () => {
      const row = connectorRow({
        headers: [{ name: "Authorization", value: "Bearer {api_key}", variables: { api_key: {} } }],
        policy: { default: "block", tools: { search: "allow" }, gatewayAsk: "hide" },
        tools: {
          tools: [
            {
              name: "search",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true },
            },
          ],
          fetchedAt: "2026-12-23T00:00:00.000Z",
        },
      });
      const c = await store.connectors.create(row);
      expect(await store.connectors.get(ORG_A, c.id)).toMatchObject(row);
      const withClient = await store.connectors.update(ORG_A, c.id, {
        client: secret("pb1.kid.iv.ct.tag"),
      });
      expect(withClient.client).toBe("pb1.kid.iv.ct.tag");
      expect((await store.connectors.get(ORG_A, c.id))?.client).toBe("pb1.kid.iv.ct.tag");
    });

    test("is scoped by orgId", async () => {
      const c = await store.connectors.create(connectorRow());
      expect(await store.connectors.get(ORG_B, c.id)).toBeNull();
      expect(await store.connectors.list(ORG_B)).toEqual([]);
      expect((await store.connectors.list(ORG_A)).map((x) => x.id)).toEqual([c.id]);
      await expectCode(store.connectors.update(ORG_B, c.id, { title: "x" }), "not_found");
      await store.connectors.delete(ORG_B, c.id);
      expect(await store.connectors.get(ORG_A, c.id)).not.toBeNull();
    });

    test("slugs are unique per organization", async () => {
      await store.connectors.create(connectorRow());
      await expectCode(store.connectors.create(connectorRow()), "conflict", "slug");
      await expect(store.connectors.create(connectorRow({ orgId: ORG_B }))).resolves.toBeTruthy();
      const other = await store.connectors.create(connectorRow({ slug: "linear" }));
      await expectCode(
        store.connectors.update(ORG_A, other.id, { slug: "notion" }),
        "conflict",
        "slug",
      );
    });

    test("update applies the patch and keeps the rest", async () => {
      const c = await store.connectors.create(connectorRow());
      const u = await store.connectors.update(ORG_A, c.id, { title: "Notion 2", enabled: false });
      expect(u).toMatchObject({ ...connectorRow(), title: "Notion 2", enabled: false, id: c.id });
      expect(u.updatedAt.getTime()).toBeGreaterThanOrEqual(c.updatedAt.getTime());
      expect(await store.connectors.get(ORG_A, c.id)).toEqual(u);
      await expectCode(store.connectors.update(ORG_A, "con_missing", { title: "x" }), "not_found");
    });

    test("null in a patch clears the column", async () => {
      const c = await store.connectors.create(
        connectorRow({
          description: "d",
          iconUrl: "https://x.example/i.png",
          headers: [{ name: "X-Key" }],
          tools: { tools: [], fetchedAt: "2026-12-23T00:00:00.000Z" },
        }),
      );
      await store.connectors.update(ORG_A, c.id, { client: secret("pb1.a.b.c.d") });
      const cleared = await store.connectors.update(ORG_A, c.id, {
        description: null,
        iconUrl: null,
        headers: null,
        tools: null,
        client: null,
      });
      expect(cleared).toMatchObject({
        description: null,
        iconUrl: null,
        headers: null,
        tools: null,
        client: null,
      });
      expect(await store.connectors.get(ORG_A, c.id)).toEqual(cleared);
    });

    test("a patch cannot change ids, scoping or creators, even when cast", async () => {
      const c = await store.connectors.create(connectorRow());
      const sneaky = { title: "T", id: "con_other", orgId: ORG_B, createdBy: BOB };
      await store.connectors.update(ORG_A, c.id, sneaky as Record<string, unknown>);
      const stored = await store.connectors.get(ORG_A, c.id);
      expect(stored).toMatchObject({ id: c.id, orgId: ORG_A, createdBy: ALICE, title: "T" });
      expect(await store.connectors.list(ORG_B)).toEqual([]);
    });

    test("delete also deletes its connections", async () => {
      const c = await store.connectors.create(connectorRow());
      const keep = await store.connectors.create(connectorRow({ slug: "linear" }));
      await store.connections.upsertPending(connectionRow(c.id));
      await store.connections.upsertPending(connectionRow(c.id, { ownerUserId: ALICE }));
      const kept = await store.connections.upsertPending(connectionRow(keep.id));
      await store.connectors.delete(ORG_A, c.id);
      expect(await store.connectors.get(ORG_A, c.id)).toBeNull();
      expect(await store.connections.listByConnector(ORG_A, c.id)).toEqual([]);
      expect(await store.connections.get(ORG_A, kept.id)).not.toBeNull();
    });
  });

  describe("connections", () => {
    let connectorId: string;
    beforeEach(async () => {
      connectorId = (await store.connectors.create(connectorRow())).id;
    });

    test("upsertPending creates a cnx_ row at version 0", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      expect(c.id).toMatch(/^cnx_[0-9A-Z]{26}$/);
      expect(c).toMatchObject({ ...connectionRow(connectorId), version: 0, credentialsVersion: 0 });
      expect(await store.connections.get(ORG_A, c.id)).toEqual(c);
    });

    test("upsertPending needs the connector in the same organization", async () => {
      await expectCode(
        store.connections.upsertPending(connectionRow(connectorId, { orgId: ORG_B })),
        "not_found",
      );
      await expectCode(store.connections.upsertPending(connectionRow("con_missing")), "not_found");
      expect(await store.connections.listForUser(ORG_B, ALICE)).toEqual([]);
    });

    test("upsertPending keeps an existing row's status and secrets", async () => {
      const first = await store.connections.upsertPending(connectionRow(connectorId));
      const active = await store.connections.update(ORG_A, first.id, {
        status: "active",
        authType: "oauth",
        secrets: secret("pb1.a.b.c.d"),
      });
      const again = await store.connections.upsertPending(connectionRow(connectorId));
      expect(again.id).toBe(first.id);
      expect(again.status).toBe("active");
      expect(again.secrets).toBe("pb1.a.b.c.d");
      expect(again).toEqual(active);
    });

    test("one shared row and one row per user for each connector", async () => {
      const shared = await store.connections.upsertPending(connectionRow(connectorId));
      const alice = await store.connections.upsertPending(
        connectionRow(connectorId, { ownerUserId: ALICE }),
      );
      const bob = await store.connections.upsertPending(
        connectionRow(connectorId, { ownerUserId: BOB, createdBy: BOB }),
      );
      expect(new Set([shared.id, alice.id, bob.id]).size).toBe(3);
      expect((await store.connections.find(ORG_A, connectorId, null))?.id).toBe(shared.id);
      expect((await store.connections.find(ORG_A, connectorId, ALICE))?.id).toBe(alice.id);
      expect(await store.connections.find(ORG_A, connectorId, "user_carol")).toBeNull();
      expect(await store.connections.find(ORG_B, connectorId, null)).toBeNull();
      expect((await store.connections.listByConnector(ORG_A, connectorId)).length).toBe(3);
      const forAlice = (await store.connections.listForUser(ORG_A, ALICE)).map((c) => c.id).sort();
      expect(forAlice).toEqual([shared.id, alice.id].sort());
      expect((await store.connections.listForUser(ORG_A, null)).map((c) => c.id)).toEqual([
        shared.id,
      ]);
    });

    test("are scoped by orgId", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      expect(await store.connections.get(ORG_B, c.id)).toBeNull();
      expect(await store.connections.listByConnector(ORG_B, connectorId)).toEqual([]);
      expect(await store.connections.listForUser(ORG_B, ALICE)).toEqual([]);
      await expectCode(store.connections.update(ORG_B, c.id, { accountLabel: "x" }), "not_found");
      await store.connections.delete(ORG_B, c.id);
      expect(await store.connections.get(ORG_A, c.id)).not.toBeNull();
    });

    test("update increments version and keeps credentialsVersion unless set", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      const u1 = await store.connections.update(ORG_A, c.id, { accountLabel: "a@example.com" });
      expect(u1).toMatchObject({
        version: 1,
        credentialsVersion: 0,
        accountLabel: "a@example.com",
      });
      const expiresAt = new Date("2027-01-01T00:00:00.000Z");
      const u2 = await store.connections.update(ORG_A, c.id, {
        status: "active",
        credentialsVersion: (u1?.credentialsVersion ?? 0) + 1,
        expiresAt,
      });
      expect(u2).toMatchObject({ version: 2, credentialsVersion: 1, status: "active" });
      expect(u2?.expiresAt?.getTime()).toBe(expiresAt.getTime());
      expect(await store.connections.get(ORG_A, c.id)).toEqual(u2);
    });

    test("update of a missing row, or one in another org, is not_found, also with a version", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      await expectCode(
        store.connections.update(ORG_A, "cnx_missing", { accountLabel: "x" }),
        "not_found",
      );
      await expectCode(
        store.connections.update(ORG_B, c.id, { accountLabel: "x" }, 0),
        "not_found",
      );
    });

    test("null in a patch clears the column", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      await store.connections.update(ORG_A, c.id, {
        secrets: secret("pb1.a.b.c.d"),
        expiresAt: new Date(),
        accountLabel: "a",
        authType: "oauth",
      });
      const cleared = await store.connections.update(ORG_A, c.id, {
        secrets: null,
        expiresAt: null,
        accountLabel: null,
        authType: null,
      });
      expect(cleared).toMatchObject({
        secrets: null,
        expiresAt: null,
        accountLabel: null,
        authType: null,
      });
      expect(await store.connections.get(ORG_A, c.id)).toEqual(cleared);
    });

    test("a patch cannot change ids, scoping, owner or version, even when cast", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      const sneaky = {
        accountLabel: "x",
        id: "cnx_other",
        orgId: ORG_B,
        connectorId: "con_other",
        ownerUserId: BOB,
        version: 41,
        createdBy: BOB,
      };
      const u = await store.connections.update(ORG_A, c.id, sneaky as Record<string, unknown>);
      expect(u).toMatchObject({
        id: c.id,
        orgId: ORG_A,
        connectorId,
        ownerUserId: null,
        version: 1,
        createdBy: ALICE,
        accountLabel: "x",
      });
    });

    test("compare-and-swap: a stale expectedVersion returns null and changes nothing", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      const ok = await store.connections.update(ORG_A, c.id, { accountLabel: "one" }, 0);
      expect(ok?.version).toBe(1);
      const stale = await store.connections.update(ORG_A, c.id, { accountLabel: "two" }, 0);
      expect(stale).toBeNull();
      expect(await store.connections.get(ORG_A, c.id)).toEqual(ok);
    });

    test("compare-and-swap is atomic: of concurrent updates at one version, exactly one wins", async () => {
      const c = await store.connections.upsertPending(connectionRow(connectorId));
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          store.connections.update(ORG_A, c.id, { accountLabel: `writer-${i}` }, 0),
        ),
      );
      const winners = results.filter((r) => r !== null);
      expect(winners).toHaveLength(1);
      const stored = await store.connections.get(ORG_A, c.id);
      expect(stored?.version).toBe(1);
      expect(stored?.accountLabel).toBe(winners[0]?.accountLabel);
    });

    test("delete removes one row", async () => {
      const shared = await store.connections.upsertPending(connectionRow(connectorId));
      const alice = await store.connections.upsertPending(
        connectionRow(connectorId, { ownerUserId: ALICE }),
      );
      await store.connections.delete(ORG_A, shared.id);
      expect(await store.connections.get(ORG_A, shared.id)).toBeNull();
      expect(await store.connections.get(ORG_A, alice.id)).not.toBeNull();
      const recreated = await store.connections.upsertPending(connectionRow(connectorId));
      expect(recreated.id).not.toBe(shared.id);
    });
  });

  describe("skills", () => {
    test("create returns an skl_ row", async () => {
      const source = {
        type: "github",
        repo: "o/r",
        path: "skills/pdf",
        ref: "main",
        commit: "abc",
      } as const;
      const s = await store.skills.create(skillRow({ source }));
      expect(s.id).toMatch(/^skl_[0-9A-Z]{26}$/);
      expect(s).toMatchObject(skillRow({ source }));
      expect(await store.skills.get(ORG_A, s.id)).toEqual(s);
      expect(await store.skills.get(ORG_B, s.id)).toBeNull();
    });

    test("names are unique within a scope only", async () => {
      await store.skills.create(skillRow());
      await expectCode(store.skills.create(skillRow()), "conflict", "name");
      await store.skills.create(skillRow({ ownerUserId: ALICE }));
      await expectCode(store.skills.create(skillRow({ ownerUserId: ALICE })), "conflict", "name");
      await store.skills.create(skillRow({ ownerUserId: BOB }));
      await store.skills.create(skillRow({ orgId: ORG_B }));
    });

    test("list returns organization skills and the user's own personal skills", async () => {
      const org = await store.skills.create(skillRow());
      const alice = await store.skills.create(skillRow({ ownerUserId: ALICE, name: "a" }));
      await store.skills.create(skillRow({ ownerUserId: BOB, name: "b" }));
      await store.skills.create(skillRow({ orgId: ORG_B, name: "other" }));
      const ids = (await store.skills.list(ORG_A, ALICE)).map((s) => s.id).sort();
      expect(ids).toEqual([org.id, alice.id].sort());
      expect((await store.skills.list(ORG_A, null)).map((s) => s.id)).toEqual([org.id]);
    });

    test("deleting a skill leaves its files to SkillFiles", async () => {
      const s = await store.skills.create(skillRow());
      await store.skillFiles.write(s.id, "SKILL.md", new Uint8Array([1]));
      await store.skills.delete(ORG_A, s.id);
      expect(await store.skillFiles.list(s.id)).toEqual([{ path: "SKILL.md", size: 1 }]);
    });

    test("a patch cannot move a skill to another org or owner, even when cast", async () => {
      const s = await store.skills.create(skillRow());
      const sneaky = { revision: 2, orgId: ORG_B, ownerUserId: BOB, id: "skl_other" };
      await store.skills.update(ORG_A, s.id, sneaky as Record<string, unknown>);
      expect(await store.skills.get(ORG_A, s.id)).toMatchObject({
        id: s.id,
        orgId: ORG_A,
        ownerUserId: null,
        revision: 2,
      });
    });

    test("update and delete are scoped and check names", async () => {
      const s = await store.skills.create(skillRow());
      await store.skills.create(skillRow({ name: "other" }));
      const u = await store.skills.update(ORG_A, s.id, { revision: 2, enabled: false });
      expect(u).toMatchObject({ revision: 2, enabled: false, name: "pdf-tools" });
      await expectCode(store.skills.update(ORG_A, s.id, { name: "other" }), "conflict", "name");
      await expectCode(store.skills.update(ORG_B, s.id, { revision: 3 }), "not_found");
      await store.skills.delete(ORG_B, s.id);
      expect(await store.skills.get(ORG_A, s.id)).not.toBeNull();
      await store.skills.delete(ORG_A, s.id);
      expect(await store.skills.get(ORG_A, s.id)).toBeNull();
    });
  });

  describe("skills: compare-and-swap on the revision", () => {
    /** `conflict` without a field, which tells it from a taken name. */
    const isStale = (e: unknown) =>
      isPlugboardError(e, "conflict") && e.details?.field === undefined;

    test("a stale expectedRevision is a conflict without a field and changes nothing", async () => {
      const s = await store.skills.create(skillRow());
      await store.skills.create(skillRow({ name: "taken" }));
      const patch = { revision: 2, description: "one" };
      const ok = await store.skills.update(ORG_A, s.id, patch, 1);
      expect(ok).toMatchObject(patch);
      // Stale wins over a name that is taken.
      for (const stale of [{ revision: 3, description: "two" }, { name: "taken" }, {}]) {
        const error = await store.skills.update(ORG_A, s.id, stale, 1).catch((e: unknown) => e);
        expect(isStale(error)).toBe(true);
      }
      expect(await store.skills.get(ORG_A, s.id)).toEqual(ok);
      await expectCode(store.skills.update(ORG_A, s.id, { name: "taken" }, 2), "conflict", "name");
      await expectCode(store.skills.update(ORG_B, s.id, {}, 2), "not_found");
    });

    test("of concurrent updates at one revision, exactly one wins", async () => {
      const s = await store.skills.create(skillRow());
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          store.skills.update(ORG_A, s.id, { revision: 2, description: `writer-${i}` }, 1),
        ),
      );
      const [winner, ...more] = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      expect(more).toEqual([]);
      expect(results.filter((r) => r.status === "rejected" && isStale(r.reason))).toHaveLength(9);
      expect(await store.skills.get(ORG_A, s.id)).toEqual(winner);
    });

    test("an update sets updatedAt", async () => {
      const s = await store.skills.create(skillRow());
      await new Promise((resolve) => setTimeout(resolve, 5));
      const updated = await store.skills.update(ORG_A, s.id, { revision: 2 }, 1);
      expect(updated.updatedAt.getTime()).toBeGreaterThan(s.updatedAt.getTime());
      expect(updated).toEqual({ ...s, revision: 2, updatedAt: updated.updatedAt });
    });
  });

  describe("skill files", () => {
    const bytes = (s: string) => new TextEncoder().encode(s);

    test("write, read, list, overwrite and delete", async () => {
      expect(await store.skillFiles.read("skl_1", "SKILL.md")).toBeNull();
      expect(await store.skillFiles.list("skl_1")).toEqual([]);
      await store.skillFiles.write("skl_1", "SKILL.md", bytes("# hi"));
      await store.skillFiles.write("skl_1", "references/a.md", bytes("abc"));
      await store.skillFiles.write("skl_2", "SKILL.md", bytes("x"));
      expect(
        new TextDecoder().decode((await store.skillFiles.read("skl_1", "SKILL.md")) ?? undefined),
      ).toBe("# hi");
      expect(await store.skillFiles.list("skl_1")).toEqual([
        { path: "SKILL.md", size: 4 },
        { path: "references/a.md", size: 3 },
      ]);
      await store.skillFiles.write("skl_1", "SKILL.md", bytes("# hello"));
      expect(await store.skillFiles.list("skl_1")).toContainEqual({ path: "SKILL.md", size: 7 });
      await store.skillFiles.delete("skl_1", "references/a.md");
      expect(await store.skillFiles.list("skl_1")).toEqual([{ path: "SKILL.md", size: 7 }]);
      await store.skillFiles.delete("skl_1");
      expect(await store.skillFiles.list("skl_1")).toEqual([]);
      expect(await store.skillFiles.list("skl_2")).toEqual([{ path: "SKILL.md", size: 1 }]);
    });

    test("keeps binary content byte for byte", async () => {
      const content = Uint8Array.from({ length: 256 }, (_, i) => i);
      await store.skillFiles.write("skl_1", "assets/bin", content);
      expect(Array.from((await store.skillFiles.read("skl_1", "assets/bin")) ?? [])).toEqual(
        Array.from(content),
      );
    });
  });

  describe("tokens", () => {
    test("create, list, find by hash, touch and delete", async () => {
      const t = await store.tokens.create(tokenRow());
      expect(t.id).toMatch(/^pat_[0-9A-Z]{26}$/);
      expect(t).toMatchObject(tokenRow());
      await store.tokens.create(tokenRow({ userId: BOB, tokenHash: "b".repeat(64) }));
      await store.tokens.create(tokenRow({ orgId: ORG_B, tokenHash: "c".repeat(64) }));
      expect((await store.tokens.list(ORG_A, ALICE)).map((x) => x.id)).toEqual([t.id]);
      expect(await store.tokens.findByHash("a".repeat(64))).toEqual(t);
      expect(await store.tokens.findByHash("d".repeat(64))).toBeNull();
      const at = new Date("2026-12-23T10:00:00.000Z");
      await store.tokens.touch(t.id, at);
      expect((await store.tokens.findByHash(t.tokenHash))?.lastUsedAt?.getTime()).toBe(
        at.getTime(),
      );
      await store.tokens.delete(ORG_A, BOB, t.id);
      await store.tokens.delete(ORG_B, ALICE, t.id);
      expect(await store.tokens.findByHash(t.tokenHash)).not.toBeNull();
      await store.tokens.delete(ORG_A, ALICE, t.id);
      expect(await store.tokens.findByHash(t.tokenHash)).toBeNull();
    });

    test("token hashes are unique", async () => {
      await store.tokens.create(tokenRow());
      await expectCode(store.tokens.create(tokenRow({ userId: BOB })), "conflict", "tokenHash");
    });
  });

  describe("purge", () => {
    async function seed() {
      const out: Record<string, string> = {};
      for (const org of [ORG_A, ORG_B]) {
        const c = await store.connectors.create(connectorRow({ orgId: org, createdBy: ALICE }));
        out[`${org}:connector`] = c.id;
        out[`${org}:shared`] = (
          await store.connections.upsertPending(
            connectionRow(c.id, { orgId: org, createdBy: ALICE }),
          )
        ).id;
        for (const user of [ALICE, BOB]) {
          out[`${org}:${user}:connection`] = (
            await store.connections.upsertPending(
              connectionRow(c.id, { orgId: org, ownerUserId: user, createdBy: user }),
            )
          ).id;
          out[`${org}:${user}:skill`] = (
            await store.skills.create(
              skillRow({
                orgId: org,
                ownerUserId: user,
                name: `p-${user.slice(5)}`,
                createdBy: user,
              }),
            )
          ).id;
          out[`${org}:${user}:token`] = (
            await store.tokens.create(
              tokenRow({ orgId: org, userId: user, tokenHash: `${org}:${user}`.padEnd(64, "0") }),
            )
          ).id;
        }
        out[`${org}:orgskill`] = (
          await store.skills.create(
            skillRow({ orgId: org, name: "shared-skill", createdBy: ALICE }),
          )
        ).id;
      }
      return out;
    }

    const tokenExists = async (org: string, user: string) =>
      (await store.tokens.findByHash(`${org}:${user}`.padEnd(64, "0"))) !== null;

    test("an organization: everything of it, nothing of other organizations", async () => {
      const ids = await seed();
      const { skills } = await store.purge({ orgId: ORG_A });
      expect(skills.map((s) => s.id).sort()).toEqual(
        [
          ids[`${ORG_A}:${ALICE}:skill`],
          ids[`${ORG_A}:${BOB}:skill`],
          ids[`${ORG_A}:orgskill`],
        ].sort(),
      );
      expect(skills.find((s) => s.id === ids[`${ORG_A}:orgskill`])).toEqual({
        id: ids[`${ORG_A}:orgskill`],
        orgId: ORG_A,
        ownerUserId: null,
        name: "shared-skill",
      });
      expect(await store.connectors.list(ORG_A)).toEqual([]);
      expect(await store.connections.listForUser(ORG_A, ALICE)).toEqual([]);
      expect(await store.skills.list(ORG_A, ALICE)).toEqual([]);
      expect(await tokenExists(ORG_A, ALICE)).toBe(false);
      expect(await tokenExists(ORG_A, BOB)).toBe(false);
      expect((await store.connectors.list(ORG_B)).length).toBe(1);
      expect(
        (await store.connections.listByConnector(ORG_B, ids[`${ORG_B}:connector`] as string))
          .length,
      ).toBe(3);
      expect((await store.skills.list(ORG_B, ALICE)).length).toBe(2);
      expect(await tokenExists(ORG_B, ALICE)).toBe(true);
    });

    test("a user: what they own in every organization; shared rows stay", async () => {
      const ids = await seed();
      const { skills } = await store.purge({ userId: ALICE });
      expect(skills.map((s) => s.id).sort()).toEqual(
        [ids[`${ORG_A}:${ALICE}:skill`], ids[`${ORG_B}:${ALICE}:skill`]].sort(),
      );
      for (const org of [ORG_A, ORG_B]) {
        expect(
          await store.connections.get(org, ids[`${org}:${ALICE}:connection`] as string),
        ).toBeNull();
        expect(
          await store.connections.get(org, ids[`${org}:${BOB}:connection`] as string),
        ).not.toBeNull();
        expect(await store.connections.get(org, ids[`${org}:shared`] as string)).not.toBeNull();
        expect(await store.connectors.get(org, ids[`${org}:connector`] as string)).not.toBeNull();
        expect(await store.skills.get(org, ids[`${org}:orgskill`] as string)).not.toBeNull();
        expect(await store.skills.get(org, ids[`${org}:${BOB}:skill`] as string)).not.toBeNull();
        expect(await tokenExists(org, ALICE)).toBe(false);
        expect(await tokenExists(org, BOB)).toBe(true);
      }
    });

    test("a user in one organization", async () => {
      const ids = await seed();
      const { skills } = await store.purge({ orgId: ORG_A, userId: ALICE });
      expect(skills.map((s) => s.id)).toEqual([ids[`${ORG_A}:${ALICE}:skill`]]);
      expect(
        await store.connections.get(ORG_A, ids[`${ORG_A}:${ALICE}:connection`] as string),
      ).toBeNull();
      expect(
        await store.connections.get(ORG_B, ids[`${ORG_B}:${ALICE}:connection`] as string),
      ).not.toBeNull();
      expect(
        await store.skills.get(ORG_B, ids[`${ORG_B}:${ALICE}:skill`] as string),
      ).not.toBeNull();
      expect(await tokenExists(ORG_A, ALICE)).toBe(false);
      expect(await tokenExists(ORG_B, ALICE)).toBe(true);
      expect(await store.connections.get(ORG_A, ids[`${ORG_A}:shared`] as string)).not.toBeNull();
    });

    test("leaves skill files to SkillFiles", async () => {
      const ids = await seed();
      await store.skillFiles.write(
        ids[`${ORG_A}:orgskill`] as string,
        "SKILL.md",
        new Uint8Array([1]),
      );
      await store.purge({ orgId: ORG_A });
      expect(await store.skillFiles.list(ids[`${ORG_A}:orgskill`] as string)).toHaveLength(1);
    });

    test("needs a non-empty target", async () => {
      await expectCode(store.purge({}), "validation");
      await expectCode(store.purge({ userId: "" }), "validation");
      await expectCode(store.purge({ orgId: "", userId: ALICE }), "validation");
    });
  });

  describe("transaction", () => {
    test("commits the writes of a function that returns", async () => {
      const result = await store.transaction(async (tx) => {
        const c = await tx.connectors.create(connectorRow());
        await tx.connections.upsertPending(connectionRow(c.id));
        return c.id;
      });
      expect(await store.connectors.get(ORG_A, result)).not.toBeNull();
      expect((await store.connections.listByConnector(ORG_A, result)).length).toBe(1);
    });

    test("reads its own writes inside the transaction", async () => {
      await store.transaction(async (tx) => {
        const c = await tx.connectors.create(connectorRow());
        expect(await tx.connectors.get(ORG_A, c.id)).not.toBeNull();
        const cnx = await tx.connections.upsertPending(connectionRow(c.id));
        expect((await tx.connections.update(ORG_A, cnx.id, { status: "active" }, 0))?.version).toBe(
          1,
        );
        expect((await tx.connections.get(ORG_A, cnx.id))?.status).toBe("active");
      });
    });

    test("rolls back compare-and-swap updates, cascades and purges", async () => {
      const c = await store.connectors.create(connectorRow());
      const cnx = await store.connections.upsertPending(connectionRow(c.id));
      const s = await store.skills.create(skillRow());
      await expect(
        store.transaction(async (tx) => {
          await tx.connections.update(ORG_A, cnx.id, { status: "active" }, 0);
          await tx.connectors.delete(ORG_A, c.id);
          await tx.purge({ orgId: ORG_A });
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(await store.connections.get(ORG_A, cnx.id)).toEqual(cnx);
      expect(await store.connectors.get(ORG_A, c.id)).toEqual(c);
      expect(await store.skills.get(ORG_A, s.id)).toEqual(s);
    });

    test("a nested transaction that throws rolls back only its own writes", async () => {
      await store.transaction(async (tx) => {
        await tx.connectors.create(connectorRow({ slug: "outer" }));
        await tx
          .transaction(async (inner) => {
            await inner.connectors.create(connectorRow({ slug: "inner" }));
            throw new Error("inner");
          })
          .catch(() => undefined);
      });
      expect((await store.connectors.list(ORG_A)).map((c) => c.slug)).toEqual(["outer"]);
    });

    test("rolls back every write of a function that throws", async () => {
      const before = await store.connectors.create(connectorRow({ slug: "kept" }));
      let createdId = "";
      await expect(
        store.transaction(async (tx) => {
          createdId = (await tx.connectors.create(connectorRow())).id;
          await tx.connectors.update(ORG_A, before.id, { title: "changed" });
          await tx.skills.create(skillRow());
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(await store.connectors.get(ORG_A, createdId)).toBeNull();
      expect((await store.connectors.get(ORG_A, before.id))?.title).toBe("Notion");
      expect(await store.skills.list(ORG_A, null)).toEqual([]);
    });
  });
}
