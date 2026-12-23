// Allowed values of the enum columns, checked against the core types. Both dialects store them
// as varchar, so adding a value later needs no ALTER TYPE (data-model.md).

import type { AuthType, ConnectionStatus, ConnectorSource, Sharing } from "../core/types.ts";

export const SOURCES = [
  "curated",
  "registry",
  "custom",
] as const satisfies readonly ConnectorSource[];
export const SHARING = ["shared", "personal", "both"] as const satisfies readonly Sharing[];
export const STATUSES = [
  "pending",
  "active",
  "needs_reauth",
] as const satisfies readonly ConnectionStatus[];
export const AUTH_TYPES = ["none", "headers", "oauth"] as const satisfies readonly AuthType[];

/** Binary columns hand Buffers to drivers: some read a plain Uint8Array as an array or text. */
export function toBuffer(value: Uint8Array): Buffer {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

/** Drivers hand back a Buffer (a Uint8Array subclass); return a plain Uint8Array copy. */
export function fromBuffer(value: Uint8Array): Uint8Array {
  return new Uint8Array(value);
}
