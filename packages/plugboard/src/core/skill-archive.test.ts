import { gzipSync } from "node:zlib";
import { type TarEntry, tar, tarGz, ZIP_SYMLINK, zip } from "@ai-vita/plugboard-fixtures";
import { describe, expect, test } from "vitest";
import {
  ARCHIVE_LIMITS,
  type ArchiveLimits,
  findSkillDir,
  readTarballDir,
  readZip,
} from "./skill-archive.ts";
import { SKILL_LIMITS, type SkillFileInput } from "./skill-package.ts";

const MB = 1024 * 1024;
const TOP = "repo-0123abc";
const decoder = new TextDecoder();
const skillMd = (name: string) => `---\nname: ${name}\ndescription: Does things\n---\n`;

/** A tarball with GitHub's layout; `path`s are relative to the repository. */
function repo(entries: TarEntry[]): Uint8Array<ArrayBuffer> {
  return tarGz(
    [
      { path: `${TOP}/`, type: "directory" },
      ...entries.map((e) => ({ ...e, path: `${TOP}/${e.path}` })),
    ],
    "0123abc",
  );
}

/** A response body that arrives in small pieces, and records whether it was cancelled. */
function streamOf(bytes: Uint8Array, size = 1000) {
  const state = { cancelled: false, sent: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.sent >= bytes.byteLength) return controller.close();
      controller.enqueue(bytes.slice(state.sent, state.sent + size));
      state.sent += size;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

const text = (files: SkillFileInput[]) =>
  Object.fromEntries(files.map((f) => [f.path, decoder.decode(f.content)]));

const read = (bytes: Uint8Array, dir = "", limits: ArchiveLimits = ARCHIVE_LIMITS) =>
  readTarballDir(streamOf(bytes).stream, dir, limits);

describe("readTarballDir", () => {
  test("keeps the files under the folder, with paths relative to it", async () => {
    const bytes = repo([
      { path: "README.md", content: "root" },
      { path: "skills/", type: "directory" },
      { path: "skills/pdf/", type: "directory" },
      { path: "skills/pdf/SKILL.md", content: "pdf" },
      { path: "skills/pdf/references/", type: "directory" },
      { path: "skills/pdf/references/a.md", content: "a" },
      { path: "skills/pdf/empty.txt", content: "" },
      { path: "skills/pdf-extra/SKILL.md", content: "other" },
    ]);
    expect(text(await read(bytes, "skills/pdf"))).toEqual({
      "SKILL.md": "pdf",
      "references/a.md": "a",
      "empty.txt": "",
    });
    expect(Object.keys(text(await read(bytes)))).toEqual([
      "README.md",
      "skills/pdf/SKILL.md",
      "skills/pdf/references/a.md",
      "skills/pdf/empty.txt",
      "skills/pdf-extra/SKILL.md",
    ]);
    expect(await read(bytes, "nope")).toEqual([]);
  });

  test("reads content larger than one chunk, and long pax paths", async () => {
    const big = new Uint8Array(300_000).map((_, i) => i % 251);
    const long = `${"d".repeat(120)}/${"f".repeat(180)}.bin`;
    const files = await read(repo([{ path: long, content: big }]));
    expect(files.map((f) => f.path)).toEqual([long]);
    expect(Buffer.compare(files[0]?.content as Uint8Array, big)).toBe(0);
  });

  test("small skipped files before larger wanted ones do not stall the reader", async () => {
    // Each pair used to hang: skipping the first body cut off the next one. The sizes straddle
    // what one gunzip chunk holds.
    const sizes = [10, 1_000, 15_000, 16_384, 40_000, 200_000];
    const entries = sizes.flatMap((size, i) => [
      { path: `other/${i}.txt`, content: "x".repeat((i * 700) % 1500) },
      { path: `s/${size}.txt`, content: "y".repeat(size) },
    ]);
    for (const chunk of [100, 16_384, 1_000_000]) {
      const files = await readTarballDir(streamOf(repo(entries), chunk).stream, "s");
      expect(files.map((f) => f.content.byteLength)).toEqual(sizes);
    }
    const skills = [
      { path: "README.md", content: "short" },
      { path: "s/SKILL.md", content: `${skillMd("wanted")}${"y".repeat(40_000)}` },
    ];
    expect(await findSkillDir(streamOf(repo(skills)).stream, "wanted")).toBe("s");
  });

  test.each([
    ["a parent segment", `${TOP}/../evil.md`],
    ["a parent segment outside the folder", `${TOP}/other/../../evil.md`],
    ["an absolute path", "/etc/passwd"],
    ["a path outside the top directory", "evil.md"],
  ])("fails the archive for %s", async (_, path) => {
    const bytes = tarGz([
      { path: `${TOP}/skill/SKILL.md`, content: skillMd("x") },
      { path, content: "evil" },
    ]);
    await expect(read(bytes, "skill")).rejects.toMatchObject({ code: "validation" });
  });

  test.each(["symlink", "link", "chardev", "blockdev", "fifo"] as const)(
    "refuses a %s in the folder and skips one elsewhere",
    async (type) => {
      const bytes = repo([
        { path: "AGENTS.md", type, target: "CLAUDE.md" },
        { path: "good/SKILL.md", content: "good" },
        { path: "bad/SKILL.md", content: "bad" },
        { path: "bad/x", type, target: "/etc/passwd" },
      ]);
      expect(text(await read(bytes, "good"))).toEqual({ "SKILL.md": "good" });
      await expect(read(bytes, "bad")).rejects.toMatchObject({
        code: "validation",
        details: { issues: [expect.objectContaining({ path: ["files", "bad/x"] })] },
      });
    },
  );

  test("names the link when the folder itself, or one above it, is a link", async () => {
    const bytes = repo([{ path: "skills", type: "symlink", target: "elsewhere" }]);
    await expect(read(bytes, "skills")).rejects.toThrow(/skills is a symlink/);
    await expect(read(bytes, "skills/pdf")).rejects.toThrow(/skills is a symlink/);
  });

  test("a path the skill rules refuse fails only inside the folder", async () => {
    const bytes = repo([
      { path: "odd\\name.md", content: "x" },
      { path: "good/SKILL.md", content: "good" },
      { path: "bad/a\\b.md", content: "x" },
    ]);
    expect(text(await read(bytes, "good"))).toEqual({ "SKILL.md": "good" });
    await expect(read(bytes, "bad")).rejects.toMatchObject({ code: "validation" });
  });

  test("enforces the skill limits while reading, in the folder only", async () => {
    const full = new Uint8Array(MB);
    const tooBig = repo([
      { path: "big.bin", content: new Uint8Array(MB + 1) },
      { path: "s/SKILL.md", content: "ok" },
    ]);
    expect(text(await read(tooBig, "s"))).toEqual({ "SKILL.md": "ok" });
    await expect(read(tooBig)).rejects.toMatchObject({
      code: "too_large",
      details: { limit: SKILL_LIMITS.fileBytes },
    });

    const five = Array.from({ length: 5 }, (_, i) => ({ path: `f${i}`, content: full }));
    expect(await read(repo(five))).toHaveLength(5);
    await expect(read(repo([...five, { path: "one-more", content: "x" }]))).rejects.toMatchObject({
      code: "too_large",
      details: { limit: SKILL_LIMITS.totalBytes },
    });

    const many = Array.from({ length: 501 }, (_, i) => ({ path: `f${i}`, content: "" }));
    expect(await read(repo(many.slice(1)))).toHaveLength(500);
    await expect(read(repo(many))).rejects.toMatchObject({
      code: "too_large",
      details: { limit: SKILL_LIMITS.files },
    });
  });

  test("bounds the archive itself: download, expansion and entries", async () => {
    const bytes = repo([
      { path: "zeros.bin", content: new Uint8Array(4 * MB) },
      { path: "s/SKILL.md", content: "ok" },
    ]);
    await expect(read(bytes, "s", { ...ARCHIVE_LIMITS, tarballBytes: 1000 })).rejects.toMatchObject(
      { code: "too_large", details: { limit: 1000 } },
    );
    await expect(read(bytes, "s", { ...ARCHIVE_LIMITS, expandedBytes: MB })).rejects.toMatchObject({
      code: "too_large",
      details: { limit: MB },
    });
    await expect(read(bytes, "s", { ...ARCHIVE_LIMITS, entries: 2 })).rejects.toMatchObject({
      code: "too_large",
      details: { limit: 2 },
    });
  });

  test("stops the download when it gives up", async () => {
    // Random bytes, so the archive does not compress to a single chunk.
    const noise = Uint8Array.from({ length: 3 * MB }, () => Math.floor(Math.random() * 256));
    const bytes = repo([
      { path: "a.bin", content: new Uint8Array(MB + 1) },
      { path: "b.bin", content: noise },
    ]);
    const { stream, state } = streamOf(bytes);
    await expect(readTarballDir(stream, "")).rejects.toMatchObject({ code: "too_large" });
    await expect.poll(() => state.cancelled).toBe(true);
    // The download waits for its reader, so little of it was taken in.
    expect(state.sent).toBeLessThan(MB);
  });

  test("a truncated or broken archive is an error, not a short skill", async () => {
    const plain = tar([
      { path: `${TOP}/SKILL.md`, content: "ok" },
      { path: `${TOP}/b.md`, content: "b".repeat(2000) },
    ]);
    await expect(read(new Uint8Array(gzipSync(plain.slice(0, 1600))))).rejects.toThrow();
    const gz = gzipSync(plain);
    await expect(read(new Uint8Array(gz.subarray(0, gz.length - 12)))).rejects.toThrow();
    await expect(read(new TextEncoder().encode("not gzip"))).rejects.toThrow();
  });
});

describe("findSkillDir", () => {
  const find = (entries: TarEntry[], skill: string) =>
    findSkillDir(streamOf(repo(entries)).stream, skill);

  test("matches the name in SKILL.md before the folder name", async () => {
    const entries = [
      { path: "skills/react/SKILL.md", content: skillMd("vercel-react") },
      { path: "skills/vercel-react/SKILL.md", content: skillMd("something-else") },
    ];
    expect(await find(entries, "vercel-react")).toBe("skills/react");
    expect(await find(entries, "react")).toBe("skills/react");
    expect(await find(entries, "missing")).toBeNull();
  });

  test("finds quoted and spaced names, and a skill at the root", async () => {
    expect(await find([{ path: "SKILL.md", content: skillMd('"My Skill"') }], "my-skill")).toBe("");
    expect(
      await find([{ path: "a/SKILL.md", content: "\uFEFF---\r\nname: x\r\n---\r\n" }], "x"),
    ).toBe("a");
  });

  test("reads a plain name up to a comment", async () => {
    const entries = [
      { path: "tools/SKILL.md", content: skillMd("pdf # the tool") },
      { path: "old/pdf/SKILL.md", content: skillMd("legacy") },
    ];
    expect(await find(entries, "pdf")).toBe("tools");
  });

  test("a name without letters or digits matches only itself", async () => {
    const entries = [
      { path: "SKILL.md", content: skillMd("payroll") },
      { path: "extra/翻译/SKILL.md", content: skillMd("翻译") },
    ];
    expect(await find(entries, "写作")).toBeNull();
    expect(await find(entries, "???")).toBeNull();
    expect(await find(entries, "翻译")).toBe("extra/翻译");
  });

  test("prefers the shallowest folder, then path order", async () => {
    const at = (path: string) => ({ path: `${path}/SKILL.md`, content: skillMd("dup") });
    expect(await find([at(".claude/skills/dup"), at("z/dup"), at("b/dup")], "dup")).toBe("b/dup");
  });

  test("skips links called SKILL.md and folders that could not be installed", async () => {
    expect(
      await find(
        [
          { path: "dup/SKILL.md", type: "symlink", target: "../x" },
          { path: "a\\b/SKILL.md", content: skillMd("dup") },
        ],
        "dup",
      ),
    ).toBeNull();
  });
});

describe("readZip", () => {
  test("strips a single top-level directory and ignores Finder's extras", async () => {
    const files = [
      { path: "pdf/", content: "" },
      { path: "pdf/SKILL.md", content: "pdf" },
      { path: "pdf/references/a.md", content: "a" },
    ];
    const expected = { "SKILL.md": "pdf", "references/a.md": "a" };
    expect(text(await readZip(zip(files)))).toEqual(expected);
    expect(
      text(
        await readZip(
          zip([
            ...files,
            { path: "pdf/.DS_Store", content: "x" },
            { path: "__MACOSX/pdf/._SKILL.md", content: "x" },
          ]),
        ),
      ),
    ).toEqual(expected);
  });

  test("keeps paths when there is no single top-level directory", async () => {
    expect(
      Object.keys(
        text(
          await readZip(
            zip([
              { path: "SKILL.md", content: "x" },
              { path: "references/a.md", content: "a" },
            ]),
          ),
        ),
      ),
    ).toEqual(["SKILL.md", "references/a.md"]);
    // Only the top directory goes; "refs" below it stays even when it holds everything.
    expect(Object.keys(text(await readZip(zip([{ path: "top/refs/a.md" }]))))).toEqual([
      "refs/a.md",
    ]);
  });

  test.each([
    ["a parent segment", { path: "../evil.md" }],
    ["an inner parent segment", { path: "a/../../evil.md" }],
    ["an absolute path", { path: "/etc/passwd" }],
    ["a drive letter", { path: "C:/evil.md" }],
    ["backslashes", { path: "a\\evil.md" }],
    ["a symlink", { path: "link", content: "/etc/passwd", mode: ZIP_SYMLINK }],
    ["a device", { path: "dev", mode: 0o020644 }],
    ["an encrypted file", { path: "secret", content: "x", forge: { flags: 1 } }],
    ["a wrong checksum", { path: "bad", content: "x", forge: { crc32: 1 } }],
    ["a size that is too small", { path: "liar", content: "xxxx", forge: { uncompressedSize: 1 } }],
    ["a size that is too large", { path: "liar", content: "x", forge: { uncompressedSize: 9 } }],
  ])("refuses %s", async (_, entry) => {
    await expect(readZip(zip([{ path: "SKILL.md", content: "x" }, entry]))).rejects.toMatchObject({
      code: "validation",
    });
  });

  test("reads UTF-8 names that macOS writes without the UTF-8 flag", async () => {
    const files = await readZip(
      zip([
        { path: "SKILL.md", content: "x" },
        { path: "références.md", content: "é", forge: { flags: 0 } },
      ]),
    );
    expect(files.map((f) => f.path)).toEqual(["SKILL.md", "références.md"]);
  });

  test("refuses entries that share their data", async () => {
    const noise = Uint8Array.from({ length: 50_000 }, () => Math.floor(Math.random() * 256));
    await expect(
      readZip(
        zip([
          { path: "a", content: noise },
          { path: "b", forge: { sameDataAs: 0 } },
        ]),
      ),
    ).rejects.toThrow(/overlap/);
  });

  test("enforces the limits", async () => {
    const full = new Uint8Array(MB);
    await expect(
      readZip(zip([{ path: "a", content: new Uint8Array(MB + 1) }])),
    ).rejects.toMatchObject({ code: "too_large", details: { limit: SKILL_LIMITS.fileBytes } });
    await expect(
      readZip(zip(Array.from({ length: 6 }, (_, i) => ({ path: `f${i}`, content: full })))),
    ).rejects.toMatchObject({ code: "too_large", details: { limit: SKILL_LIMITS.totalBytes } });
    await expect(
      readZip(zip(Array.from({ length: 501 }, (_, i) => ({ path: `f${i}` })))),
    ).rejects.toMatchObject({ code: "too_large", details: { limit: SKILL_LIMITS.files } });
    await expect(readZip(new Uint8Array(ARCHIVE_LIMITS.zipBytes + 1))).rejects.toMatchObject({
      code: "too_large",
      details: { limit: ARCHIVE_LIMITS.zipBytes },
    });
    // A bomb that claims to be small is stopped by its real size.
    await expect(
      readZip(
        zip([{ path: "a", content: new Uint8Array(3 * MB), forge: { uncompressedSize: 10 } }]),
      ),
    ).rejects.toMatchObject({ code: "validation" });
  });

  test("something that is not a zip is a validation error on `file`", async () => {
    for (const bytes of [new Uint8Array(), new TextEncoder().encode("hello")]) {
      await expect(readZip(bytes)).rejects.toMatchObject({
        code: "validation",
        details: { issues: [expect.objectContaining({ path: ["file"] })] },
      });
    }
  });
});
