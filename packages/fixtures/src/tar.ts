// A small ustar writer for fixture archives. Hand-written rather than a dependency so tests can
// build hostile archives too: absolute or `..` paths, symlinks, hard links and devices. Paths and
// link targets that do not fit ustar's fields go in a pax extended header, as GitHub does.

import { gzipSync } from "node:zlib";

export interface TarEntry {
  /** Path inside the archive, exactly as written (the GitHub fixture prefixes the top directory). */
  path: string;
  /** Default `file`. */
  type?: "file" | "directory" | "symlink" | "link" | "chardev" | "blockdev" | "fifo";
  /** File content. Ignored for other types. */
  content?: string | Uint8Array;
  /** Target of a symlink or hard link. */
  target?: string;
  /** Default 0o644 for files, 0o755 for directories and 0o777 for the rest. */
  mode?: number;
}

const BLOCK = 512;
const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).length;

const TYPE_FLAGS = {
  file: "0",
  link: "1",
  symlink: "2",
  chardev: "3",
  blockdev: "4",
  directory: "5",
  fifo: "6",
} as const;

function writeString(header: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = encoder.encode(value);
  if (bytes.length > length) throw new Error(`tar field too long: ${value}`);
  header.set(bytes, offset);
}

function writeOctal(header: Uint8Array, offset: number, length: number, value: number): void {
  writeString(header, offset, length, `${value.toString(8).padStart(length - 1, "0")}\0`);
}

/** Splits a path into ustar's prefix and name fields, or returns undefined if it cannot fit. */
function splitPath(path: string): { prefix: string; name: string } | undefined {
  if (byteLength(path) <= 100) return { prefix: "", name: path };
  // Search from the last slash that is not a directory's trailing one.
  for (let i = path.lastIndexOf("/", path.length - 2); i > 0; i = path.lastIndexOf("/", i - 1)) {
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (byteLength(prefix) <= 155 && byteLength(name) <= 100) return { prefix, name };
  }
  return undefined;
}

/** Cuts a string to at most `max` bytes without splitting a character. */
function truncate(value: string, max: number): string {
  let out = value;
  while (byteLength(out) > max) out = out.slice(0, -1);
  return out;
}

function header(
  path: string,
  typeflag: string,
  size: number,
  mode: number,
  target = "",
): Uint8Array {
  const h = new Uint8Array(BLOCK);
  // A path or target that does not fit is written whole in a pax header before this one;
  // the ustar fields then hold a cut copy, as other writers do.
  const { prefix, name } = splitPath(path) ?? { prefix: "", name: truncate(path, 100) };
  writeString(h, 0, 100, name);
  writeOctal(h, 100, 8, mode);
  writeOctal(h, 108, 8, 0); // uid
  writeOctal(h, 116, 8, 0); // gid
  writeOctal(h, 124, 12, size);
  writeOctal(h, 136, 12, 1_700_000_000); // fixed mtime keeps archives reproducible
  writeString(h, 156, 1, typeflag);
  writeString(h, 157, 100, truncate(target, 100));
  writeString(h, 257, 6, "ustar\0");
  writeString(h, 263, 2, "00");
  writeOctal(h, 329, 8, 0); // devmajor
  writeOctal(h, 337, 8, 0); // devminor
  writeString(h, 345, 155, prefix);
  // Checksum: the sum of all header bytes with the checksum field read as spaces.
  h.fill(0x20, 148, 156);
  const sum = h.reduce((acc, byte) => acc + byte, 0);
  writeString(h, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return h;
}

function padded(data: Uint8Array): Uint8Array[] {
  const rest = data.length % BLOCK;
  return rest === 0 ? [data] : [data, new Uint8Array(BLOCK - rest)];
}

/** One pax record, `<length> <key>=<value>\n`, where the length counts the whole record in bytes. */
function paxRecord(key: string, value: string): string {
  const line = ` ${key}=${value}\n`;
  let length = byteLength(line) + 1;
  while (byteLength(`${length}${line}`) !== length) length = byteLength(`${length}${line}`);
  return `${length}${line}`;
}

function paxHeader(name: string, typeflag: "g" | "x", records: string[]): Uint8Array[] {
  const body = encoder.encode(records.join(""));
  return [header(name, typeflag, body.length, 0o644), ...padded(body)];
}

/** Builds an uncompressed tar archive. `globalComment` adds GitHub's pax global header. */
export function tar(entries: readonly TarEntry[], globalComment?: string): Uint8Array<ArrayBuffer> {
  // GitHub puts the commit in a pax global header (`comment=<sha>`).
  const parts: Uint8Array[] = globalComment
    ? paxHeader("pax_global_header", "g", [paxRecord("comment", globalComment)])
    : [];
  for (const entry of entries) {
    const type = entry.type ?? "file";
    const target = entry.target ?? "";
    const records: string[] = [];
    if (!splitPath(entry.path)) records.push(paxRecord("path", entry.path));
    if (byteLength(target) > 100) records.push(paxRecord("linkpath", target));
    if (records.length > 0) parts.push(...paxHeader("././@PaxHeader", "x", records));

    if (type === "file") {
      const content =
        typeof entry.content === "string"
          ? encoder.encode(entry.content)
          : (entry.content ?? new Uint8Array());
      parts.push(
        header(entry.path, TYPE_FLAGS.file, content.length, entry.mode ?? 0o644),
        ...padded(content),
      );
    } else {
      const mode = entry.mode ?? (type === "directory" ? 0o755 : 0o777);
      parts.push(header(entry.path, TYPE_FLAGS[type], 0, mode, target));
    }
  }
  parts.push(new Uint8Array(BLOCK * 2)); // end-of-archive marker
  return new Uint8Array(Buffer.concat(parts));
}

/** Builds a gzip-compressed tar archive. */
export function tarGz(
  entries: readonly TarEntry[],
  globalComment?: string,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array(gzipSync(tar(entries, globalComment)));
}
