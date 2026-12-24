// A small zip writer for fixture archives, hand-written like `tar.ts` so tests can build hostile
// archives too: unsafe paths, links, wrong sizes and checksums. No zip64.

import { crc32, deflateRawSync } from "node:zlib";

export interface ZipEntry {
  /** Path inside the archive, exactly as written. A trailing slash makes a directory. */
  path: string;
  /** File content, or the target of a symlink. */
  content?: string | Uint8Array;
  /** Unix mode with the file type bits. Default a plain file 0o100644 or directory 0o040755. */
  mode?: number;
  /** Write the size, CRC or flags given here instead of the real ones. */
  forge?: {
    uncompressedSize?: number;
    crc32?: number;
    flags?: number;
    /** List the data of the entry at this index again instead of storing any. */
    sameDataAs?: number;
  };
}

const encoder = new TextEncoder();
const UTF8_NAMES = 0x0800;

/** Unix mode bits of a symlink, for `ZipEntry.mode`. */
export const ZIP_SYMLINK = 0o120777;

export function zip(entries: readonly ZipEntry[]): Uint8Array<ArrayBuffer> {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  const starts: number[] = [];
  let offset = 0;

  for (const { path, content = "", mode, forge = {} } of entries) {
    if (forge.sameDataAs !== undefined) {
      const header = central[forge.sameDataAs * 5 + 2];
      if (!header) throw new Error("sameDataAs must name an earlier entry");
      const name = Buffer.from(encoder.encode(path));
      const copy = Buffer.from(header);
      copy.writeUInt16LE(name.length, 22);
      starts.push(starts[forge.sameDataAs] as number);
      central.push(...centralHeader(copy, name, mode, starts.at(-1) as number));
      continue;
    }
    const name = encoder.encode(path);
    const data = typeof content === "string" ? encoder.encode(content) : content;
    const packed = deflateRawSync(data);

    // The fields that the local and the central header share, from "version needed" on.
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(forge.flags ?? UTF8_NAMES, 2);
    shared.writeUInt16LE(8, 4); // deflate
    shared.writeUInt16LE(0, 6); // time
    shared.writeUInt16LE(0x5821, 8); // date: 2024-01-01
    shared.writeUInt32LE(forge.crc32 ?? crc32(data), 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(forge.uncompressedSize ?? data.length, 18);
    shared.writeUInt16LE(name.length, 22);

    local.push(signature(0x04034b50), shared, Buffer.from(name), packed);

    starts.push(offset);
    central.push(...centralHeader(shared, Buffer.from(name), mode, offset));
    offset += 4 + shared.length + name.length + packed.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(entries.length, 4);
  end.writeUInt16LE(entries.length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(offset, 12);
  return new Uint8Array(Buffer.concat([...local, directory, signature(0x06054b50), end]));
}

/** The five parts of a central directory header. */
function centralHeader(shared: Buffer, name: Buffer, mode: number | undefined, offset: number) {
  const tail = Buffer.alloc(14);
  const unixMode = mode ?? (name.at(-1) === 0x2f ? 0o040755 : 0o100644);
  tail.writeUInt32LE((unixMode << 16) >>> 0, 6);
  tail.writeUInt32LE(offset, 10);
  const madeByUnix = Buffer.from([20, 3]);
  return [signature(0x02014b50), madeByUnix, shared, tail, name];
}

function signature(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}
