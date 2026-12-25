// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PlugboardError } from "../core/errors.ts";
import {
  PlugboardProvider,
  useSkill,
  useSkillFile,
  useSkillMutations,
  useSkillSearch,
  useSkills,
} from "./index.ts";
import { createMockApi, type MockApi } from "./testing/mock-api.ts";
import {
  COMMIT_1,
  COMMIT_2,
  createSkillApi,
  githubSource,
  type SkillApi,
  skillView,
} from "./testing/skill-api.ts";

let api: MockApi;
let skills: SkillApi;

function wrapper({ children }: { children: ReactNode }) {
  return <PlugboardProvider fetch={api.fetch}>{children}</PlugboardProvider>;
}

beforeEach(() => {
  skills = createSkillApi([skillView({ source: githubSource })]);
  api = createMockApi(skills.handlers);
});

afterEach(() => {
  cleanup();
  // Every request the hooks made must fit the route table.
  expect(api.problems).toEqual([]);
});

const count = (name: Parameters<MockApi["callsOf"]>[0]) => api.callsOf(name).length;

describe("queries", () => {
  test("useSkills lists, and useSkill has the files", async () => {
    const { result } = renderHook(() => ({ list: useSkills(), skill: useSkill("skl_1") }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.list.data?.[0]?.name).toBe("pdf-tools"));
    await waitFor(() =>
      expect(result.current.skill.data?.files.map((f) => f.path)).toEqual([
        "SKILL.md",
        "references/style.md",
      ]),
    );
  });

  test("hooks without an id, a path or a query ask nothing", () => {
    const { result } = renderHook(
      () => [
        useSkill(null),
        useSkillFile("skl_1", null),
        useSkillSearch(null),
        useSkillSearch("a"),
      ],
      { wrapper },
    );
    expect(result.current.map((q) => q.isLoading)).toEqual([false, false, false, false]);
    expect(api.calls).toEqual([]);
  });

  test("useSkillSearch sends the trimmed query", async () => {
    const { result } = renderHook(() => useSkillSearch(" pdf "), { wrapper });
    await waitFor(() => expect(result.current.data?.[0]?.skill).toBe("pdf-tools"));
    expect(api.callsOf("skills.search")[0]?.query).toEqual({ q: "pdf" });
  });

  test("useSkillFile reads text, encodes each segment and tells binary files apart", async () => {
    const path = "assets/a b/50%#1?.txt";
    skills.files.skl_1 = {
      "SKILL.md": "\uFEFF# 技能\r\n",
      [path]: "odd name",
      "logo.png": new Uint8Array([0x89, 0x50, 0xff]),
      "nul.txt": "a\0b",
    };
    const { result } = renderHook(
      () => ["SKILL.md", path, "logo.png", "nul.txt"].map((p) => useSkillFile("skl_1", p)),
      { wrapper },
    );
    await waitFor(() => expect(result.current.every((q) => q.data)).toBe(true));
    expect(result.current.map((q) => q.data)).toEqual([
      { text: "\uFEFF# 技能\r\n", size: 13 },
      { text: "odd name", size: 8 },
      { text: null, size: 3 },
      { text: null, size: 3 },
    ]);
  });

  test("useSkillFile loads again when a component shows the file again", async () => {
    const { result, rerender } = renderHook(({ path }) => useSkillFile("skl_1", path), {
      wrapper,
      initialProps: { path: "SKILL.md" as string | null },
    });
    await waitFor(() => expect(result.current.data?.text).toBe("# pdf-tools\n"));
    rerender({ path: null });
    skills.files.skl_1 = { "SKILL.md": "edited elsewhere" };
    rerender({ path: "SKILL.md" });
    await waitFor(() => expect(result.current.data?.text).toBe("edited elsewhere"));
    expect(count("skills.readFile")).toBe(2);
  });
});

