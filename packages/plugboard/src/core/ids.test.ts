import { expect, test } from "vitest";
import { crockfordBase32, newId } from "./ids.ts";

test("newId is the prefix and 26 Crockford base32 characters", () => {
  for (const prefix of ["con", "cnx", "skl", "pat"] as const) {
    expect(newId(prefix)).toMatch(new RegExp(`^${prefix}_[0-9A-HJKMNP-TV-Z]{26}$`));
  }
});

test("newId does not repeat", () => {
  const ids = new Set(Array.from({ length: 1000 }, () => newId("con")));
  expect(ids.size).toBe(1000);
});

test("crockfordBase32 encodes 128 bits into 26 characters", () => {
  expect(crockfordBase32(new Uint8Array(16), 26)).toBe("0".repeat(26));
  expect(crockfordBase32(new Uint8Array(16).fill(255), 26)).toBe(`7${"Z".repeat(25)}`);
  expect(crockfordBase32(Uint8Array.of(0, 32), 2)).toBe("10");
});
