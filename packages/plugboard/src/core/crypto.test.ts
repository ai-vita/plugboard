import { webcrypto } from "node:crypto";
import { describe, expect, test } from "vitest";
import { createCrypto } from "./crypto.ts";
import { aad, decryptJson, encryptJson } from "./encrypted.ts";

const OLD = "old-secret-0123456789abcdefghijklmnopqrstuvwxyz";
const NEW = "new-secret-0123456789abcdefghijklmnopqrstuvwxyz";
const ROW = aad.connectionSecrets("cnx_01");

function parts(envelope: string) {
  const [version, kid, iv, ciphertext, tag] = envelope.split(".");
  return { version, kid, iv, ciphertext, tag };
}

/** Swaps one character of a base64url part for another that still decodes canonically. */
function flip(part: string): string {
  const first = part[0] === "A" ? "B" : "A";
  return first + part.slice(1);
}

function replacePart(envelope: string, index: number, value: string): string {
  const all = envelope.split(".");
  all[index] = value;
  return all.join(".");
}

describe("round trip", () => {
  const crypto = createCrypto([NEW]);

  test.each([
    ["ascii", '{"access_token":"t"}'],
    ["empty", ""],
    ["unicode", "密钥 🔑 clé"],
    ["large", "x".repeat(100_000)],
  ])("%s plaintext decrypts to itself", (_name, plaintext) => {
    expect(crypto.decrypt(crypto.encrypt(plaintext, ROW), ROW)).toBe(plaintext);
  });

  test("another instance with the same secret decrypts, because keys are derived", () => {
    const envelope = crypto.encrypt("hello", ROW);
    expect(createCrypto([NEW]).decrypt(envelope, ROW)).toBe("hello");
  });

  test("every encryption uses a fresh IV", () => {
    const a = crypto.encrypt("same", ROW);
    const b = crypto.encrypt("same", ROW);
    expect(parts(a).iv).not.toBe(parts(b).iv);
    expect(a).not.toBe(b);
  });

  test("a plaintext with a lone surrogate is refused instead of being changed", () => {
    expect(() => crypto.encrypt("a\uD800b", ROW)).toThrow(/well-formed/);
  });

  test("encryptJson and decryptJson round-trip a value", () => {
    const value = { tokens: { access_token: "a", token_type: "Bearer" } };
    const envelope = encryptJson(crypto, value, ROW);
    expect(decryptJson(crypto, envelope, ROW)).toEqual(value);
  });
});

describe("envelope format (auth.md §3.1)", () => {
  test("is pb1.<kid>.<iv>.<ciphertext>.<tag> with base64url parts", () => {
    const envelope = createCrypto([NEW]).encrypt("hello", ROW);
    const p = parts(envelope);
    expect(envelope.split(".")).toHaveLength(5);
    expect(p.version).toBe("pb1");
    expect(p.kid).toMatch(/^[0-9a-f]{8}$/);
    expect(Buffer.from(p.iv as string, "base64url")).toHaveLength(12);
    expect(Buffer.from(p.tag as string, "base64url")).toHaveLength(16);
    expect(envelope).toMatch(/^[A-Za-z0-9_.-]+$/);
  });

  test("matches an independent WebCrypto implementation of the spec", async () => {
    const envelope = createCrypto([NEW]).encrypt("interop", ROW);
    const p = parts(envelope);

    const ikm = await webcrypto.subtle.importKey("raw", Buffer.from(NEW), "HKDF", false, [
      "deriveBits",
    ]);
    const keyBytes = await webcrypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: Buffer.from("plugboard"),
        info: Buffer.from("plugboard:v1"),
      },
      ikm,
      256,
    );
    const digest = Buffer.from(await webcrypto.subtle.digest("SHA-256", keyBytes));
    expect(p.kid).toBe(digest.toString("hex").slice(0, 8));

    const key = await webcrypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
    const sealed = Buffer.concat([
      Buffer.from(p.ciphertext as string, "base64url"),
      Buffer.from(p.tag as string, "base64url"),
    ]);
    const plaintext = await webcrypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: Buffer.from(p.iv as string, "base64url"),
        additionalData: Buffer.from(ROW),
      },
      key,
      sealed,
    );
    expect(Buffer.from(plaintext).toString("utf8")).toBe("interop");

    // And the other way: an envelope built by WebCrypto decrypts with createCrypto.
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const built = Buffer.from(
      await webcrypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: Buffer.from(ROW) },
        key,
        Buffer.from("from webcrypto"),
      ),
    );
    const theirs = [
      "pb1",
      p.kid,
      Buffer.from(iv).toString("base64url"),
      built.subarray(0, -16).toString("base64url"),
      built.subarray(-16).toString("base64url"),
    ].join(".");
    expect(createCrypto([NEW]).decrypt(theirs, ROW)).toBe("from webcrypto");
  });
});

describe("AAD binds an envelope to its purpose and row", () => {
  const crypto = createCrypto([NEW]);
  const envelope = crypto.encrypt("secret", aad.connectionSecrets("cnx_01"));
  const failed = /decryption failed/;

  test("another row of the same purpose fails", () => {
    expect(() => crypto.decrypt(envelope, aad.connectionSecrets("cnx_02"))).toThrow(failed);
  });

  test("another purpose with the same id fails", () => {
    expect(() => crypto.decrypt(envelope, aad.connectorClient("cnx_01"))).toThrow(failed);
    expect(() => crypto.decrypt(envelope, aad.oauthFlow("cnx_01"))).toThrow(failed);
  });

  test("an AAD with a lone surrogate is refused, since UTF-8 would merge it with others", () => {
    expect(() => crypto.encrypt("x", "oauth-flow:\uD800")).toThrow(/well-formed/);
    expect(() => crypto.decrypt(envelope, "oauth-flow:\uDC00")).toThrow(/well-formed/);
  });

  test("an empty AAD is refused on both sides", () => {
    expect(() => crypto.encrypt("x", "")).toThrow(/AAD/);
    expect(() => crypto.decrypt(envelope, "")).toThrow(/AAD/);
  });
});

