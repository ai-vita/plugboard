import { randomBytes } from "node:crypto";

/** Id prefixes (contracts.md §6): connector, connection, skill, access token. */
export type IdPrefix = "con" | "cnx" | "skl" | "pat";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Encodes bytes as Crockford base32, most significant bit first, left-padded to `length`. */
export function crockfordBase32(bytes: Uint8Array, length: number): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let out = "";
  for (let i = 0; i < length; i++) {
    out = CROCKFORD[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out;
}

/** `${prefix}_` + 26 Crockford base32 characters from 16 random bytes (contracts.md §6). */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${crockfordBase32(randomBytes(16), 26)}`;
}
