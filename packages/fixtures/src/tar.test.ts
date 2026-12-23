import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { tar, tarGz } from "./tar.ts";

/** Lists an archive with the system tar (GNU tar on CI), as `type path` lines. */
function list(archive: Uint8Array): string[] {
  return execFileSync("tar", ["--quoting-style=literal", "-tvzf", "-"], {
    input: archive,
    stdio: ["pipe", "pipe", "pipe"],
  })
    .toString()
    .trim()
    .split("\n")
    .map((line) => {
      const fields = line.split(/\s+/);
      return `${fields[0]?.[0]} ${fields.slice(5).join(" ")}`;
    });
}

describe("tar", () => {
  it("writes blocks of 512 bytes with a valid checksum and an end marker", () => {
    const archive = tar([{ path: "a.txt", content: "hello" }]);
    expect(archive.length % 512).toBe(0);
    expect(archive.length).toBe(512 * 4); // header, content, two zero blocks
    const header = archive.subarray(0, 512);
    const stored = Number.parseInt(Buffer.from(header.subarray(148, 154)).toString(), 8);
    const sum = header.reduce((acc, byte, i) => acc + (i >= 148 && i < 156 ? 0x20 : byte), 0);
    expect(stored).toBe(sum);
    expect(Buffer.from(header.subarray(257, 263)).toString()).toBe("ustar\0");
  });

  it("puts long paths and link targets in pax extended headers", () => {
    const longPath = `${"segment-".repeat(70)}file.md`; // over 512 bytes
    const longDir = `${"d".repeat(120)}/`; // one name segment over 100 bytes
    const longTarget = `/${"t".repeat(150)}`;
    const split = `${"p".repeat(120)}/${"n".repeat(90)}`; // fits ustar's prefix and name
    const entries = list(
      tarGz([
        { path: longPath, content: "x" },
        { path: longDir, type: "directory" },
        { path: "link", type: "symlink", target: longTarget },
        { path: split, content: "y" },
      ]),
    );
    expect(entries).toEqual([
      `- ${longPath}`,
      `d ${longDir}`,
      `l link -> ${longTarget}`,
      `- ${split}`,
    ]);
  });

  it("counts pax record lengths in bytes", () => {
    const path = `${"é".repeat(80)}/${"ü".repeat(60)}.md`;
    expect(list(tarGz([{ path, content: "z" }]))).toEqual([`- ${path}`]);
  });

  it("writes device and FIFO entries", () => {
    const entries = list(
      tarGz([
        { path: "char", type: "chardev" },
        { path: "block", type: "blockdev" },
        { path: "pipe", type: "fifo" },
      ]),
    );
    expect(entries.map((e) => e.split(" ")[0])).toEqual(["c", "b", "p"]);
  });
});
