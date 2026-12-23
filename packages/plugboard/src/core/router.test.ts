import { describe, expect, test } from "vitest";
import { isPlugboardError } from "./errors.ts";
import { createRouter } from "./router.ts";
import type { Method } from "./routes.ts";
import { routeTable } from "./routes.ts";

const r = (method: Method, path: string) => ({ method, path, value: `${method} ${path}` });

describe("createRouter", () => {
  const router = createRouter([
    r("GET", "/skills/:id"),
    r("GET", "/skills/search"),
    r("PATCH", "/skills/:id"),
    r("GET", "/skills/:id/files/*path"),
    r("GET", "/skills/:id/update"),
    r("POST", "/mcp"),
  ]);

  test("static segments win over parameters, whatever the order given", () => {
    expect(router.match("GET", "/skills/search")).toEqual({
      kind: "match",
      value: "GET /skills/search",
      params: {},
    });
    expect(router.match("GET", "/skills/skl_1")).toEqual({
      kind: "match",
      value: "GET /skills/:id",
      params: { id: "skl_1" },
    });
    expect(router.match("GET", "/skills/skl_1/update")).toMatchObject({
      value: "GET /skills/:id/update",
    });
  });

  test("a static path with another method falls through to a parameter route", () => {
    expect(router.match("PATCH", "/skills/search")).toEqual({
      kind: "match",
      value: "PATCH /skills/:id",
      params: { id: "search" },
    });
  });

  test("the wildcard takes the rest of the path, decoded per segment", () => {
    expect(router.match("GET", "/skills/skl_1/files/scripts/run%20it.sh")).toEqual({
      kind: "match",
      value: "GET /skills/:id/files/*path",
      params: { id: "skl_1", path: "scripts/run it.sh" },
    });
    expect(router.match("GET", "/skills/skl_1/files")).toEqual({ kind: "not_found" });
    expect(router.match("GET", "/skills/skl_1/files/a//b")).toEqual({ kind: "not_found" });
  });

  test("parameters are decoded", () => {
    expect(router.match("GET", "/skills/a%20b%C3%A9")).toMatchObject({ params: { id: "a bé" } });
  });

  test.each([
    "/skills/a%2Fb",
    "/skills/skl_1/files/..%2F..%2Fsecret",
    "/skills/skl_1/files/%2Fetc%2Fpasswd",
    "/skills/skl_1/files/a%2F%2Fb",
    "/skills/skl_1/files/a%5Cb",
    "/skills/skl_1/files/dir/%2E%2E",
    "/skills/skl_1/files/%2e",
  ])("an encoded separator or dot segment in %s is a validation error", (path) => {
    try {
      router.match("GET", path);
      expect.unreachable();
    } catch (e) {
      expect(isPlugboardError(e, "validation")).toBe(true);
    }
  });

  test("decoding happens only for the chosen route", () => {
    // A malformed escape in a path that matches nothing is still a plain 404.
    expect(router.match("GET", "/skills/%zz/extra/more")).toEqual({ kind: "not_found" });
    expect(router.match("DELETE", "/skills/%zz")).toEqual({
      kind: "method_not_allowed",
      allow: expect.arrayContaining(["GET", "PATCH"]),
    });
  });

  test("malformed percent-encoding is a validation error", () => {
    try {
      router.match("GET", "/skills/%E0%A4%A");
      expect.unreachable();
    } catch (e) {
      expect(isPlugboardError(e, "validation")).toBe(true);
    }
  });

  test("405 lists the methods the path allows", () => {
    expect(router.match("GET", "/mcp")).toEqual({ kind: "method_not_allowed", allow: ["POST"] });
    const res = router.match("DELETE", "/skills/skl_1");
    expect(res.kind).toBe("method_not_allowed");
    expect(res.kind === "method_not_allowed" && res.allow.sort()).toEqual(["GET", "PATCH"]);
  });

  test("unknown paths, empty segments and trailing slashes do not match", () => {
    expect(router.match("GET", "/nope")).toEqual({ kind: "not_found" });
    expect(router.match("GET", "/skills/")).toEqual({ kind: "not_found" });
    expect(router.match("GET", "/skills/search/")).toEqual({ kind: "not_found" });
    expect(router.match("GET", "/")).toEqual({ kind: "not_found" });
  });

  test("duplicates and misplaced wildcards throw", () => {
    expect(() => createRouter([r("GET", "/a"), r("GET", "/a")])).toThrow(/duplicate/);
    expect(() => createRouter([r("GET", "/*rest/a")])).toThrow(/last/);
    expect(() => createRouter([r("GET", "a")])).toThrow(/start with/);
  });

  test("routes every path of the route table to itself", () => {
    const table = createRouter(routeTable.map((t) => r(t.method, t.path)));
    for (const t of routeTable) {
      const concrete = t.path.replace(":id", "x_1").replace("*path", "dir/file.md");
      expect(table.match(t.method, concrete), concrete).toMatchObject({
        kind: "match",
        value: `${t.method} ${t.path}`,
      });
    }
  });
});
