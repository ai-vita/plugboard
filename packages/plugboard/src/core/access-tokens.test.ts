import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  accessTokenDisplayPrefix,
  bearerToken,
  generateAccessToken,
  hashAccessToken,
  isAccessTokenFormat,
  toTokenView,
} from "./access-tokens.ts";

const withAuth = (value?: string) =>
  new Request("https://app.example.com/api/plugboard/mcp", {
    headers: value === undefined ? {} : { authorization: value },
  });

describe("access token format", () => {
  test("is pbat_ plus 32 random bytes in base64url", () => {
    const token = generateAccessToken();
    expect(token).toMatch(/^pbat_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token.slice(5), "base64url")).toHaveLength(32);
    expect(isAccessTokenFormat(token)).toBe(true);
    expect(generateAccessToken()).not.toBe(token);
  });

  test("rejects values that cannot be a token", () => {
    const token = generateAccessToken();
    for (const bad of [
      "",
      "pbat_",
      token.slice(0, -1),
      `${token}x`,
      `PBAT_${token.slice(5)}`,
      `pbat_${"+".repeat(43)}`,
    ]) {
      expect(isAccessTokenFormat(bad)).toBe(false);
    }
  });

  test("hashes with SHA-256 hex and shows the first 12 characters", () => {
    const token = generateAccessToken();
    expect(hashAccessToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashAccessToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(accessTokenDisplayPrefix(token)).toBe(token.slice(0, 12));
  });
});

describe("bearerToken", () => {
  test("reads one bearer credential, any case of the scheme", () => {
    expect(bearerToken(withAuth("Bearer abc"))).toBe("abc");
    expect(bearerToken(withAuth("bearer abc"))).toBe("abc");
    expect(bearerToken(withAuth("BEARER\tabc  "))).toBe("abc");
  });

  test("returns null for anything else", () => {
    for (const value of [
      undefined,
      "",
      "Bearer",
      "Bearer ",
      "Basic abc",
      "Bearer a b",
      "Bearer a,b",
      "Bearerabc",
    ]) {
      expect(bearerToken(withAuth(value))).toBeNull();
    }
  });
});

test("toTokenView keeps only the view's fields", () => {
  const at = new Date("2026-12-23T00:00:00.000Z");
  const view = toTokenView({
    id: "pat_1",
    orgId: "org_a",
    userId: "u_1",
    name: "laptop",
    tokenPrefix: "pbat_abcdefg",
    tokenHash: "a".repeat(64),
    expiresAt: null,
    lastUsedAt: at,
    createdAt: at,
    updatedAt: at,
  });
  expect(view).toEqual({
    id: "pat_1",
    name: "laptop",
    tokenPrefix: "pbat_abcdefg",
    expiresAt: null,
    lastUsedAt: at.toISOString(),
    createdAt: at.toISOString(),
  });
});
