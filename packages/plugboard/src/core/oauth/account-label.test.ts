import { describe, expect, test } from "vitest";
import { accountLabel } from "./account-label.ts";

const idToken = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

describe("accountLabel", () => {
  test("takes the first match in the order of auth.md §1.5", () => {
    expect(
      accountLabel({ id_token: idToken({ email: "a@x.com", name: "A" }), workspace_name: "W" }),
    ).toBe("a@x.com");
    expect(accountLabel({ id_token: idToken({ name: "Ada" }), workspace_name: "W" })).toBe("Ada");
    expect(accountLabel({ workspace_name: "Acme", account: "acc" })).toBe("Acme");
    expect(accountLabel({ account: "acc", user: "usr" })).toBe("acc");
    expect(accountLabel({ user: "usr" })).toBe("usr");
  });

  test("is null without a usable field and never throws on a bad id_token", () => {
    expect(accountLabel({})).toBeNull();
    expect(accountLabel({ id_token: "not-a-jwt", user: { name: "obj" } })).toBeNull();
    expect(accountLabel({ id_token: "a.%%%.c", workspace_name: "  " })).toBeNull();
    expect(accountLabel({ workspace_name: "x".repeat(300) })).toHaveLength(255);
  });
});
