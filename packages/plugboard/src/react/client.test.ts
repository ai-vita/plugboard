import { describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../core/errors.ts";
import {
  createPlugboardClient,
  describeError,
  isPlugboardClientError,
  PlugboardClientError,
  queryString,
  routePath,
} from "./client.ts";

describe("routePath", () => {
  test("fills parameters and percent-encodes them", () => {
    expect(routePath("/connectors/:id/tools", { id: "con_1" })).toBe("/connectors/con_1/tools");
    expect(routePath("/connectors/:id", { id: "../tokens?x=1" })).toBe(
      "/connectors/..%2Ftokens%3Fx%3D1",
    );
  });

  test("refuses dot segments, which URL resolution would collapse", () => {
    expect(() => routePath("/connectors/:id/client", { id: ".." })).toThrow(/invalid/);
    expect(() => routePath("/connectors/:id", { id: "." })).toThrow(/invalid/);
    expect(routePath("/connectors/:id", { id: "..." })).toBe("/connectors/...");
  });

  test("refuses a missing or empty parameter", () => {
    expect(() => routePath("/connectors/:id", {})).toThrow(/id/);
    expect(() => routePath("/connectors/:id", { id: "" })).toThrow(/id/);
  });
});

test("queryString leaves out undefined and null values", () => {
  expect(queryString(undefined)).toBe("");
  expect(queryString({ q: undefined, cursor: null })).toBe("");
  expect(queryString({ q: "a b", refresh: 1 })).toBe("?q=a+b&refresh=1");
});

describe("createPlugboardClient", () => {
  const ok = (body: unknown, status = 200) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status });

  test("prefixes basePath, sends JSON and parses JSON", async () => {
    const fetch = vi.fn(async () => ok({ id: "con_1" }));
    const client = createPlugboardClient({ basePath: "/api/pb/", fetch });
    await expect(
      client.request("PATCH", "/connectors/con_1", { body: { title: "N" }, query: { a: "1" } }),
    ).resolves.toEqual({ id: "con_1" });
    expect(fetch).toHaveBeenCalledWith("/api/pb/connectors/con_1?a=1", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: '{"title":"N"}',
    });
  });

  test("sends bytes and forms as they are, and reads bytes", async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(new Uint8Array([255])),
    );
    const client = createPlugboardClient({ fetch });
    const bytes = new Uint8Array([1, 2]);
    await expect(client.requestBytes("PUT", "/a", { body: bytes })).resolves.toEqual(
      new Uint8Array([255]),
    );
    const form = new FormData();
    await client.requestBytes("POST", "/b", { body: form });
    expect(fetch.mock.calls.map(([, init]) => [init?.body, init?.headers])).toEqual([
      [bytes, { accept: "application/json", "content-type": "application/octet-stream" }],
      // fetch adds the content type of a form, with its boundary.
      [form, { accept: "application/json" }],
    ]);
  });

  test("defaults basePath to /api/plugboard and resolves 204 as undefined", async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }),
    );
    const client = createPlugboardClient({ fetch });
    await expect(client.request("DELETE", "/connectors/con_1")).resolves.toBeUndefined();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/plugboard/connectors/con_1");
  });

  test("turns an error body into PlugboardClientError with code, status and details", async () => {
    const server = new PlugboardError("headers_required", "API key needed", {
      headers: [{ name: "Authorization" }],
    });
    const client = createPlugboardClient({ fetch: async () => server.toResponse() });
    const error = await client.request("POST", "/connectors/con_1/connect").catch((e) => e);
    expect(error).toBeInstanceOf(PlugboardClientError);
    expect(isPlugboardClientError(error, "headers_required")).toBe(true);
    expect(error).toMatchObject({
      code: "headers_required",
      status: 400,
      message: "API key needed",
      details: { headers: [{ name: "Authorization" }] },
    });
  });

  test("keeps a server code it does not know", async () => {
    const client = createPlugboardClient({
      fetch: async () => ok({ error: { code: "rate_limited", message: "slow down" } }, 429),
    });
    await expect(client.request("GET", "/connectors")).rejects.toMatchObject({
      code: "rate_limited",
      status: 429,
    });
  });

  test("reports http_error for a failed answer that is not a Plugboard error body", async () => {
    const client = createPlugboardClient({
      fetch: async () => new Response("<html>Bad gateway</html>", { status: 502 }),
    });
    await expect(client.request("GET", "/connectors")).rejects.toMatchObject({
      code: "http_error",
      status: 502,
    });
  });

  test("reports http_error for a success body that is not JSON", async () => {
    const client = createPlugboardClient({
      fetch: async () => new Response("<html>", { status: 200 }),
    });
    await expect(client.request("GET", "/connectors")).rejects.toMatchObject({
      code: "http_error",
    });
  });

  test("reports network_error when fetch rejects, keeping the cause", async () => {
    const cause = new TypeError("Failed to fetch");
    const client = createPlugboardClient({
      fetch: async () => {
        throw cause;
      },
    });
    const error = await client.request("GET", "/connectors").catch((e) => e);
    expect(error).toMatchObject({ code: "network_error", status: 0, cause });
  });

  test("passes an abort through unchanged", async () => {
    const controller = new AbortController();
    const abort = new DOMException("aborted", "AbortError");
    const client = createPlugboardClient({
      fetch: async () => {
        controller.abort();
        throw abort;
      },
    });
    await expect(client.request("GET", "/connectors", { signal: controller.signal })).rejects.toBe(
      abort,
    );
  });
});

test("describeError adds the reason that only the details have", () => {
  const issues = [{ message: "name is required" }, { message: "name is required" }, {}, null];
  expect(
    [
      new PlugboardClientError("validation", "Invalid SKILL.md", 400, { issues }),
      new PlugboardClientError("validation", "The name is required", 400, {
        issues: [{ message: "name is required" }],
      }),
      new PlugboardClientError("upstream_error", "GitHub failed", 502, { message: "rate limit" }),
      new PlugboardClientError("not_found", "Skill not found", 404),
      new PlugboardClientError("validation", "No details", 400),
    ].map(describeError),
  ).toEqual([
    "Invalid SKILL.md: name is required",
    "The name is required",
    "GitHub failed: rate limit",
    "Skill not found",
    "No details",
  ]);
});
