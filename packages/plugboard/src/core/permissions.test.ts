import { describe, expect, test, vi } from "vitest";
import { isPlugboardError } from "./errors.ts";
import { createAuthorize, DEFAULT_ROLES } from "./permissions.ts";
import type { Action, Context, ResourceRef } from "./types.ts";

const admin: Context = { userId: "u_admin", orgId: "org", role: "admin" };
const member: Context = { userId: "u_member", orgId: "org", role: "member" };

async function outcome(promise: Promise<void>): Promise<"allowed" | "forbidden"> {
  try {
    await promise;
    return "allowed";
  } catch (e) {
    if (isPlugboardError(e, "forbidden")) return "forbidden";
    throw e;
  }
}

describe("default rules (integration.md §5)", () => {
  const authorize = createAuthorize({});

  test.each<[Action, "allowed" | "forbidden"]>([
    ["catalog.read", "allowed"],
    ["connector.read", "allowed"],
    ["connector.manage", "forbidden"],
    ["connection.shared.manage", "forbidden"],
    ["connection.personal.manage", "allowed"],
    ["skill.read", "allowed"],
    ["skill.org.manage", "forbidden"],
    ["skill.personal.manage", "allowed"],
    ["token.manage", "allowed"],
  ])("a member, %s: %s", async (action, expected) => {
    expect(await outcome(authorize(member, action))).toBe(expected);
  });

  test.each(Object.keys(DEFAULT_ROLES) as Action[])("an admin may %s", async (action) => {
    expect(await outcome(authorize(admin, action))).toBe("allowed");
  });

  test("forbidden carries the action", async () => {
    await expect(authorize(member, "connector.manage")).rejects.toMatchObject({
      code: "forbidden",
      status: 403,
      details: { action: "connector.manage" },
    });
  });

  test("an unknown action is forbidden", async () => {
    expect(await outcome(authorize(admin, "nope" as Action))).toBe("forbidden");
    expect(await outcome(authorize(admin, "constructor" as Action))).toBe("forbidden");
    expect(await outcome(authorize(admin, "toString" as Action))).toBe("forbidden");
  });
});

describe("own only", () => {
  const authorize = createAuthorize({});
  const personalConnection = (ownerUserId: string): ResourceRef => ({
    type: "connection",
    connectorId: "con_1",
    scope: "personal",
    ownerUserId,
  });
  const personalSkill = (ownerUserId: string): ResourceRef => ({
    type: "skill",
    id: "skl_1",
    ownerUserId,
  });
  const token = (userId: string): ResourceRef => ({ type: "token", id: "pat_1", userId });

  test("a missing user or organization id may do nothing, whatever the host answers", async () => {
    for (const check of [authorize, createAuthorize({ authorize: () => true })]) {
      for (const empty of ["", undefined, null] as string[]) {
        const noUser = { ...admin, userId: empty };
        const own = personalConnection(empty);
        expect(await outcome(check(noUser, "connector.read"))).toBe("forbidden");
        expect(await outcome(check(noUser, "connection.personal.manage", own))).toBe("forbidden");
        const noOrg = { ...admin, orgId: empty };
        expect(await outcome(check(noOrg, "connector.read"))).toBe("forbidden");
      }
    }
  });

  test.each<[string, Action, (u: string) => ResourceRef]>([
    ["personal connection", "connection.personal.manage", personalConnection],
    ["personal skill (manage)", "skill.personal.manage", personalSkill],
    ["personal skill (read)", "skill.read", personalSkill],
    ["token", "token.manage", token],
  ])("%s: own is allowed, another user's is not, for any role", async (_n, action, ref) => {
    expect(await outcome(authorize(member, action, ref(member.userId)))).toBe("allowed");
    expect(await outcome(authorize(member, action, ref(admin.userId)))).toBe("forbidden");
    expect(await outcome(authorize(admin, action, ref(member.userId)))).toBe("forbidden");
  });

  test("organization skills and shared connections are not owned", async () => {
    const orgSkill: ResourceRef = { type: "skill", id: "skl_2", ownerUserId: null };
    const shared: ResourceRef = {
      type: "connection",
      connectorId: "con_1",
      scope: "shared",
      ownerUserId: null,
    };
    expect(await outcome(authorize(member, "skill.read", orgSkill))).toBe("allowed");
    expect(await outcome(authorize(admin, "skill.org.manage", orgSkill))).toBe("allowed");
    expect(await outcome(authorize(admin, "connection.shared.manage", shared))).toBe("allowed");
  });

  test("a scoped action must match its resource's scope", async () => {
    const orgSkill: ResourceRef = { type: "skill", id: "skl_2", ownerUserId: null };
    const shared: ResourceRef = {
      type: "connection",
      connectorId: "con_1",
      scope: "shared",
      ownerUserId: null,
    };
    expect(await outcome(authorize(member, "skill.personal.manage", orgSkill))).toBe("forbidden");
    expect(await outcome(authorize(member, "connection.personal.manage", shared))).toBe(
      "forbidden",
    );
    expect(await outcome(authorize(admin, "skill.org.manage", personalSkill(admin.userId)))).toBe(
      "forbidden",
    );
    expect(
      await outcome(authorize(admin, "connection.shared.manage", personalConnection(admin.userId))),
    ).toBe("forbidden");
  });
});

describe("authorize override", () => {
  test("replaces the role check, with the action and resource", async () => {
    const hook = vi.fn(async (_ctx: Context, action: Action) => action === "connector.manage");
    const authorize = createAuthorize({ authorize: hook });
    const ref: ResourceRef = { type: "connector", id: "con_1" };
    expect(await outcome(authorize(member, "connector.manage", ref))).toBe("allowed");
    expect(await outcome(authorize(admin, "catalog.read"))).toBe("forbidden");
    expect(hook).toHaveBeenCalledWith(member, "connector.manage", ref);
  });

  test("may be synchronous, and only true allows", async () => {
    const authorize = createAuthorize({ authorize: () => "yes" as unknown as boolean });
    expect(await outcome(authorize(admin, "catalog.read"))).toBe("forbidden");
    const allowAll = createAuthorize({ authorize: () => true });
    expect(await outcome(allowAll(member, "connector.manage"))).toBe("allowed");
  });

  test("cannot lift own only", async () => {
    const hook = vi.fn(() => true);
    const authorize = createAuthorize({ authorize: hook });
    const others: ResourceRef[] = [
      { type: "connection", connectorId: "con_1", scope: "personal", ownerUserId: "u_other" },
      { type: "skill", id: "skl_1", ownerUserId: "u_other" },
      { type: "token", id: "pat_1", userId: "u_other" },
    ];
    for (const ref of others) {
      const action: Action =
        ref.type === "connection"
          ? "connection.personal.manage"
          : ref.type === "skill"
            ? "skill.personal.manage"
            : "token.manage";
      expect(await outcome(authorize(admin, action, ref))).toBe("forbidden");
    }
    expect(hook).not.toHaveBeenCalled();
  });

  test("errors from the hook propagate", async () => {
    const authorize = createAuthorize({
      authorize: () => {
        throw new Error("boom");
      },
    });
    await expect(authorize(admin, "catalog.read")).rejects.toThrow("boom");
  });
});
