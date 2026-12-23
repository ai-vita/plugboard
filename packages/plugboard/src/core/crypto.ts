// Owner: the encryption issue (#3). AES-256-GCM with HKDF-derived, versioned keys (auth.md §3.1).

import { notImplemented } from "./errors.ts";
import type { Crypto } from "./types.ts";

/** The first secret encrypts; every secret decrypts, chosen by the envelope's key id. */
export function createCrypto(_secrets: string[]): Crypto {
  return notImplemented("createCrypto");
}
