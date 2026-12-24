import { describe, expect, it } from "vitest";

import { plugboardRole } from "./roles";

describe("plugboardRole", () => {
  it("makes owners and admins Plugboard admins", () => {
    expect(plugboardRole("owner")).toBe("admin");
    expect(plugboardRole("admin")).toBe("admin");
    expect(plugboardRole("member,admin")).toBe("admin");
  });

  it("makes everyone else a member", () => {
    expect(plugboardRole("member")).toBe("member");
    expect(plugboardRole("administrator")).toBe("member");
    expect(plugboardRole("")).toBe("member");
  });
});