describe("tampering fails", () => {
  const crypto = createCrypto([NEW]);
  const envelope = crypto.encrypt("a longer secret value", ROW);
  const p = parts(envelope);

  test.each([
    ["iv", 2, flip(p.iv as string)],
    ["ciphertext", 3, flip(p.ciphertext as string)],
    ["tag", 4, flip(p.tag as string)],
    ["truncated ciphertext", 3, (p.ciphertext as string).slice(0, -4)],
  ])("a changed %s", (_name, index, value) => {
    expect(() => crypto.decrypt(replacePart(envelope, index, value), ROW)).toThrow(
      /decryption failed/,
    );
  });

  test("a changed version", () => {
    expect(() => crypto.decrypt(replacePart(envelope, 0, "pb2"), ROW)).toThrow(
      /not a pb1 envelope/,
    );
  });

  test.each([
    ["too few parts", envelope.split(".").slice(0, 4).join("."), /not a pb1 envelope/],
    ["too many parts", `${envelope}.x`, /not a pb1 envelope/],
    ["not an envelope", "hello", /not a pb1 envelope/],
    ["kid in uppercase", replacePart(envelope, 1, "ABCDEF12"), /malformed envelope \(kid\)/],
    ["non-base64url iv", replacePart(envelope, 2, "+/+/+/+/+/+/+/+/"), /iv is not base64url/],
    ["padded tag", replacePart(envelope, 4, `${p.tag}==`), /tag is not base64url/],
    ["short iv", replacePart(envelope, 2, "AAAA"), /iv length/],
    ["short tag", replacePart(envelope, 4, "AAAA"), /tag length/],
  ])("a malformed envelope (%s) is rejected before any key is tried", (_name, bad, reason) => {
    expect(() => crypto.decrypt(bad, ROW)).toThrow(reason);
  });
});

describe("key rotation", () => {
  const before = createCrypto([OLD]);
  const during = createCrypto([NEW, OLD]);
  const after = createCrypto([NEW]);
  const oldEnvelope = before.encrypt("value", ROW);

  test("the old key still decrypts after a new one is put first", () => {
    expect(during.decrypt(oldEnvelope, ROW)).toBe("value");
  });

  test("new writes use the new key", () => {
    const rewritten = during.encrypt(during.decrypt(oldEnvelope, ROW), ROW);
    expect(parts(rewritten).kid).not.toBe(parts(oldEnvelope).kid);
    expect(parts(rewritten).kid).toBe(parts(after.encrypt("x", ROW)).kid);
    expect(after.decrypt(rewritten, ROW)).toBe("value");
  });

  test("an unknown kid fails clearly once the old secret is dropped", () => {
    expect(() => after.decrypt(oldEnvelope, ROW)).toThrow(
      `unknown key id ${parts(oldEnvelope).kid}`,
    );
  });

  test("when two secrets' kids collide, each key is tried", () => {
    // Found by search: both secrets derive kid 25be13a4.
    const a = "kid-collision-secret-000000007691";
    const b = "kid-collision-secret-000000013169";
    const fromA = createCrypto([a]).encrypt("from a", ROW);
    const fromB = createCrypto([b]).encrypt("from b", ROW);
    expect(parts(fromA).kid).toBe("25be13a4");
    expect(parts(fromB).kid).toBe("25be13a4");
    for (const both of [createCrypto([a, b]), createCrypto([b, a])]) {
      expect(both.decrypt(fromA, ROW)).toBe("from a");
      expect(both.decrypt(fromB, ROW)).toBe("from b");
    }
    expect(() => createCrypto([b]).decrypt(fromA, ROW)).toThrow(/decryption failed/);
  });

  test("a secret listed twice is harmless", () => {
    expect(createCrypto([NEW, NEW]).decrypt(after.encrypt("v", ROW), ROW)).toBe("v");
  });
});

describe("secrets", () => {
  test("at least one secret is required", () => {
    expect(() => createCrypto([])).toThrow(/at least one secret/);
  });

  test("each secret has at least 32 bytes", () => {
    expect(() => createCrypto(["short"])).toThrow(/at least 32 bytes/);
    expect(() => createCrypto([NEW, "short"])).toThrow(/at least 32 bytes/);
    expect(() => createCrypto(["a".repeat(32)])).not.toThrow();
    // A missing environment variable, as in process.env.PLUGBOARD_SECRET!
    expect(() => createCrypto([undefined as unknown as string])).toThrow(/at least 32 bytes/);
  });

  test("errors never contain the plaintext or the secret", () => {
    const crypto = createCrypto([NEW]);
    const envelope = crypto.encrypt("TOP-SECRET-VALUE", ROW);
    try {
      crypto.decrypt(envelope, aad.connectionSecrets("cnx_other"));
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("TOP-SECRET-VALUE");
      expect(String(error)).not.toContain(NEW);
    }
  });
});
