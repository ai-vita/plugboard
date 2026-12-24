// Skill archives (skills.md §3, §6): reading the files of one skill out of a GitHub tarball or an
// uploaded zip, in memory and with every limit enforced while the archive is read. Nothing is
// written to disk; `checkSkillFiles` (skill-package.ts) validates the resulting file set.

import { pipeline } from "node:stream";
import { crc32, createGunzip } from "node:zlib";
import { createTarDecoder } from "modern-tar";
import { type Entry, fromBufferPromise, type ZipFile } from "yauzl";
import { PlugboardError } from "./errors.ts";
import {
  assertSkillPath,
  SKILL_LIMITS,
  SKILL_MD,
  type SkillFileInput,
  skillPathProblem,
} from "./skill-package.ts";

const MB = 1024 * 1024;

/**
 * Bounds on the archive itself (skills.md §6), next to the limits of the skill inside it: a
 * tarball holds the whole repository, and gzip can expand a thousandfold.
 */
export const ARCHIVE_LIMITS = {
  /** Compressed bytes of a GitHub tarball. */
  tarballBytes: 100 * MB,
  /** Uncompressed bytes of a GitHub tarball. */
  expandedBytes: 512 * MB,
  /** Entries of a GitHub tarball. */
  entries: 100_000,
  /** Bytes of an uploaded zip; the HTTP body cap (security.md §3) covers the form around it. */
  zipBytes: 6 * MB,
} as const;

/** Test seam: smaller archive bounds. Production code uses `ARCHIVE_LIMITS`. */
export type ArchiveLimits = { [K in keyof typeof ARCHIVE_LIMITS]: number };

type IssuePath = (string | number)[];

export function invalidInput(message: string, path: IssuePath): PlugboardError<"validation"> {
  return new PlugboardError("validation", message, {
    issues: [{ code: "custom", path, message }],
  });
}

function tooLarge(message: string, limit: number): PlugboardError<"too_large"> {
  return new PlugboardError("too_large", message, { limit });
}

/** Collects the files of one skill, refusing each one as soon as it breaks a limit of §6. */
class FileCollector {
  readonly files: SkillFileInput[] = [];
  #bytes = 0;

  /** `declaredSize` is the archive's claim; the bytes that arrive are counted again. */
  async add(path: string, declaredSize: number, body: AsyncIterable<Uint8Array>): Promise<void> {
    if (this.files.length >= SKILL_LIMITS.files) {
      throw tooLarge(`A skill has at most ${SKILL_LIMITS.files} files`, SKILL_LIMITS.files);
    }
    this.#check(path, declaredSize);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body) {
      size += chunk.byteLength;
      this.#check(path, size);
      chunks.push(chunk);
    }
    this.#bytes += size;
    this.files.push({ path, content: concat(chunks, size) });
  }

  #check(path: string, size: number): void {
    if (size > SKILL_LIMITS.fileBytes) {
      throw tooLarge(`${path} is larger than 1 MB`, SKILL_LIMITS.fileBytes);
    }
    if (this.#bytes + size > SKILL_LIMITS.totalBytes) {
      throw tooLarge("A skill is at most 5 MB in total", SKILL_LIMITS.totalBytes);
    }
  }
}

function concat(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

// ---------------------------------------------------------------------------
// GitHub tarballs

interface TarballEntry {
  /** Path in the repository, without the archive's top directory or a trailing slash. */
  path: string;
  type: string;
  size: number;
  body: ReadableStream<Uint8Array>;
}

/**
 * Calls `visit` for every entry of a gzipped GitHub tarball, in order. `visit` may read the body;
 * whatever it leaves unread is skipped. GitHub puts everything in one top directory, so an entry
 * outside it, an absolute path or a `..` segment means a forged archive and fails the whole read.
 */
async function eachTarballEntry(
  tarball: ReadableStream<Uint8Array>,
  limits: ArchiveLimits,
  visit: (entry: TarballEntry) => Promise<void>,
): Promise<void> {
  // Node's gunzip and not DecompressionStream, which on Node 22 takes in the whole download
  // however slowly it is read. The callback is where pipeline reports errors that the gunzip
  // stream raises too, so it has nothing to do.
  const gunzip = pipeline(limitBytes(tarball, limits.tarballBytes), createGunzip(), () => {});
  const entries = toWebStream(limitBytes(gunzip, limits.expandedBytes)).pipeThrough(
    createTarDecoder({ strict: true }),
  );
  let top: string | undefined;
  let count = 0;
  const reader = entries.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      count += 1;
      if (count > limits.entries) {
        throw tooLarge("The repository archive has too many entries", limits.entries);
      }
      const { header, body } = value;
      const segments = header.name.replace(/\/+$/, "").split("/");
      top ??= segments[0];
      if (segments[0] === "" || segments[0] !== top || segments.includes("..")) {
        throw invalidInput(`The archive has an unsafe path: ${header.name}`, ["files"]);
      }
      const path = segments.slice(1).join("/");
      if (path !== "") {
        await visit({ path, type: header.type ?? "file", size: header.size, body });
      }
      // Read what is left instead of cancelling it: modern-tar 0.8.7 reads ahead, and cancelling
      // a body can cut off the next entry, whose body then never ends.
      await body.pipeTo(new WritableStream());
    }
  } catch (error) {
    // Stops the download too, at its next chunk: the pipes pass the cancellation up to it.
    await reader.cancel(error).catch(() => {});
    throw error;
  }
}

