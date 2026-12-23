import { describe, expect, test } from "vitest";
import { toRegistryResult } from "./registry-result.ts";

describe("toRegistryResult", () => {
  const remote = (extra: Record<string, unknown>) => ({
    name: "io.example/s",
    version: "1",
    remotes: [{ type: "streamable-http", url: "https://s.example/mcp", ...extra }],
  });

  test("keeps the registry's defaults: an unmarked header is optional, and stays secret", () => {
    expect(toRegistryResult(remote({ headers: [{ name: "X-Region" }] }), false)?.headers).toEqual([
      { name: "X-Region", isRequired: false },
    ]);
  });

  test("declares template variables the publisher left out", () => {
    // The shape of Smithery's entries in the live registry: a template with no variables.
    const result = toRegistryResult(
      remote({
        headers: [
          {
            name: "Authorization",
            value: "Bearer {smithery_api_key}",
            isRequired: true,
            isSecret: true,
          },
          { name: "X-Org", value: "{org}-{org}", variables: { other: {} } },
        ],
      }),
      false,
    );
    expect(result?.headers).toEqual([
      {
        name: "Authorization",
        value: "Bearer {smithery_api_key}",
        isRequired: true,
        isSecret: true,
        variables: { smithery_api_key: { isRequired: true, isSecret: true } },
      },
      {
        name: "X-Org",
        value: "{org}-{org}",
        isRequired: false,
        variables: { other: { isRequired: false }, org: { isRequired: false } },
      },
    ]);
  });

  test("falls back to a later Streamable HTTP remote when the first cannot be used", () => {
    const server = {
      name: "io.example/s",
      remotes: [
        { type: "streamable-http", url: "https://{tenant}.example/mcp" },
        { type: "streamable-http", url: "https://ok.example/mcp", headers: [{ name: "" }] },
        { type: "streamable-http", url: "https://good.example/mcp" },
      ],
    };
    expect(toRegistryResult(server, false)?.url).toBe("https://good.example/mcp");
  });

  test("uses the first Streamable HTTP remote", () => {
    const server = {
      name: "io.example/s",
      remotes: [
        { type: "sse", url: "https://a.example/sse" },
        { type: "streamable-http", url: "https://b.example/mcp" },
        { type: "streamable-http", url: "https://c.example/mcp" },
      ],
    };
    expect(toRegistryResult(server, false)?.url).toBe("https://b.example/mcp");
  });

  test("skips URL templates, refused URLs and non-https without the test flag", () => {
    for (const url of [
      "https://{tenant}.example.com/mcp",
      "https://s.example/{path}",
      "not a url",
      "ftp://s.example/mcp",
      "http://s.example/mcp",
      "https://127.0.0.1/mcp",
      "https://localhost/mcp",
    ]) {
      expect(toRegistryResult(remote({ url }), false), url).toBeNull();
    }
    expect(toRegistryResult(remote({ url: "http://127.0.0.1:9/mcp" }), true)?.url).toBe(
      "http://127.0.0.1:9/mcp",
    );
  });

  test("maps header declarations field by field and drops wrong types", () => {
    const result = toRegistryResult(
      remote({
        headers: [
          {
            name: "X-Key",
            description: 5,
            isRequired: "yes",
            isSecret: false,
            value: "{key}",
            variables: {
              key: { description: "Key", isSecret: "no", default: 3, choices: ["a"] },
              ["__proto__"]: { description: "polluted" },
              other: "not an object",
            },
          },
        ],
      }),
      false,
    );
    expect(result?.headers).toEqual([
      {
        name: "X-Key",
        isRequired: false,
        isSecret: false,
        value: "{key}",
        variables: { key: { description: "Key", isRequired: false } },
      },
    ]);
    expect(Object.getPrototypeOf(result?.headers?.[0]?.variables)).toBe(Object.prototype);
  });

  test("skips a server whose header declarations cannot be mapped", () => {
    expect(toRegistryResult(remote({ headers: [{ description: "no name" }] }), false)).toBeNull();
    expect(toRegistryResult(remote({ headers: [{ name: "  " }] }), false)).toBeNull();
    expect(toRegistryResult(remote({ headers: "Authorization" }), false)).toBeNull();
    // Declarations the connectors module would refuse at install.
    for (const headers of [
      [{ name: "Bad Name" }],
      [{ name: "Content-Type" }],
      [{ name: "Proxy-Authorization" }],
      [{ name: "X-Key" }, { name: "x-key" }],
      [{ name: "X-Key", value: "{}" }],
      [{ name: "X-Key", value: "{__proto__}" }],
    ]) {
      expect(toRegistryResult(remote({ headers }), false), JSON.stringify(headers)).toBeNull();
    }
    expect(toRegistryResult(remote({ headers: [] }), false)?.headers).toBeNull();
  });

  test("keeps only http(s) repository links and non-empty titles", () => {
    const base = remote({});
    expect(
      toRegistryResult({ ...base, repository: { url: "javascript:alert(1)" }, title: "" }, false),
    ).toMatchObject({ repositoryUrl: null, title: null });
    expect(
      toRegistryResult(
        { ...base, repository: { url: "https://github.com/x/y" }, title: "S" },
        false,
      ),
    ).toMatchObject({ repositoryUrl: "https://github.com/x/y", title: "S" });
  });

  test("a description that is not a string is null", () => {
    expect(toRegistryResult({ ...remote({}), description: ["x"] }, false)?.description).toBeNull();
  });
});
