import { describe, expect, test } from "vitest";
import type { PlugboardConfig } from "./config.ts";
import { createMemoryStore } from "./memory-store.ts";
import { PlugboardConfigError, resolveConfig } from "./resolve-config.ts";

const SECRET = "s".repeat(32);

function config(overrides: Partial<PlugboardConfig> = {}): PlugboardConfig {
  return {
    baseURL: "https://app.example.com",
    secret: SECRET,
    store: createMemoryStore(),
    getContext: async () => null,
    ...overrides,
  };
}

const dev = { NODE_ENV: "development" };

describe("resolveConfig", () => {
  test("applies the defaults of integration.md §3", () => {
    const input = config();
    const resolved = resolveConfig(input, dev);
    expect(resolved).toMatchObject({
      baseURL: "https://app.example.com",
      basePath: "/api/plugboard",
      secrets: [SECRET],
      appName: "Plugboard",
      connectionModes: { shared: true, personal: true },
      registry: { enabled: true, url: "https://registry.modelcontextprotocol.io" },
      skillSearch: { enabled: true, url: "https://skills.sh" },
      github: { apiUrl: "https://api.github.com", codeloadUrl: "https://codeload.github.com" },
      dangerouslyAllowPrivateNetwork: false,
    });
    // Objects and functions the host passes are kept as they are.
    expect(resolved.store).toBe(input.store);
    expect(resolved.getContext).toBe(input.getContext);
    expect(Object.keys(resolved)).not.toContain("secret");
  });

  test("the default skillFiles reads through the store (skills.md §4)", async () => {
    const store = createMemoryStore();
    const resolved = resolveConfig(config({ store }), dev);
    await store.skillFiles.write("skl_1", "SKILL.md", new TextEncoder().encode("hi"));
    const ref = { id: "skl_1", orgId: "org", ownerUserId: null, name: "x" };
    expect(await resolved.skillFiles.list(ref)).toEqual([{ path: "SKILL.md", size: 2 }]);
  });

  test("keeps a host's skillFiles and fills partial option objects", () => {
    const skillFiles = {
      list: async () => [],
      read: async () => null,
      write: async () => {},
      delete: async () => {},
    };
    const resolved = resolveConfig(
      config({
        skillFiles,
        secret: [SECRET, "o".repeat(40)],
        connectionModes: { personal: false },
        registry: { enabled: false },
        github: { token: "ghp_x", apiUrl: "http://127.0.0.1:9000" },
      }),
      dev,
    );
    expect(resolved.skillFiles).toBe(skillFiles);
    expect(resolved.secrets).toEqual([SECRET, "o".repeat(40)]);
    expect(resolved.connectionModes).toEqual({ shared: true, personal: false });
    expect(resolved.registry).toEqual({
      enabled: false,
      url: "https://registry.modelcontextprotocol.io",
    });
    expect(resolved.github).toEqual({
      token: "ghp_x",
      apiUrl: "http://127.0.0.1:9000",
      codeloadUrl: "https://codeload.github.com",
    });
  });

  test.each<[string, Partial<PlugboardConfig> | Record<string, unknown>]>([
    ["a baseURL with a trailing slash", { baseURL: "https://app.example.com/" }],
    ["a baseURL with a path", { baseURL: "https://app.example.com/app" }],
    ["a non-http baseURL", { baseURL: "ftp://app.example.com" }],
    ["a basePath without a leading slash", { basePath: "api/plugboard" }],
    ["a basePath with a trailing slash", { basePath: "/api/plugboard/" }],
    ["a short secret", { secret: "short" }],
    ["a short previous secret", { secret: [SECRET, "short"] }],
    ["a secret of 31 bytes", { secret: "s".repeat(31) }],
    ["an ill-formed secret", { secret: `${"s".repeat(32)}\uD800` }],
    ["an empty secret list", { secret: [] }],
    ["a store that is not a Store", { store: {} as never }],
    ["a missing getContext", { getContext: undefined as never }],
    ["no connection mode", { connectionModes: { shared: false, personal: false } }],
    ["an invalid catalog entry", { catalog: { add: [{ id: "Bad Id" } as never] } }],
    ["an unknown key", { basepath: "/x" }],
  ])("rejects %s", (_name, overrides) => {
    expect(() => resolveConfig(config(overrides as Partial<PlugboardConfig>), dev)).toThrow(
      PlugboardConfigError,
    );
  });

  test("counts secret length in UTF-8 bytes", () => {
    const multibyte = "é".repeat(16); // 16 characters, 32 bytes
    expect(resolveConfig(config({ secret: multibyte }), dev).secrets).toEqual([multibyte]);
  });

  test("the error names the invalid field", () => {
    try {
      resolveConfig(config({ secret: "short" }), dev);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(PlugboardConfigError);
      expect((e as PlugboardConfigError).issues[0]?.path).toEqual(["secret"]);
      expect((e as Error).message).toContain("secret");
    }
  });

  describe("the private-network flag (security.md §4)", () => {
    const flagged = () => config({ dangerouslyAllowPrivateNetwork: true });

    test("is allowed outside production", () => {
      expect(resolveConfig(flagged(), dev).dangerouslyAllowPrivateNetwork).toBe(true);
      expect(resolveConfig(flagged(), {}).dangerouslyAllowPrivateNetwork).toBe(true);
    });

    test("throws in production", () => {
      expect(() => resolveConfig(flagged(), { NODE_ENV: "production" })).toThrow(
        /dangerouslyAllowPrivateNetwork/,
      );
      expect(() =>
        resolveConfig(flagged(), { NODE_ENV: "production", PLUGBOARD_E2E: "0" }),
      ).toThrow(PlugboardConfigError);
    });

    test("is allowed in production for the E2E run", () => {
      const env = { NODE_ENV: "production", PLUGBOARD_E2E: "1" };
      expect(resolveConfig(flagged(), env).dangerouslyAllowPrivateNetwork).toBe(true);
    });

    test("production without the flag is fine", () => {
      expect(resolveConfig(config(), { NODE_ENV: "production" }).basePath).toBe("/api/plugboard");
    });
  });
});
