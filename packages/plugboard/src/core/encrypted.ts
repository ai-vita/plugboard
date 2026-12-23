import type { Crypto, Encrypted } from "./types.ts";

/** AADs of auth.md §3.1: each envelope is bound to its purpose and row. */
export const aad = {
  connectionSecrets: (connectionId: string) => `connection-secrets:${connectionId}`,
  connectorClient: (connectorId: string) => `connector-client:${connectorId}`,
  oauthFlow: (state: string) => `oauth-flow:${state}`,
} as const;

export function encryptJson<T>(crypto: Crypto, value: T, aadValue: string): Encrypted<T> {
  return crypto.encrypt(JSON.stringify(value), aadValue) as Encrypted<T>;
}

export function decryptJson<T>(crypto: Crypto, envelope: Encrypted<T>, aadValue: string): T {
  return JSON.parse(crypto.decrypt(envelope, aadValue)) as T;
}
