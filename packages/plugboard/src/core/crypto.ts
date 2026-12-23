// Owner: the encryption issue (#3). AES-256-GCM with HKDF-derived, versioned keys (auth.md §3.1).

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import type { Cipher } from "./types.ts";

const VERSION = "pb1";
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_SALT = "plugboard";
const HKDF_INFO = "plugboard:v1";
/** integration.md §2 asks for at least 32 random bytes; HKDF does not stretch a weak secret. */
const MIN_SECRET_BYTES = 32;

const KID = /^[0-9a-f]{8}$/;

interface Key {
  kid: string;
  key: Buffer;
}

/** HKDF-SHA256(secret, "plugboard", "plugboard:v1"); kid = first 8 hex of SHA-256 of the key. */
function deriveKey(secret: string): Key {
  const key = Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, HKDF_INFO, KEY_BYTES));
  const kid = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return { kid, key };
}

function checkAad(aad: string): void {
  if (aad.length === 0) throw new Error("plugboard crypto: the AAD must name a purpose and a row");
  // UTF-8 turns every lone surrogate into U+FFFD, so two different AADs would match.
  if (!aad.isWellFormed()) throw new Error("plugboard crypto: the AAD is not well-formed Unicode");
}

/**
 * Strict base64url: Buffer skips stray characters and accepts padding and non-canonical
 * trailing bits, so only a part that re-encodes to itself is accepted.
 */
function decodePart(part: string, name: string): Buffer {
  const bytes = Buffer.from(part, "base64url");
  if (bytes.toString("base64url") !== part) {
    throw new Error(`plugboard crypto: malformed envelope (${name} is not base64url)`);
  }
  return bytes;
}

/** The first secret encrypts; every secret decrypts, chosen by the envelope's key id. */
export function createCrypto(secrets: string[]): Cipher {
  if (secrets.length === 0) throw new Error("plugboard crypto: at least one secret is required");
  for (const secret of secrets) {
    // A missing environment variable arrives here as undefined.
    if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
      throw new Error(`plugboard crypto: each secret must be at least ${MIN_SECRET_BYTES} bytes`);
    }
  }

  const keys = secrets.map(deriveKey);
  const current = keys[0] as Key;
  // An 8-hex kid can collide (one in 2^32 per pair), so a kid maps to every key that has it.
  const byKid = new Map<string, Key[]>();
  for (const key of keys) byKid.set(key.kid, [...(byKid.get(key.kid) ?? []), key]);

  return {
    encrypt(plaintext, aad) {
      checkAad(aad);
      if (!plaintext.isWellFormed()) {
        throw new Error("plugboard crypto: the plaintext is not well-formed Unicode");
      }
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, current.key, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(Buffer.from(aad, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [
        VERSION,
        current.kid,
        iv.toString("base64url"),
        ciphertext.toString("base64url"),
        tag.toString("base64url"),
      ].join(".");
    },

    decrypt(envelope, aad) {
      checkAad(aad);
      const parts = envelope.split(".");
      if (parts.length !== 5 || parts[0] !== VERSION) {
        throw new Error(`plugboard crypto: not a ${VERSION} envelope`);
      }
      const [, kid, ivPart, ciphertextPart, tagPart] = parts as [
        string,
        string,
        string,
        string,
        string,
      ];
      if (!KID.test(kid)) throw new Error("plugboard crypto: malformed envelope (kid)");
      const iv = decodePart(ivPart, "iv");
      const ciphertext = decodePart(ciphertextPart, "ciphertext");
      const tag = decodePart(tagPart, "tag");
      if (iv.length !== IV_BYTES) {
        throw new Error("plugboard crypto: malformed envelope (iv length)");
      }
      if (tag.length !== TAG_BYTES) {
        throw new Error("plugboard crypto: malformed envelope (tag length)");
      }

      const candidates = byKid.get(kid);
      if (!candidates) {
        throw new Error(
          `plugboard crypto: unknown key id ${kid}; the secret that encrypted this value is not in config.secret`,
        );
      }
      for (const { key } of candidates) {
        const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
        decipher.setAAD(Buffer.from(aad, "utf8"));
        decipher.setAuthTag(tag);
        try {
          return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
        } catch {
          // Wrong key (kid collision), wrong AAD or tampering: try the next key, then fail below.
        }
      }
      throw new Error(
        "plugboard crypto: decryption failed (the envelope was changed, or it belongs to another purpose or row)",
      );
    },
  };
}