describe("useSkillMutations", () => {
  async function loaded(path = "SKILL.md") {
    const hook = renderHook(
      () => ({
        list: useSkills(),
        skill: useSkill("skl_1"),
        file: useSkillFile("skl_1", path),
        mutations: useSkillMutations(),
      }),
      { wrapper },
    );
    await waitFor(() => {
      expect(hook.result.current.list.data).toBeDefined();
      expect(hook.result.current.skill.data).toBeDefined();
      expect(hook.result.current.file.data).toBeDefined();
    });
    return hook;
  }

  test("create, install and upload send their bodies and reload only the list", async () => {
    const { result } = await loaded();
    const files = [{ path: "SKILL.md", content: "x" }];
    const zip = new Uint8Array([0x50, 0x4b, 0, 0xff]);
    await act(async () => {
      const m = result.current.mutations;
      await expect(m.create({ scope: "org", files })).resolves.toMatchObject({ name: "written" });
      await m.install({ scope: "personal", repo: "acme/skills", skill: "pdf" });
      await m.upload({ scope: "personal", file: new Blob([zip]) });
    });
    expect(api.callsOf("skills.create")[0]?.body).toEqual({ scope: "org", files });
    expect(api.callsOf("skills.install")[0]?.body).toEqual({
      scope: "personal",
      repo: "acme/skills",
      skill: "pdf",
    });
    expect(api.callsOf("skills.upload")[0]?.body).toEqual({ scope: "personal", file: zip });
    await waitFor(() => expect(result.current.list.data).toHaveLength(4));
    expect(count("skills.get")).toBe(1);
  });

  test("writeFile sends bytes, shows the new text at once and reloads the skill", async () => {
    const { result } = await loaded();
    await act(() => result.current.mutations.writeFile("skl_1", "SKILL.md", "# 新\n"));
    expect(result.current.file).toMatchObject({ data: { text: "# 新\n", size: 6 } });
    expect(count("skills.readFile")).toBe(1);
    const body = api.callsOf("skills.writeFile")[0]?.body as Uint8Array;
    expect(new TextDecoder().decode(body)).toBe("# 新\n");
    await waitFor(() => expect(result.current.skill.data?.source.type).toBe("authored"));
    await waitFor(() => expect(result.current.list.data?.[0]?.revision).toBe(3));
  });

  test("writeFile with a base writes only over the version it was made from", async () => {
    const { result } = await loaded();
    const write = (path: string, base: string | null) =>
      act(async () => {
        await result.current.mutations.writeFile("skl_1", path, "mine", { base });
      });
    await write("new.md", null);
    await expect(write("new.md", null)).rejects.toMatchObject({
      code: "conflict",
      message: "new.md already exists",
    });
    await expect(write("gone.md", "old")).rejects.toMatchObject({ code: "conflict" });
    skills.files.skl_1 = { "SKILL.md": "theirs" };
    await expect(write("SKILL.md", "# pdf-tools\n")).rejects.toMatchObject({ code: "conflict" });
    await waitFor(() => expect(result.current.file.data?.text).toBe("theirs"));
    await write("SKILL.md", "theirs");
    expect(result.current.file.data?.text).toBe("mine");
    expect(api.callsOf("skills.writeFile").map((c) => c.params.path)).toEqual([
      "new.md",
      "SKILL.md",
    ]);
  });

  /** Runs `change` after the hook has read the file, just before it writes, `times` times. */
  function changeBeforeWrite(change: () => void, times = 1) {
    const { "skills.writeFile": write } = skills.handlers;
    api.on({
      "skills.writeFile": (input) => {
        if (times-- > 0) change();
        return write?.(input);
      },
    });
  }
  const someoneElseChanges = (files: Record<string, string>) => () => {
    skills.files.skl_1 = { ...skills.files.skl_1, ...files };
    skills.skills = skills.skills.map((s) => ({ ...s, revision: s.revision + 2 }));
  };

  test("a change by someone else just before the write is not overwritten", async () => {
    const { result } = await loaded();
    changeBeforeWrite(someoneElseChanges({ "SKILL.md": "theirs" }));
    await act(async () => {
      await expect(
        result.current.mutations.writeFile("skl_1", "SKILL.md", "mine", { base: "# pdf-tools\n" }),
      ).rejects.toMatchObject({ code: "conflict", status: 0 });
    });
    expect(result.current.file.data?.text).toBe("theirs");
    expect(skills.files.skl_1?.["SKILL.md"]).toBe("theirs");
    // One load, one read before each of the two tries, and no third try.
    expect(count("skills.readFile")).toBe(3);
  });

  test("a change of another file does not stop the write", async () => {
    const { result } = await loaded();
    changeBeforeWrite(someoneElseChanges({ "other.md": "theirs" }), 2);
    await act(() =>
      result.current.mutations.writeFile("skl_1", "SKILL.md", "mine", { base: "# pdf-tools\n" }),
    );
    expect(result.current.file.data?.text).toBe("mine");
    expect(skills.files.skl_1).toMatchObject({ "other.md": "theirs" });
    expect(count("skills.writeFile")).toBe(3);
  });

  test("a delete, or a write without a base, waits for another change to finish", async () => {
    const { result } = await loaded();
    const { "skills.writeFile": write, "skills.deleteFile": remove } = skills.handlers;
    let busy = 2;
    const whenDone =
      (handler: typeof write) => (input: Parameters<NonNullable<typeof write>>[0]) => {
        if (busy-- > 0) throw new PlugboardError("conflict", "The skill is being changed");
        return handler?.(input);
      };
    api.on({ "skills.writeFile": whenDone(write), "skills.deleteFile": whenDone(remove) });
    await act(() => result.current.mutations.deleteFile("skl_1", "references/style.md"));
    busy = 1;
    await act(() => result.current.mutations.writeFile("skl_1", "SKILL.md", "mine"));
    expect(skills.files.skl_1).toEqual({
      "SKILL.md": new TextEncoder().encode("mine"),
    });
    expect([count("skills.deleteFile"), count("skills.writeFile")]).toEqual([3, 2]);
  });

  test("the write gives up while the skill keeps changing, and a taken name at once", async () => {
    const { result } = await loaded();
    const write = () =>
      act(async () => {
        await expect(
          result.current.mutations.writeFile("skl_1", "SKILL.md", "x", { base: "# pdf-tools\n" }),
        ).rejects.toMatchObject({ code: "conflict", status: 409 });
      });
    api.on({
      "skills.writeFile": () => {
        throw new PlugboardError("conflict", "The name is taken", { field: "name" });
      },
    });
    await write();
    expect(count("skills.writeFile")).toBe(1);
    api.on({
      "skills.writeFile": () => {
        throw new PlugboardError("conflict", "The skill is being changed");
      },
    });
    await write();
    expect(count("skills.writeFile")).toBe(6);
  });

  test("an empty file can be written", async () => {
    const { result } = await loaded();
    await act(() => result.current.mutations.writeFile("skl_1", "notes/new.md", ""));
    await waitFor(() =>
      expect(result.current.skill.data?.files).toContainEqual({ path: "notes/new.md", size: 0 }),
    );
  });

  test("a path that is not one is refused before a request", async () => {
    const { result } = await loaded();
    for (const path of ["", "/a", "a//b", "../a", "a/."]) {
      await act(async () => {
        await expect(result.current.mutations.writeFile("skl_1", path, "")).rejects.toMatchObject({
          code: "validation",
        });
      });
    }
    expect(count("skills.writeFile")).toBe(0);
  });

  test("update, deleteFile and delete use their routes", async () => {
    const { result } = await loaded();
    await act(async () => {
      await result.current.mutations.update("skl_1", { enabled: false });
    });
    await waitFor(() => expect(result.current.skill.data?.enabled).toBe(false));
    await act(() => result.current.mutations.deleteFile("skl_1", "references/style.md"));
    await waitFor(() => expect(result.current.skill.data?.files).toHaveLength(1));
    await act(() => result.current.mutations.delete("skl_1"));
    await waitFor(() => expect(result.current.list.data).toEqual([]));
    expect(api.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`)).toEqual(
      [
        "PATCH /skills/skl_1",
        "DELETE /skills/skl_1/files/references/style.md",
        "DELETE /skills/skl_1",
      ],
    );
  });

  test("checkUpdate asks and changes nothing; applyUpdate reloads the skill and its files", async () => {
    skills.latest = COMMIT_2;
    const { result } = await loaded();
    await act(async () => {
      await expect(result.current.mutations.checkUpdate("skl_1")).resolves.toEqual({
        current: COMMIT_1,
        latest: COMMIT_2,
        updateAvailable: true,
      });
    });
    expect([count("skills.list"), count("skills.get")]).toEqual([1, 1]);
    await act(async () => {
      await result.current.mutations.applyUpdate("skl_1");
    });
    await waitFor(() => expect(result.current.file.data?.text).toBe("# updated\n"));
    expect(result.current.skill.data?.source).toMatchObject({ commit: COMMIT_2 });
  });

  test("a failed change rejects, records the error and reloads the skill", async () => {
    const { result } = await loaded();
    api.on({
      "skills.writeFile": () => {
        throw new PlugboardError("conflict", "The name is taken", { field: "name" });
      },
    });
    await act(async () => {
      await expect(
        result.current.mutations.writeFile("skl_1", "SKILL.md", "x"),
      ).rejects.toMatchObject({ code: "conflict" });
    });
    expect(result.current.mutations.error?.message).toBe("The name is taken");
    expect(result.current.file.data?.text).toBe("# pdf-tools\n");
    await waitFor(() => expect(count("skills.get")).toBe(2));
  });
});
