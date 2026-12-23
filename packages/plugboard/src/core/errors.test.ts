import { describe, expect, test } from "vitest";
import { ERROR_STATUS, isAuthRequired, isPlugboardError, PlugboardError } from "./errors.ts";

describe("PlugboardError", () => {
  test("carries the code, the status of contracts.md §2 and the details", () => {
    const e = new PlugboardError("forbidden", "not allowed", { action: "connector.manage" });
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe("forbidden");
    expect(e.status).toBe(403);
    expect(e.details).toEqual({ action: "connector.manage" });
  });

  test("statuses match the table", () => {
    expect(ERROR_STATUS).toEqual({
      unauthorized: 401,
      forbidden: 403,
      not_found: 404,
      method_not_allowed: 405,
      validation: 400,
      conflict: 409,
      blocked_url: 400,
      headers_required: 400,
      invalid_credentials: 400,
      client_registration_required: 409,
      auth_required: 401,
      upstream_error: 502,
      too_large: 413,
    });
  });

  test("serializes as { error: { code, message, details } } and leaves out absent details", () => {
    expect(new PlugboardError("too_large", "too big", { limit: 5 }).toJSON()).toEqual({
      error: { code: "too_large", message: "too big", details: { limit: 5 } },
    });
    expect(JSON.parse(JSON.stringify(new PlugboardError("not_found", "gone")))).toEqual({
      error: { code: "not_found", message: "gone" },
    });
  });

  test("toResponse answers JSON with the status", async () => {
    const res = new PlugboardError("unauthorized", "sign in").toResponse({
      headers: { "www-authenticate": "Bearer" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(await res.json()).toEqual({ error: { code: "unauthorized", message: "sign in" } });
  });

  test("fromJSON round-trips and rejects other bodies", () => {
    const original = new PlugboardError("conflict", "slug taken", { field: "slug" });
    const back = PlugboardError.fromJSON(JSON.parse(JSON.stringify(original)));
    expect(back).toBeInstanceOf(PlugboardError);
    expect(back?.toJSON()).toEqual(original.toJSON());
    expect(back?.status).toBe(409);
    expect(PlugboardError.fromJSON({ error: { code: "nope", message: "x" } })).toBeNull();
    expect(PlugboardError.fromJSON({ message: "x" })).toBeNull();
    expect(PlugboardError.fromJSON(null)).toBeNull();
    expect(PlugboardError.fromJSON({ error: { code: "toString", message: "x" } })).toBeNull();
  });
});

test("isAuthRequired and isPlugboardError", () => {
  const authRequired = new PlugboardError("auth_required", "connect", {
    connectorId: "con_1",
    connectorSlug: "notion",
    scope: "personal",
    reason: "not_connected",
  });
  expect(isAuthRequired(authRequired)).toBe(true);
  expect(isAuthRequired(new PlugboardError("unauthorized", "x"))).toBe(false);
  expect(isAuthRequired(new Error("auth_required"))).toBe(false);
  expect(isPlugboardError(authRequired)).toBe(true);
  expect(isPlugboardError(authRequired, "forbidden")).toBe(false);
});