async function* limitBytes(
  source: AsyncIterable<Uint8Array>,
  limit: number,
): AsyncGenerator<Uint8Array> {
  let seen = 0;
  for await (const chunk of source) {
    seen += chunk.byteLength;
    if (seen > limit) throw tooLarge("The repository archive is too large", limit);
    yield chunk;
  }
}

/** A stream that asks `source` for a chunk only when one is wanted, and ends it when cancelled. */
function toWebStream(source: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream(
    {
      async pull(controller) {
        const { done, value } = await source.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel() {
        await source.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * The files under `dir` ("" = the repository root) of a GitHub tarball, with paths relative to
 * it. Links and devices are refused under `dir` and on the way to it; elsewhere in the
 * repository they are skipped like every other entry, because nothing reads them.
 */
export async function readTarballDir(
  tarball: ReadableStream<Uint8Array>,
  dir: string,
  limits: ArchiveLimits = ARCHIVE_LIMITS,
): Promise<SkillFileInput[]> {
  const collector = new FileCollector();
  const prefix = dir === "" ? "" : `${dir}/`;
  await eachTarballEntry(tarball, limits, async ({ path, type, size, body }) => {
    const inside = path.startsWith(prefix);
    const onTheWay = path === dir || prefix.startsWith(`${path}/`);
    if (!inside && !onTheWay) return;
    if (type === "directory") return;
    if (type !== "file") {
      throw invalidInput(`${path} is a ${type}; only plain files are allowed`, ["files", path]);
    }
    if (!inside) return;
    const relative = path.slice(prefix.length);
    assertSkillPath(relative, ["files", relative, "path"]);
    await collector.add(relative, size, body);
  });
  return collector.files;
}

/**
 * The folder of the skill called `skill` in a GitHub tarball, or null. skills.sh names a skill by
 * the `name` in its `SKILL.md`, which is often not the folder's name, so names win over folder
 * names; among equals the shallowest folder wins, then the first in path order.
 */
export async function findSkillDir(
  tarball: ReadableStream<Uint8Array>,
  skill: string,
  limits: ArchiveLimits = ARCHIVE_LIMITS,
): Promise<string | null> {
  // A name without a single letter or digit has an empty slug, which matches nothing but itself.
  const wanted = slug(skill);
  const matches = (name: string) => name === skill || (wanted !== "" && slug(name) === wanted);
  const found: { dir: string; byName: boolean }[] = [];
  await eachTarballEntry(tarball, limits, async ({ path, type, size, body }) => {
    const segments = path.split("/");
    if (segments.pop() !== SKILL_MD || type !== "file" || size > SKILL_LIMITS.fileBytes) return;
    const dir = segments.join("/");
    if (dir !== "" && skillPathProblem(dir)) return;
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    const name = declaredName(new TextDecoder().decode(concat(chunks, size)));
    if (name !== null && matches(name)) found.push({ dir, byName: true });
    else if (matches(segments.at(-1) ?? "")) found.push({ dir, byName: false });
  });
  const depth = (dir: string) => (dir === "" ? 0 : dir.split("/").length);
  found.sort(
    (a, b) =>
      Number(b.byName) - Number(a.byName) ||
      depth(a.dir) - depth(b.dir) ||
      (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0),
  );
  return found[0]?.dir ?? null;
}

/**
 * The `name` line of a `SKILL.md`, read leniently: this only finds the folder, and the skill is
 * validated in full when its files are read, so an invalid one is reported and not "not found".
 */
function declaredName(text: string): string | null {
  const block = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(
    text.slice(0, SKILL_LIMITS.frontmatterBytes),
  )?.[1];
  const value = block && /^name:[ \t]*(.*)$/m.exec(block)?.[1];
  if (!value) return null;
  // A quoted value ends at its quote; a plain one ends before a comment.
  return /^(["'])(.*?)\1/.exec(value)?.[2] ?? value.replace(/(^|\s)#.*$/, "").trim();
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// ---------------------------------------------------------------------------
// Uploaded zips

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;

/** Finder and Explorer add these to every archive; they are never part of a skill. */
function isSystemJunk(path: string): boolean {
  return path.startsWith("__MACOSX/") || /(^|\/)(\.DS_Store|Thumbs\.db)$/.test(path);
}

/**
 * The files of an uploaded zip. A single top-level directory is stripped (skills.md §3). The
 * central directory is read first, so an archive with links, unsafe paths or too many files fails
 * before anything is decompressed.
 */
export async function readZip(
  bytes: Uint8Array,
  limits: ArchiveLimits = ARCHIVE_LIMITS,
): Promise<SkillFileInput[]> {
  if (bytes.byteLength > limits.zipBytes) {
    throw tooLarge("The zip is too large", limits.zipBytes);
  }
  try {
    const zip = await fromBufferPromise(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      { strictFileNames: true, validateEntrySizes: true },
    );
    const entries: { name: string; entry: Entry }[] = [];
    let packed = 0;
    for await (const entry of zip.eachEntry()) {
      const name = entryName(entry);
      if (isSystemJunk(name) || !isZipFile(name, entry)) continue;
      if (entries.length >= SKILL_LIMITS.files) {
        throw tooLarge(`A skill has at most ${SKILL_LIMITS.files} files`, SKILL_LIMITS.files);
      }
      packed += entry.compressedSize;
      entries.push({ name, entry });
    }
    // Entries can share their data to make a small zip expensive to read; real ones never do.
    if (packed > bytes.byteLength) throw new Error("its entries overlap");
    const strip = commonTopDir(entries.map((e) => e.name)).length;
    const collector = new FileCollector();
    for (const { name, entry } of entries) {
      const path = name.slice(strip);
      assertSkillPath(path, ["file", path, "path"]);
      await collector.add(path, entry.uncompressedSize, zipEntryBody(zip, entry));
    }
    return collector.files;
  } catch (error) {
    if (error instanceof PlugboardError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw invalidInput(`Not a valid zip: ${reason}`, ["file"]);
  }
}

/**
 * The entry's path. Without the UTF-8 flag a name is cp437 by the zip specification, but macOS
 * writes UTF-8 names and leaves the flag out, so a name that is valid UTF-8 is read as that.
 * Either way the path is checked again as a skill path.
 */
function entryName(entry: Entry): string {
  const flagged = (entry.generalPurposeBitFlag & 0x800) !== 0;
  const hasUnicodePath = entry.extraFields.some((field) => field.id === 0x7075);
  if (flagged || hasUnicodePath) return entry.fileName;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.fileNameRaw);
  } catch {
    return entry.fileName;
  }
}

/** False for a directory; throws for anything that is not a plain file (skills.md §6). */
function isZipFile(name: string, entry: Entry): boolean {
  // Unix permissions and file type are in the high half, whatever system wrote the archive.
  const type = (entry.externalFileAttributes >>> 16) & S_IFMT;
  const isDirectory = name.endsWith("/");
  if (type !== 0 && type !== (isDirectory ? S_IFDIR : S_IFREG)) {
    throw invalidInput(`${name} is not a plain file (a link or a device)`, ["file", name]);
  }
  return !isDirectory;
}

/** The one directory every path is in, with its slash, or "" when there is none. */
function commonTopDir(paths: readonly string[]): string {
  const first = paths[0] ?? "";
  const top = first.slice(0, first.indexOf("/") + 1);
  return top !== "" && paths.every((path) => path.startsWith(top)) ? top : "";
}

/** The decompressed bytes of an entry, checked against its CRC at the end. */
async function* zipEntryBody(zip: ZipFile, entry: Entry): AsyncGenerator<Uint8Array> {
  let sum = 0;
  for await (const chunk of await zip.openReadStreamPromise(entry)) {
    sum = crc32(chunk as Buffer, sum);
    yield chunk as Buffer;
  }
  if (sum !== entry.crc32) throw new Error(`${entry.fileName} is damaged (CRC mismatch)`);
}
