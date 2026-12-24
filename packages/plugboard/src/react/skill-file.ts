// Skill files in the query cache (client.md §1). `GET /skills/:id/files/*path` answers bytes and
// not JSON, so the cache's loader tells those keys apart here.

import { type PlugboardClient, PlugboardClientError, routePath } from "./client.ts";

export interface SkillFileContent {
  /** Null for a file that is not text: not UTF-8, or with a NUL. */
  text: string | null;
  /** In bytes. */
  size: number;
}

/** The route of one file of a skill, with each segment of `path` encoded on its own. */
export function skillFilePath(id: string, path: string): string {
  const segments = path.split("/");
  // The router would answer these with "Not found", and URL resolution would collapse the dots.
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    const message = `Not a valid file path: ${path}`;
    throw new PlugboardClientError("validation", message, 0, {
      issues: [{ code: "invalid_path", path: ["path"], message }],
    });
  }
  return `${routePath("/skills/:id", { id })}/files/${segments.map(encodeURIComponent).join("/")}`;
}

/** The bytes as text that encodes to the same bytes again, a byte-order mark included. */
export function skillFileContent(bytes: Uint8Array): SkillFileContent {
  let text: string | null;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    text = null;
  }
  return { text: text?.includes("\0") ? null : text, size: bytes.byteLength };
}

/** What the provider's cache loads for a key. */
export async function loadKey(client: PlugboardClient, key: string): Promise<unknown> {
  if (/^\/skills\/[^/?]+\/files\//.test(key)) {
    return skillFileContent(await client.requestBytes("GET", key));
  }
  return client.request("GET", key);
}
