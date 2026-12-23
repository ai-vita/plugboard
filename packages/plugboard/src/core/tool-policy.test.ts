import { describe, expect, test } from "vitest";
import { resolveTier } from "./tool-policy.ts";
import type { Policy, Tier, ToolDef } from "./types.ts";

const tool = (name: string, annotations?: ToolDef["annotations"]) => ({ name, annotations });
const readOnly = tool("search", { readOnlyHint: true });
const writer = tool("create_page", { readOnlyHint: false, destructiveHint: true });
const unannotated = tool("fetch");

describe("resolveTier", () => {
  describe("step 1: the tool's own tier wins", () => {
    test.each<Tier>(["allow", "ask", "block"])("tools[name] = %s", (tier) => {
      const policy: Policy = {
        default: tier === "block" ? "allow" : "block",
        tools: { search: tier },
      };
      expect(resolveTier(policy, readOnly)).toBe(tier);
    });

    test("over the read-only hint, both ways", () => {
      expect(resolveTier({ tools: { search: "block" } }, readOnly)).toBe("block");
      expect(resolveTier({ tools: { create_page: "allow" } }, writer)).toBe("allow");
    });

    test("is looked up by the exact server tool name", () => {
      const policy: Policy = { tools: { Search: "block", "search ": "block" } };
      expect(resolveTier(policy, readOnly)).toBe("allow");
      expect(resolveTier({ tools: { "a.b/c": "block" } }, tool("a.b/c"))).toBe("block");
    });

    test("other tools' entries do not apply", () => {
      expect(resolveTier({ tools: { create_page: "block" } }, readOnly)).toBe("allow");
    });
  });

  describe("step 2: the connector default", () => {
    test.each<Tier>(["allow", "ask", "block"])("default = %s overrides the hint", (tier) => {
      expect(resolveTier({ default: tier }, readOnly)).toBe(tier);
      expect(resolveTier({ default: tier }, writer)).toBe(tier);
      expect(resolveTier({ default: tier, tools: {} }, unannotated)).toBe(tier);
    });
  });

  describe("step 3: the read-only hint", () => {
    test("readOnlyHint true is allow", () => {
      expect(resolveTier({}, readOnly)).toBe("allow");
      expect(resolveTier({ gatewayAsk: "hide" }, readOnly)).toBe("allow");
    });

    test("anything but readOnlyHint === true is ask", () => {
      expect(resolveTier({}, writer)).toBe("ask");
      expect(resolveTier({}, unannotated)).toBe("ask");
      expect(resolveTier({}, tool("t", {}))).toBe("ask");
      expect(resolveTier({}, tool("t", { destructiveHint: false, idempotentHint: true }))).toBe(
        "ask",
      );
      // A server that sends a non-boolean hint gets no benefit of the doubt.
      const truthy = { readOnlyHint: "true" } as unknown as ToolDef["annotations"];
      expect(resolveTier({}, tool("t", truthy))).toBe("ask");
    });
  });

  describe("defensive reads", () => {
    test.each(["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"])(
      "a tool named %s ignores inherited properties of policy.tools",
      (name) => {
        expect(resolveTier({ tools: {} }, tool(name))).toBe("ask");
        expect(resolveTier({ default: "block", tools: {} }, tool(name))).toBe("block");
        expect(resolveTier({ tools: {} }, tool(name, { readOnlyHint: true }))).toBe("allow");
      },
    );

    test("an own entry for such a name still applies", () => {
      const tools = JSON.parse('{"constructor":"block"}') as Record<string, Tier>;
      expect(resolveTier({ tools }, tool("constructor", { readOnlyHint: true }))).toBe("block");
    });

    test("a stored value that is not a tier counts as unset", () => {
      const bad = { default: "deny", tools: { search: "nope" } } as unknown as Policy;
      expect(resolveTier(bad, readOnly)).toBe("allow");
      expect(resolveTier(bad, writer)).toBe("ask");
      const badTool = { default: "block", tools: { search: null } } as unknown as Policy;
      expect(resolveTier(badTool, readOnly)).toBe("block");
    });
  });
});
